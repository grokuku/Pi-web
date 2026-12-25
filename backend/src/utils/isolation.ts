/**
 * isolation.ts — isolation DISQUE (optionnelle) du LLM dans Pi-Web.
 *
 * Contexte : un LLM est allé lire le résultat d'un AUTRE projet sous /projects
 * et l'a recopié sans le dire. Ce module fournit le CŒUR du confinement :
 *
 *  1. le RÉGLAGE persistant (`.data/isolation.json`, `{ enabled: boolean }`,
 *     défaut DÉSACTIVÉ — `enabled:false` ⇒ comportement d'aujourd'hui, inchangé) ;
 *     relu à CHAQUE appel (aucun cache) → activable à chaud, sans recréer la session ;
 *  2. la DÉTECTION de `bubblewrap` (`bwrap`), surchargeable par la variable
 *     d'environnement `PIWEB_BWRAP_PATH` (tests : faux `bwrap`) ;
 *  3. le calcul PUR de l'argv `bwrap` pour un projet (simple ou LIÉ), sans
 *     aucune I/O : {@link buildBwrapArgv} ;
 *  4. la liste des racines autorisées du projet {@link isolationRoots} (utilisée
 *     par la barrière B — garde-fou des outils fichiers — pour rester
 *     strictement cohérente avec ce que le bac à sable voit).
 *
 * Modèle de confiance :
 *  - le workspace LIÉ est un GROUPE DE CONFIANCE (un projet lié voit ses sous-projets) ;
 *  - l'HISTORIQUE : seule la session du projet courant est montée, en LECTURE SEULE ;
 *  - la MÉMOIRE globale (`~/.unipi`) n'est PAS montée (elle passe par le prompt,
 *    côté process backend) ;
 *  - le RÉSEAU reste ouvert (pas d'unshare-net) ;
 *  - `cbm_*` n'est pas concerné (fédération par workspace).
 *
 * Doctrine du dépôt : messages en ANGLAIS (aucun accent français) ; les erreurs
 * affichables portent un `code` (cf. docs/api-errors.md).
 */

import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Même convention que libry/client.ts et utils/origins.ts : <racine projet>/.data
// — 3 niveaux depuis backend/dist/utils (prod) comme backend/src/utils (dev tsx).
const DATA_DIR = path.join(__dirname, "..", "..", "..", ".data");
// Chemin du réglage : `.data/isolation.json`, surchargeable par variable
// d'environnement pour les TESTS (fichier temporaire → aucun état partagé entre
// suites, et jamais d'écriture dans le .data du serveur).
const ISOLATION_CONFIG_FILE =
  process.env.PIWEB_ISOLATION_CONFIG?.trim() || path.join(DATA_DIR, "isolation.json");
// Registre des projets (même fichier que projects/manager.ts : tableau JSON).
// Lu DIRECTEMENT ici (parse tolérant) pour que ce module reste sans dépendance
// applicative : il est aussi chargé par l'extension harness (jiti) et par les
// tests sans base de données.
const PROJECTS_FILE = path.join(DATA_DIR, "projects.json");

/** Variable d'environnement surchargeant le chemin de `bwrap` (tests : faux bwrap). */
export const ISOLATION_BWRAP_ENV = "PIWEB_BWRAP_PATH";

/** Racine des dossiers `/tmp` propres aux projets (hors bac à sable). */
export const ISOLATION_TMP_ROOT = "/var/tmp/pi-web-iso";

/**
 * Chemins MASQUÉS dans le bac à sable par un `--tmpfs` (dossier vide).
 * `~` (le home) est masqué à part (il dépend de `os.homedir()`).
 */
export const ISOLATION_MASKED_PATHS: readonly string[] = [
  "/projects",
  "/mnt/smb",
  "/app/.data",
  "/sessions",
  "/var/lib/docker",
];

// ── Réglage persistant ──────────────────────────────────

export interface IsolationSettings {
  enabled: boolean;
}

function ensureDataDir(): void {
  const dir = path.dirname(ISOLATION_CONFIG_FILE);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

/**
 * Réglage d'isolation. RELU À CHAQUE APPEL (aucun cache) : un `PUT` sur
 * /api/settings/isolation prend effet au tool call suivant, sans redémarrer.
 * Fichier absent, illisible ou invalide ⇒ `{ enabled: false }` (défaut sûr :
 * comportement d'aujourd'hui).
 */
export function loadIsolationSettings(): IsolationSettings {
  try {
    if (!existsSync(ISOLATION_CONFIG_FILE)) return { enabled: false };
    const data = JSON.parse(readFileSync(ISOLATION_CONFIG_FILE, "utf-8"));
    return { enabled: data?.enabled === true };
  } catch (e: any) {
    console.warn(`[isolation] Failed to load isolation config (disabled): ${e?.message || e}`);
    return { enabled: false };
  }
}

export function saveIsolationSettings(settings: IsolationSettings): IsolationSettings {
  const clean: IsolationSettings = { enabled: settings?.enabled === true };
  const dir = path.dirname(ISOLATION_CONFIG_FILE);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(ISOLATION_CONFIG_FILE, JSON.stringify(clean, null, 2));
  return clean;
}

/** Raccourci : l'isolation est-elle active en ce moment ? (relu à chaque appel) */
export function isIsolationEnabled(): boolean {
  return loadIsolationSettings().enabled;
}

// ── Détection de `bwrap` ────────────────────────────────

export interface BwrapResolution {
  /** Chemin exécutable de `bwrap`, ou null s'il est indisponible. */
  path: string | null;
  /** Raison (anglaise) de l'indisponibilité, ou null si disponible. */
  reason: string | null;
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!candidate) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Résout le binaire `bwrap`.
 *
 * Ordre : `PIWEB_BWRAP_PATH` (surcharge explicite — tests avec un faux bwrap,
 * installations hors PATH) puis recherche dans `PATH`. Aucun shell n'est lancé :
 * on parcourt `PATH` avec `accessSync`.
 */
export function resolveBwrap(): BwrapResolution {
  const override = process.env[ISOLATION_BWRAP_ENV]?.trim();
  if (override) {
    if (isExecutableFile(override)) return { path: override, reason: null };
    return {
      path: null,
      reason: `${ISOLATION_BWRAP_ENV} points to "${override}" which is missing or not executable`,
    };
  }
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "bwrap");
    if (isExecutableFile(candidate)) return { path: candidate, reason: null };
  }
  return { path: null, reason: "bwrap not found in PATH" };
}

export interface IsolationStatus {
  /** Réglage persistant. */
  enabled: boolean;
  /** true si `bwrap` est utilisable (l'isolation peut être activée). */
  available: boolean;
  /** Raison (anglaise) si `bwrap` est absent. */
  reason: string | null;
}

/** État complet du réglage + de la disponibilité de `bwrap` (routes GET/PUT). */
export function getIsolationStatus(): IsolationStatus {
  const { enabled } = loadIsolationSettings();
  const bwrap = resolveBwrap();
  return { enabled, available: bwrap.path !== null, reason: bwrap.reason };
}

// ── Cible d'un projet (simple ou lié) ───────────────────

export interface IsolationTarget {
  projectId: string;
  /** cwd du projet courant (projet LIÉ : le dossier « groupe »). */
  cwd: string;
  /** cwds des sous-projets liés (groupe de confiance) — lecture+écriture. */
  linkedCwds: string[];
  /** Session du projet courant (montée en LECTURE SEULE), ou null si absente. */
  sessionDir: string | null;
  /** Dossier `/tmp` propre au projet (monté sur `/tmp`). */
  tmpDir: string;
}

/** Dossier `/tmp` propre au projet, sur l'hôte (`/var/tmp/pi-web-iso/<idProjet>`). */
export function projectTmpDir(projectId: string): string {
  return path.join(ISOLATION_TMP_ROOT, projectId);
}

/**
 * Répertoire de session du projet — MÊME règle que `session.ts`
 * (`~/.pi/agent/sessions/projects/<projectId>`).
 */
export function projectSessionDir(projectId: string): string {
  return path.join(os.homedir(), ".pi", "agent", "sessions", "projects", projectId);
}

function dedupePaths(list: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const resolved = path.resolve(raw);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
  }
  return out;
}

function readProjectsFile(): any[] {
  try {
    if (!existsSync(PROJECTS_FILE)) return [];
    const raw = JSON.parse(readFileSync(PROJECTS_FILE, "utf-8"));
    return Array.isArray(raw) ? raw : [];
  } catch (e: any) {
    console.warn(`[isolation] Failed to read projects registry: ${e?.message || e}`);
    return [];
  }
}

/**
 * Construit la cible d'isolation d'un projet : son cwd, les cwds de ses
 * sous-projets liés (groupe de confiance), le dossier de session du projet
 * courant et son `/tmp` propre. Ne fait AUCUNE écriture disque.
 */
export function resolveIsolationTarget(projectId: string, cwd: string): IsolationTarget {
  const projectCwd = path.resolve(cwd || ".");
  let linkedCwds: string[] = [];
  try {
    const projects = readProjectsFile();
    const project = projects.find((p) => p && p.id === projectId);
    if (project?.storage === "linked" && Array.isArray(project.linkedProjectIds)) {
      linkedCwds = (project.linkedProjectIds as unknown[])
        .map((id) => projects.find((p) => p && p.id === id)?.cwd)
        .filter((p): p is string => typeof p === "string" && p.length > 0);
    }
  } catch (e: any) {
    // Un projet introuvable ne doit jamais casser le calcul : on isole le cwd seul.
    console.warn(`[isolation] Linked subprojects lookup failed (${projectId}): ${e?.message || e}`);
  }
  const sessionDir = projectSessionDir(projectId);
  return {
    projectId,
    cwd: projectCwd,
    // Le groupe lui-même n'apparaît jamais deux fois.
    linkedCwds: dedupePaths(linkedCwds).filter((p) => p !== projectCwd),
    sessionDir: existsSync(sessionDir) ? sessionDir : null,
    tmpDir: projectTmpDir(projectId),
  };
}

/**
 * Cible d'isolation quand l'identifiant du projet n'est PAS connu (sous-agent
 * dont le projectId n'a pas pu être résolu) : on isole quand même le cwd, avec
 * un `/tmp` propre dérivé du nom de dossier. Aucune session n'est montée
 * (l'historique exige le vrai identifiant).
 */
export function buildIsolationTarget(projectId: string | null | undefined, cwd: string): IsolationTarget {
  const projectCwd = path.resolve(cwd || ".");
  const id = typeof projectId === "string" && projectId.trim() ? projectId.trim() : path.basename(projectCwd);
  if (typeof projectId === "string" && projectId.trim()) return resolveIsolationTarget(id, projectCwd);
  return {
    projectId: id,
    cwd: projectCwd,
    linkedCwds: [],
    sessionDir: null,
    tmpDir: projectTmpDir(id),
  };
}

// ── Calcul PUR de l'argv `bwrap` ────────────────────────

export interface BwrapArgvOptions {
  /** Commande shell à exécuter DANS le bac à sable. */
  command: string;
  /** Chemin de `bwrap` (cf. {@link resolveBwrap}). */
  bwrapPath: string;
  /** Home de l'hôte à masquer (défaut : `os.homedir()`). */
  homeDir?: string;
  /** Répertoire de travail dans le bac à sable (défaut : `target.cwd`). */
  chdir?: string;
}

/**
 * Argv COMPLET de `bwrap` pour une cible donnée. FONCTION PURE : aucune I/O,
 * aucune vérification d'existence (les sources de bind doivent exister — c'est
 * l'appelant qui crée `tmpDir`).
 *
 * Table de référence (l'ordre compte : bwrap applique les montages dans l'ordre) :
 *   /                                lecture seule (système, /usr, /etc, /app…)
 *   /projects                        masqué (tmpfs) puis le projet re-monté
 *   /mnt/smb                         masqué (tmpfs) puis les sous-projets SMB re-montés
 *   <home>                           masqué, remplacé par un tmpfs inscriptible (RAM)
 *   /app/.data, /sessions,
 *   /var/lib/docker                  masqués
 *   <session du projet>              lecture seule (après le tmpfs du home)
 *   <cwd>, <sous-projets liés>       lecture + écriture, AU MÊME CHEMIN
 *   /tmp                             = <tmpDir du projet> (propre au projet)
 *   /var/tmp                         tmpfs (écriture RAM)
 *   /proc, /dev                      standard
 */
export function buildBwrapArgv(target: IsolationTarget, options: BwrapArgvOptions): string[] {
  const home = options.homeDir ?? os.homedir();
  const argv: string[] = [options.bwrapPath, "--ro-bind", "/", "/"];

  // 1. Masques (dossier vide) — avant tout re-montage.
  for (const masked of ISOLATION_MASKED_PATHS) argv.push("--tmpfs", masked);
  argv.push("--tmpfs", home);

  // 2. /tmp propre au projet + /var/tmp en RAM.
  argv.push("--bind", target.tmpDir, "/tmp");
  argv.push("--tmpfs", "/var/tmp");

  // 3. Historique : la session du projet courant, en LECTURE SEULE (montée
  //    APRÈS le tmpfs du home, sinon elle serait masquée par celui-ci).
  if (target.sessionDir) argv.push("--ro-bind", target.sessionDir, target.sessionDir);

  // 4. Le projet et ses sous-projets liés (groupe de confiance), au même chemin.
  for (const writable of dedupePaths([target.cwd, ...target.linkedCwds])) {
    argv.push("--bind", writable, writable);
  }

  // 5. Montages système + durcissements du processus.
  argv.push("--proc", "/proc");
  argv.push("--dev", "/dev");
  argv.push("--chdir", options.chdir ?? target.cwd);
  argv.push("--die-with-parent");
  argv.push("--new-session");
  argv.push("--", "bash", "-c", options.command);
  return argv;
}

/**
 * Racines autorisées SUPPLÉMENTAIRES, hors périmètre projet, en LECTURE SEULE.
 *
 * `/app/skills` = les skills livrées PAR L'IMAGE Docker (copie de `skills/` du
 * dépôt, cf. Dockerfile). Le seed les copie dans `~/.pi/agent/skills`
 * (`skills-seed.ts`) mais ce dossier est INVISIBLE dans le bac à sable — le
 * home y est un tmpfs vide — alors que `/app` y est monté (`--ro-bind / /`).
 * Sans cette racine, le garde-fou des outils fichiers refusait `read
 * /app/skills/<nom>/SKILL.md` : l'agent voyait la skill dans son prompt
 * (nom + description) sans jamais pouvoir en lire la fiche.
 *
 * Écriture refusée sur ces racines (cf. `FS_WRITE_TOOLS` de fs-guard.ts).
 */
export const ISOLATION_READONLY_ROOTS: readonly string[] = ["/app/skills"];

/**
 * Racines autorisées pour le projet (barrière B — outils fichiers) :
 * cwd du projet + sous-projets liés + `/tmp` du projet + session du projet
 * + les racines en lecture seule de l'image (`/app/skills`).
 * Strictement aligné sur ce que le bac à sable laisse voir.
 */
export function isolationRoots(target: IsolationTarget): string[] {
  return dedupePaths([
    target.cwd,
    ...target.linkedCwds,
    target.tmpDir,
    target.sessionDir,
    ...ISOLATION_READONLY_ROOTS,
  ]);
}

/** Crée le dossier `/tmp` du projet (source de bind obligatoire). */
export function ensureProjectTmpDir(projectId: string): string {
  const dir = projectTmpDir(projectId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}
