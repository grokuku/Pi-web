/**
 * buildfarm.ts — AUTOTEST EN FOND (buildfarm) — job NATIF du backend.
 *
 * POURQUOI CE MODULE EXISTE
 * « Lancer les suites de tests dans une copie jetable » était une CONVENTION
 * (consigne donnée aux sous-agents via le carnet d'exploration), pas une
 * fonctionnalité : aucun code, donc ni file d'attente, ni rapport reproductible,
 * ni déclencheur automatique. Ici c'est un JOB DÉTERMINISTE DU BACKEND :
 * 0 jeton LLM, 1 job par projet, rapport relu et livré dans le fil du projet.
 *
 * MÉCANIQUE (recette éprouvée le 2026-12-18)
 *  - SNAPSHOT : `tar --exclude=<exclusions>` du projet → `/var/tmp/pi-bf-<n>`,
 *    `mkdir .data`, puis `node_modules` en « dossier local + 1 lien par entrée »
 *    (sauf `.vite`, `.vite-temp`, `.cache` : caches qui écriraient dans le vrai
 *    node_modules) ;
 *  - EXÉCUTION : tests + `tsc` dans **UNE SEULE commande** de bac à sable
 *    (`buildBwrapArgv`, utils/isolation.ts) — obligatoire : sous isolation,
 *    `/var/tmp` est un tmpfs PRIVÉ PAR INVOCATION, un snapshot laissé par un
 *    appel précédent n'existe plus ;
 *  - RAPPORT : écrit par le script dans `/tmp` du projet = `/var/tmp/pi-web-iso/
 *    <projectId>` côté hôte (PERSISTANT), relu par le backend après la sortie du
 *    process (`report.txt` + `step-<i>.log`) ;
 *  - SNAPSHOT : supprimé si VERT, conservé (copié dans `/tmp`) si ROUGE.
 *
 * DÉCLENCHEURS
 *  - AUTOMATIQUE à la fin d'un tour (`agent_settled`, ou `subagent_end` d'une
 *    délégation) : voir `notifyBuildfarmTurnEnded`. Garde-fou anti-boucle : si
 *    l'empreinte du projet n'a PAS changé depuis le dernier job, aucun job n'est
 *    lancé (sans cela, le rapport rouge → tour de l'orchestrateur → fin de tour
 *    → nouveau job → boucle infinie).
 *  - À LA DEMANDE : outils `lancer_autotest` / `arreter_autotest`
 *    (buildfarm-tools.ts, rôles principal + harness).
 *
 * FILE : 1 job par projet (jamais deux suites en parallèle). Un déclenchement
 * pendant qu'un job tourne ne lance rien : il arme « à refaire », relancé UNE
 * SEULE FOIS après la fin du job courant.
 *
 * Ce module n'importe PAS le SDK Pi (testable sans session) : la livraison du
 * rapport se fait par un callback injecté (`setBuildfarmDelivery`, branché par
 * session.ts — même patron que `registerSubagentEmitter`).
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBwrapArgv,
  buildIsolationTarget,
  ensureProjectTmpDir,
  isIsolationEnabled,
  resolveBwrap,
} from "../utils/isolation.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "..", "..", ".data");

// ── Constantes ──────────────────────────────────────────

/** Variable d'environnement surchargeant le fichier de réglage (tests). */
export const BUILDFARM_CONFIG_ENV = "PIWEB_BUILDFARM_CONFIG";
/** Variable d'environnement surchargeant le délai max d'un job (ms). */
export const BUILDFARM_TIMEOUT_ENV = "PIWEB_BUILDFARM_TIMEOUT_MS";
/** Délai max d'un job complet (snapshot + tests + tsc). */
export const BUILDFARM_TIMEOUT_MS = 20 * 60_000;
/** Nombre maximum d'étapes retenues par la détection. */
export const MAX_STEPS = 8;
/** Taille maximale gardée d'un journal d'étape (octets, on garde la FIN). */
export const STEP_LOG_MAX_BYTES = 256 * 1024;
/** Taille maximale d'un journal relu et mis dans le rapport (chars). */
export const STEP_LOG_MAX_CHARS = 20_000;
/** Extrait d'échec : nombre de lignes maximum. */
export const FAILURE_EXCERPT_LINES = 8;
/** Exclusions par défaut du snapshot (chemins/globes relatifs au projet). */
export const DEFAULT_EXCLUSIONS: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  ".data",
  "*.tsbuildinfo",
];
/** Entrées de `node_modules` JAMAIS liées (caches écrits à l'exécution). */
export const NODE_MODULES_SKIP: readonly string[] = [".vite", ".vite-temp", ".cache"];
/** Dossiers parcourus par la détection (profondeur, depuis la racine). */
export const DETECTION_MAX_DEPTH = 2;
/** Nombre maximum de dossiers candidats examinés. */
const DETECTION_MAX_DIRS = 40;
/** Dossiers jamais parcourus par la détection. */
const DETECTION_SKIP = new Set(["node_modules", ".git", "dist", ".data", "build", "coverage"]);
/** Garde-fou de l'empreinte : nombre maximum d'entrées parcourues. */
const FINGERPRINT_MAX_ENTRIES = 20_000;

// ── Réglage persistant (.data/buildfarm.json) ───────────

/** Une étape configurée à la main (lot 3 : interface de réglage par projet). */
export interface BuildfarmStepConfig {
  /** Libellé humain (« backend tests »). */
  nom?: string;
  /** Commande shell exécutée dans le snapshot. */
  commande: string;
  /** Sous-dossier du projet (défaut : racine). */
  dossier?: string;
}

export interface BuildfarmProjectConfig {
  /** false ⇒ aucun job (ni auto, ni à la demande) pour ce projet. */
  enabled?: boolean;
  /** Remplace la détection automatique. */
  commandes?: BuildfarmStepConfig[];
  /** Remplace les exclusions par défaut du snapshot. */
  exclusions?: string[];
}

export interface BuildfarmConfig {
  /** Interrupteur GLOBAL (défaut : true). */
  enabled: boolean;
  projets: Record<string, BuildfarmProjectConfig>;
}

/** Chemin du fichier de réglage (surchargeable pour les tests). */
export function buildfarmConfigFile(): string {
  const override = process.env[BUILDFARM_CONFIG_ENV]?.trim();
  return override && override.length > 0 ? override : path.join(DATA_DIR, "buildfarm.json");
}

/**
 * Réglage buildfarm. Relu À CHAQUE APPEL. Fichier absent/illisible ⇒ défauts :
 * buildfarm GLOBALEMENT ACTIF — un projet sans commande détectable ne lance
 * simplement aucun job (journalisé).
 */
export function loadBuildfarmConfig(): BuildfarmConfig {
  const file = buildfarmConfigFile();
  try {
    if (!existsSync(file)) return { enabled: true, projets: {} };
    const raw = JSON.parse(readFileSync(file, "utf-8"));
    return normalizeBuildfarmConfig(raw);
  } catch (e: any) {
    console.warn(`[buildfarm] Failed to load config (defaults used): ${e?.message || e}`);
    return { enabled: true, projets: {} };
  }
}

/** Normalisation tolérante d'un réglage (types venus d'un JSON arbitraire). */
export function normalizeBuildfarmConfig(raw: unknown): BuildfarmConfig {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const projets: Record<string, BuildfarmProjectConfig> = {};
  const rawProjets = (src.projets && typeof src.projets === "object" ? src.projets : {}) as Record<string, unknown>;
  for (const [id, value] of Object.entries(rawProjets)) {
    if (!value || typeof value !== "object") continue;
    const p = value as Record<string, unknown>;
    const entry: BuildfarmProjectConfig = {};
    if (p.enabled === false) entry.enabled = false;
    if (Array.isArray(p.commandes)) {
      const commandes: BuildfarmStepConfig[] = [];
      for (const item of p.commandes) {
        if (!item || typeof item !== "object") continue;
        const c = item as Record<string, unknown>;
        const commande = typeof c.commande === "string" ? c.commande.replace(/[\r\n]+/g, " ").trim() : "";
        if (!commande) continue;
        commandes.push({
          ...(typeof c.nom === "string" && c.nom.trim() ? { nom: c.nom.trim() } : {}),
          commande,
          ...(typeof c.dossier === "string" && c.dossier.trim() ? { dossier: c.dossier.trim() } : {}),
        });
      }
      if (commandes.length > 0) entry.commandes = commandes;
    }
    if (Array.isArray(p.exclusions)) {
      const ex = p.exclusions.filter((e): e is string => typeof e === "string" && e.trim() !== "");
      if (ex.length > 0) entry.exclusions = ex;
    }
    projets[id] = entry;
  }
  return { enabled: src.enabled !== false, projets };
}

/** Écrit le réglage (lot 3 : PUT /api/settings/buildfarm). */
export function saveBuildfarmConfig(config: BuildfarmConfig): BuildfarmConfig {
  const clean = normalizeBuildfarmConfig(config);
  const file = buildfarmConfigFile();
  const dir = path.dirname(file);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(clean, null, 2));
  return clean;
}

/** Réglage EFFECTIF d'un projet (global ∧ projet) + exclusions retenues. */
export function resolveProjectBuildfarmConfig(
  config: BuildfarmConfig,
  projectId: string,
): { enabled: boolean; exclusions: string[]; commandes: BuildfarmStepConfig[] | null } {
  const project = config.projets?.[projectId] ?? {};
  const enabled = config.enabled !== false && project.enabled !== false;
  const exclusions =
    Array.isArray(project.exclusions) && project.exclusions.length > 0
      ? project.exclusions
      : [...DEFAULT_EXCLUSIONS];
  const commandes =
    Array.isArray(project.commandes) && project.commandes.length > 0 ? project.commandes : null;
  return { enabled, exclusions, commandes };
}

// ── Détection des commandes du projet ───────────────────

export interface BuildfarmStep {
  /** Libellé lisible (« backend tests (vitest) »). */
  name: string;
  /** Sous-dossier du projet où la commande s'exécute (relatif, "." = racine). */
  cwd: string;
  /** Commande shell. */
  cmd: string;
}

export interface BuildfarmDetection {
  steps: BuildfarmStep[];
  /** Sous-dossiers portant un `node_modules` à lier dans le snapshot. */
  nodeModulesDirs: string[];
}

function readJsonFile(file: string): any | null {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}

function hasDep(pkg: any, name: string): boolean {
  return !!(
    pkg &&
    ((pkg.dependencies && pkg.dependencies[name]) ||
      (pkg.devDependencies && pkg.devDependencies[name]))
  );
}

function dirLabel(dir: string): string {
  return dir === "." ? "racine" : dir;
}

function isDirectory(abs: string): boolean {
  try {
    // `statSync` SUIT les liens symboliques : un projet LIÉ (workspace de
    // symlinks) voit ses sous-projets comme de vrais dossiers.
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

/** Dossiers candidats (profondeur bornée, ordre stable), `.` compris. */
function collectCandidateDirs(root: string, maxDepth: number = DETECTION_MAX_DEPTH): string[] {
  const out: string[] = [];
  const walk = (abs: string, rel: string, depth: number): void => {
    if (out.length >= DETECTION_MAX_DIRS) return;
    out.push(rel);
    if (depth >= maxDepth) return;
    let names: string[];
    try {
      names = readdirSync(abs)
        .filter((name) => !name.startsWith(".") && !DETECTION_SKIP.has(name))
        .sort();
    } catch {
      return;
    }
    for (const name of names) {
      const childAbs = path.join(abs, name);
      if (!isDirectory(childAbs)) continue;
      walk(childAbs, rel === "." ? name : `${rel}/${name}`, depth + 1);
      if (out.length >= DETECTION_MAX_DIRS) return;
    }
  };
  walk(root, ".", 0);
  return out;
}

/**
 * Détecte les commandes de test/typecheck d'un projet (lecture seule, aucune
 * exécution). Couvre : `package.json` (vitest / `npm test`), `tsc --noEmit`,
 * `pytest`, `cargo test`. Un projet sans rien de tout cela ⇒ `steps` vide
 * (aucun job ne sera lancé — comportement voulu).
 */
export function detectBuildfarmCommands(projectRoot: string): BuildfarmDetection {
  const root = path.resolve(projectRoot || ".");
  const steps: BuildfarmStep[] = [];
  const nodeModulesDirs: string[] = [];
  const push = (step: BuildfarmStep): void => {
    if (steps.length >= MAX_STEPS) return;
    if (steps.some((s) => s.name === step.name)) return;
    steps.push(step);
  };

  for (const dir of collectCandidateDirs(root)) {
    const abs = dir === "." ? root : path.join(root, dir);
    const label = dirLabel(dir);
    if (existsSync(path.join(abs, "node_modules"))) nodeModulesDirs.push(dir);

    const pkg = readJsonFile(path.join(abs, "package.json"));
    const scripts = pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
    const testScript = typeof scripts.test === "string" ? scripts.test : "";
    const vitestConfig = ["vitest.config.ts", "vitest.config.js", "vitest.config.mts", "vitest.config.mjs"]
      .some((f) => existsSync(path.join(abs, f)));

    if (pkg) {
      if (/vitest/.test(testScript) || vitestConfig || hasDep(pkg, "vitest")) {
        push({ name: `${label} tests (vitest)`, cwd: dir, cmd: "npx vitest run --reporter=dot --maxWorkers=4" });
      } else if (testScript && !/no test specified/i.test(testScript)) {
        push({ name: `${label} tests (npm)`, cwd: dir, cmd: "npm test --silent" });
      }
    }
    if (existsSync(path.join(abs, "tsconfig.json"))) {
      push({ name: `${label} tsc`, cwd: dir, cmd: "npx tsc --noEmit -p ." });
    }
  }

  if (existsSync(path.join(root, "pyproject.toml")) || existsSync(path.join(root, "pytest.ini"))) {
    push({ name: "tests (pytest)", cwd: ".", cmd: "python -m pytest -q" });
  }
  if (existsSync(path.join(root, "Cargo.toml"))) {
    push({
      name: "tests (cargo)",
      cwd: ".",
      cmd: "cargo test --quiet --target-dir /var/tmp/pi-bf-target",
    });
  }

  return { steps, nodeModulesDirs };
}

// ── Construction du script (fonction PURE) ──────────────

/** Citation shell sûre (guillemets simples). */
export function shQuote(value: string): string {
  return `'${String(value ?? "").replace(/'/g, `'\\''`)}'`;
}

/** Un champ de `report.txt` (une ligne, jamais de saut de ligne). */
function safeField(value: string): string {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

export interface BuildfarmRunSpec {
  projectId: string;
  /** Libellé humain du projet (affiché dans le rapport). */
  label: string;
  /** Racine du projet (chemin HÔTE, lu par le script). */
  root: string;
  /** Numéro de job (1, 2, …) — sert aux noms de dossiers. */
  runNumber: number;
  steps: BuildfarmStep[];
  nodeModulesDirs: string[];
  exclusions: string[];
  /** Chemins tels que LE SCRIPT les voit (bac à sable : /tmp/...). */
  reportDir: string;
  keepDir: string;
  snapshotDir: string;
}

/**
 * Script shell de tout un job : snapshot → liens node_modules → étapes →
 * rapport. UNE SEULE commande (obligatoire : sous isolation, `/var/tmp` est un
 * tmpfs privé par invocation). PURE — testable sans rien exécuter.
 */
export function buildBuildfarmScript(spec: BuildfarmRunSpec): string {
  const lines: string[] = [];
  const root = shQuote(spec.root);

  lines.push("set -u");
  lines.push("set -o pipefail");
  lines.push(`REPORT=${shQuote(spec.reportDir)}`);
  lines.push(`SNAP=${shQuote(spec.snapshotDir)}`);
  lines.push(`KEEP=${shQuote(spec.keepDir)}`);
  lines.push(`LOGMAX=${STEP_LOG_MAX_BYTES}`);
  lines.push('mkdir -p "$REPORT" 2>/dev/null || { echo "buildfarm: report dir not writable" >&2; exit 1; }');
  lines.push('rm -f "$REPORT/report.txt" 2>/dev/null');
  lines.push('for f in "$REPORT"/step-*.log; do [ -e "$f" ] && rm -f "$f"; done');
  lines.push("t0=$(date +%s)");

  // 1. Snapshot (les liens symboliques sont DÉRÉFÉRENCÉS : un projet LIÉ —
  //    workspace de symlinks — doit être copié pour de vrai, sinon les tests
  //    tourneraient sur le code réel au lieu de la copie jetable).
  const excludes = spec.exclusions.map((e) => `--exclude=${shQuote(e)}`).join(" ");
  lines.push('rm -rf "$SNAP" 2>/dev/null; mkdir -p "$SNAP" 2>/dev/null || exit 1');
  lines.push(
    `tar -C ${root} -cf - -h ${excludes} . 2>"$REPORT/snapshot.err" | tar -C "$SNAP" -xf - 2>>"$REPORT/snapshot.err"`,
  );
  lines.push('if [ -z "$(ls -A "$SNAP" 2>/dev/null)" ]; then');
  lines.push('  { echo "version=1"; echo "verdict=ERREUR"; echo "error=snapshot-failed"; echo "duration_s=0"; echo "steps=0"; } > "$REPORT/report.txt"');
  lines.push("  exit 1");
  lines.push("fi");
  lines.push('mkdir -p "$SNAP/.data" 2>/dev/null || true');

  // 2. node_modules : dossier local + 1 lien par entrée (sauf caches).
  for (const dir of spec.nodeModulesDirs) {
    const rel = dir === "." ? "" : `${dir}/`;
    const srcHost = path.join(spec.root, dir === "." ? "" : dir, "node_modules");
    lines.push(`if [ ! -L ${shQuote(path.join(spec.snapshotDir, dir))} ]; then`);
    lines.push(`  src=${shQuote(srcHost)}`);
    lines.push(`  dst="$SNAP/${rel}node_modules"`);
    lines.push('  if [ -d "$src" ]; then');
    lines.push('    mkdir -p "$dst" 2>/dev/null || true');
    lines.push('    for e in "$src"/* "$src"/.[!.]*; do');
    lines.push("      [ -e \"$e\" ] || continue");
    lines.push("      b=${e##*/}");
    lines.push(`      case "$b" in ${NODE_MODULES_SKIP.map((n) => shQuote(n)).join("|")}) continue;; esac`);
    lines.push('      ln -s "$e" "$dst/$b" 2>/dev/null || true');
    lines.push("    done");
    lines.push("  fi");
    lines.push("fi");
  }

  // 3. Étapes (tests + tsc) — la sortie de chacune va dans son journal.
  spec.steps.forEach((step, i) => {
    const cwdExpr = step.cwd && step.cwd !== "." ? `"$SNAP/${step.cwd}"` : '"$SNAP"';
    lines.push(`( cd ${cwdExpr} && bash -c ${shQuote(step.cmd)} ) > "$REPORT/step-${i}.log" 2>&1`);
    lines.push(`c${i}=$?`);
    // Journal borné : on garde la FIN (le résumé vitest/tsc y est).
    lines.push(
      `if [ -f "$REPORT/step-${i}.log" ] && [ "$(wc -c < "$REPORT/step-${i}.log" 2>/dev/null || echo 0)" -gt "$LOGMAX" ]; then ` +
        `tail -c "$LOGMAX" "$REPORT/step-${i}.log" > "$REPORT/step-${i}.log.tmp" 2>/dev/null && ` +
        `mv "$REPORT/step-${i}.log.tmp" "$REPORT/step-${i}.log" 2>/dev/null; fi`,
    );
  });

  // 4. Rapport (format clé=valeur, une paire par ligne) + sort du snapshot.
  lines.push("FAILED=0");
  spec.steps.forEach((_, i) => lines.push(`[ "$c${i}" -eq 0 ] || FAILED=1`));
  lines.push("t1=$(date +%s)");
  lines.push('{');
  lines.push('  echo "version=1"');
  lines.push(`  echo "project_id=${safeField(spec.projectId)}"`);
  lines.push(`  echo "label=${safeField(spec.label)}"`);
  lines.push(`  echo "run_number=${spec.runNumber}"`);
  lines.push('  echo "duration_s=$((t1-t0))"');
  lines.push(`  echo "steps=${spec.steps.length}"`);
  spec.steps.forEach((step, i) => {
    lines.push(`  echo "step.${i}.name=${safeField(step.name)}"`);
    lines.push(`  echo "step.${i}.cwd=${safeField(step.cwd)}"`);
    lines.push(`  echo "step.${i}.cmd=${safeField(step.cmd)}"`);
    lines.push(`  echo "step.${i}.exit=$c${i}"`);
  });
  lines.push('  if [ "$FAILED" -eq 0 ]; then echo "verdict=VERT"; else echo "verdict=ROUGE"; fi');
  lines.push('} > "$REPORT/report.txt"');
  lines.push('if [ "$FAILED" -eq 0 ]; then rm -rf "$SNAP" 2>/dev/null; echo "snapshot=" >> "$REPORT/report.txt"; else rm -rf "$KEEP" 2>/dev/null; if cp -a "$SNAP" "$KEEP" 2>/dev/null; then echo "snapshot=$KEEP" >> "$REPORT/report.txt"; else echo "snapshot=" >> "$REPORT/report.txt"; fi; rm -rf "$SNAP" 2>/dev/null; fi');
  lines.push('exit "$FAILED"');

  return lines.join("\n");
}

// ── Rapport : parsing + formatage (fonctions PURES) ─────

export type BuildfarmVerdict = "VERT" | "ROUGE" | "ERREUR";

export interface BuildfarmStepResult {
  name: string;
  cwd: string;
  cmd: string;
  exit: number;
  log: string;
}

export interface BuildfarmReport {
  verdict: BuildfarmVerdict;
  projectId: string;
  label: string;
  runNumber: number;
  durationS: number;
  steps: BuildfarmStepResult[];
  /** Chemin du snapshot conservé (ROUGE), ou null. */
  snapshot: string | null;
  /** Cause technique (ERREUR : snapshot impossible, rapport illisible…). */
  error: string | null;
}

/** Parse `report.txt` (clé=valeur) + journaux d'étapes. PURE (I/O par l'appelant). */
export function parseBuildfarmReport(
  reportText: string,
  readStepLog?: (index: number) => string,
): BuildfarmReport {
  const fields = new Map<string, string>();
  for (const line of String(reportText || "").split("\n")) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    fields.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  const verdictRaw = fields.get("verdict") || "";
  const verdict: BuildfarmVerdict =
    verdictRaw === "VERT" || verdictRaw === "ROUGE" ? verdictRaw : "ERREUR";
  const stepCount = Number.parseInt(fields.get("steps") || "0", 10) || 0;
  const steps: BuildfarmStepResult[] = [];
  for (let i = 0; i < stepCount; i++) {
    const name = fields.get(`step.${i}.name`);
    if (name === undefined) continue;
    const exit = Number.parseInt(fields.get(`step.${i}.exit`) || "1", 10);
    let log = "";
    try {
      log = readStepLog ? String(readStepLog(i) ?? "") : "";
    } catch {
      log = "";
    }
    steps.push({
      name,
      cwd: fields.get(`step.${i}.cwd`) || ".",
      cmd: fields.get(`step.${i}.cmd`) || "",
      exit: Number.isFinite(exit) ? exit : 1,
      log: log.length > STEP_LOG_MAX_CHARS ? log.slice(-STEP_LOG_MAX_CHARS) : log,
    });
  }
  return {
    verdict,
    projectId: fields.get("project_id") || "",
    label: fields.get("label") || "",
    runNumber: Number.parseInt(fields.get("run_number") || "0", 10) || 0,
    durationS: Number.parseInt(fields.get("duration_s") || "0", 10) || 0,
    steps,
    snapshot: fields.get("snapshot") || null,
    error: fields.get("error") || null,
  };
}

/** Résumé vitest d'un journal (« Test Files 130 passed (130) », « Tests … »). */
export function parseVitestSummary(log: string): { files: string | null; tests: string | null } {
  const text = String(log || "");
  const summarize = (re: RegExp): string | null => {
    const m = text.match(re);
    if (!m) return null;
    const failed = m[1] ? Number.parseInt(m[1], 10) : 0;
    const passed = Number.parseInt(m[2], 10);
    const total = Number.parseInt(m[3], 10);
    if (!Number.isFinite(total)) return null;
    return failed > 0 ? `${failed} échec(s) / ${total}` : `${total}`;
  };
  return {
    files: summarize(/^[ \t]*Test Files[ \t]+(?:(\d+) failed \| )?(\d+) passed[ \t]+\((\d+)\)/m),
    tests: summarize(/^[ \t]*Tests[ \t]+(?:(\d+) failed \| )?(\d+) passed[ \t]+\((\d+)\)/m),
  };
}

/** Erreurs TypeScript d'un journal (`error TS1234: …`). */
export function parseTscErrors(log: string): string[] {
  const out: string[] = [];
  for (const line of String(log || "").split("\n")) {
    if (/error TS\d+/.test(line)) out.push(line.trim());
    if (out.length >= FAILURE_EXCERPT_LINES) break;
  }
  return out;
}

/** Lignes d'échec d'un journal (vitest/tsc/générique), bornées. */
export function extractFailureExcerpt(log: string, maxLines: number = FAILURE_EXCERPT_LINES): string[] {
  const lines = String(log || "").split("\n");
  const picked = lines.filter((line) =>
    /(^|\s)(FAIL |×|✗|AssertionError|Error:|error TS\d+|failed)/.test(line),
  );
  const source = picked.length > 0 ? picked : lines.filter((l) => l.trim() !== "");
  const tail = source.slice(0, maxLines).map((l) => l.trim().slice(0, 200));
  return tail;
}

function clipLine(text: string, max: number): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * Texte du rapport livré dans le fil (et vu par le modèle) : court, en
 * FRANÇAIS, **VERDICT en tête**, comme les autotests passés à la main. PURE.
 */
export function formatBuildfarmReport(report: BuildfarmReport): string {
  const out: string[] = [];
  out.push(`VERDICT: ${report.verdict}`);
  const head = ["Autotest buildfarm", report.label || "projet"];
  if (report.steps.length > 0) head.push(`${report.steps.length} étape${report.steps.length > 1 ? "s" : ""}`);
  if (report.durationS > 0) head.push(`${report.durationS} s`);
  out.push(head.join(" — "));
  if (report.error) out.push(`Cause : ${report.error}`);

  for (const step of report.steps) {
    const ok = step.exit === 0;
    const vitest = parseVitestSummary(step.log);
    const tscErrors = parseTscErrors(step.log);
    const parts: string[] = [];
    if (!ok) {
      if (vitest.tests) parts.push(`${vitest.tests} test(s)`);
      else if (tscErrors.length > 0) parts.push(`${tscErrors.length} erreur(s) tsc`);
      else parts.push(`code de sortie ${step.exit}`);
    } else {
      if (vitest.tests) parts.push(`${vitest.tests} test(s)`);
      if (vitest.files) parts.push(`${vitest.files} fichier(s)`);
      if (tscErrors.length === 0 && /tsc/.test(step.cmd)) parts.push("0 erreur");
    }
    out.push(`${ok ? "✅" : "❌"} ${step.name}${parts.length > 0 ? ` — ${parts.join(", ")}` : ""} — ${clipLine(step.cmd, 90)}`);
    if (!ok) {
      const excerpt = extractFailureExcerpt(step.log);
      if (excerpt.length > 0) {
        out.push("   extrait :");
        for (const line of excerpt) out.push(`   ${line}`);
      }
    }
  }

  if (report.steps.length > 0) {
    const failed = report.steps.find((s) => s.exit !== 0);
    const replay = failed ?? report.steps[0];
    const base = report.snapshot || "(snapshot supprimé — relance l'autotest avec lancer_autotest)";
    const cwd = replay.cwd && replay.cwd !== "." ? `${base}/${replay.cwd}` : base;
    out.push(`Rejouer la 1re étape : cd ${cwd} && ${clipLine(replay.cmd, 120)}`);
  }
  if (report.snapshot) out.push(`Snapshot conservé : ${report.snapshot}`);
  return out.join("\n");
}

// ── Livraison du rapport dans la session ────────────────

export interface BuildfarmDeliveryTarget {
  sendCustomMessage: (message: any, options: any) => Promise<void>;
}

/**
 * Livre le rapport comme `subagent_result` : message CONVERSATIONNEL
 * (`customType: "buildfarm_result"`, display:true, données structurées dans
 * `details.buildfarm`). Seul un ROUGE déclenche un tour (l'orchestrateur
 * enchaîne sur la correction) ; VERT et ERREUR sont affichés sans coût LLM.
 * PURE vis-à-vis de la session (injectée) — testée.
 */
export async function deliverBuildfarmResultToSession(
  session: BuildfarmDeliveryTarget,
  report: BuildfarmReport,
  isStreaming: boolean,
): Promise<void> {
  const content = formatBuildfarmReport(report);
  if (!content.trim()) return;
  const triggerTurn = report.verdict === "ROUGE";
  const options: Record<string, unknown> = { triggerTurn };
  if (triggerTurn && isStreaming) options.deliverAs = "followUp";
  await session.sendCustomMessage(
    {
      customType: "buildfarm_result",
      content,
      display: true,
      details: {
        buildfarm: {
          verdict: report.verdict,
          projectId: report.projectId,
          label: report.label,
          runNumber: report.runNumber,
          durationS: report.durationS,
          snapshot: report.snapshot,
          error: report.error,
          steps: report.steps.map((s) => ({
            name: s.name,
            cwd: s.cwd,
            cmd: s.cmd,
            exit: s.exit,
          })),
        },
      },
    },
    options,
  );
}

// ── File d'attente : 1 job par projet ───────────────────

type DeliveryFn = (projectId: string, report: BuildfarmReport) => Promise<void> | void;

interface BuildfarmJob {
  projectId: string;
  runNumber: number;
  startedAt: number;
  controller: AbortController;
}

const jobs = new Map<string, BuildfarmJob>();
/** Projets ayant un job « à refaire » (relancé UNE seule fois après le courant). */
const pendingReruns = new Set<string>();
/** Dernière empreinte du projet AU MOMENT du déclenchement d'un job. */
const lastFingerprints = new Map<string, string>();
let runCounter = 0;
let delivery: DeliveryFn | null = null;

/** Réglage du callback de livraison (branché par session.ts). */
export function setBuildfarmDelivery(fn: DeliveryFn | null): void {
  delivery = fn;
}

export interface BuildfarmJobStatus {
  projectId: string;
  running: boolean;
  pendingRerun: boolean;
  startedAt: number | null;
  runNumber: number | null;
}

/** État COURANT de la file d'un projet (outils + diagnostic). */
export function getBuildfarmJobStatus(projectId: string): BuildfarmJobStatus {
  const job = jobs.get(projectId);
  return {
    projectId,
    running: !!job,
    pendingRerun: pendingReruns.has(projectId),
    startedAt: job?.startedAt ?? null,
    runNumber: job?.runNumber ?? null,
  };
}

/** Le projet a-t-il un job en cours ? */
export function isBuildfarmRunning(projectId: string): boolean {
  return jobs.has(projectId);
}

export interface BuildfarmEnqueueInput {
  projectId: string;
  /** Racine du projet (cwd). */
  cwd: string;
  /** Libellé humain (nom du projet). */
  label?: string;
  /** Origine du déclenchement (journal). */
  reason?: "auto" | "tool" | "rerun";
}

export interface BuildfarmEnqueueOutcome {
  started: boolean;
  /** true si un job tournait : le projet est marqué « à refaire ». */
  pending: boolean;
  reason: "ok" | "disabled" | "no-commands" | "running" | "bad-input";
  /** Nombre d'étapes du job lancé (absent si aucun job). */
  steps?: number;
}

/**
 * Met un job en file (1 job par projet). Ne bloque JAMAIS l'appelant : le job
 * tourne en fond et son rapport est livré par le callback.
 */
export function enqueueBuildfarmRun(input: BuildfarmEnqueueInput): BuildfarmEnqueueOutcome {
  const projectId = typeof input?.projectId === "string" ? input.projectId.trim() : "";
  const cwd = typeof input?.cwd === "string" ? input.cwd.trim() : "";
  if (!projectId || !cwd) return { started: false, pending: false, reason: "bad-input" };

  const cfg = resolveProjectBuildfarmConfig(loadBuildfarmConfig(), projectId);
  if (!cfg.enabled) return { started: false, pending: false, reason: "disabled" };

  if (jobs.has(projectId)) {
    // Règle : jamais deux suites en parallèle → « à refaire », relancé 1 fois.
    pendingReruns.add(projectId);
    console.log(`[buildfarm] ${projectId}: job déjà en cours → marqué « à refaire »`);
    return { started: false, pending: true, reason: "running" };
  }

  const detection = detectBuildfarmCommands(cwd);
  const steps: BuildfarmStep[] = cfg.commandes
    ? cfg.commandes.slice(0, MAX_STEPS).map((c) => ({
        name: c.nom || c.commande,
        cwd: c.dossier || ".",
        cmd: c.commande,
      }))
    : detection.steps;
  if (steps.length === 0) {
    console.log(`[buildfarm] ${projectId}: aucune commande de test détectée → aucun job`);
    return { started: false, pending: false, reason: "no-commands" };
  }

  const runNumber = ++runCounter;
  const controller = new AbortController();
  const job: BuildfarmJob = { projectId, runNumber, startedAt: Date.now(), controller };
  jobs.set(projectId, job);
  console.log(
    `[buildfarm] ${projectId}: job #${runNumber} lancé (${steps.length} étape(s), ${input.reason || "auto"})`,
  );
  void runBuildfarmJob(job, {
    projectId,
    label: input.label || path.basename(cwd),
    root: cwd,
    steps,
    nodeModulesDirs: detection.nodeModulesDirs,
    exclusions: cfg.exclusions,
  });
  return { started: true, pending: false, reason: "ok", steps: steps.length };
}

/**
 * Arrête le job en cours (kill du process) et annule le « à refaire ».
 * Renvoie false s'il n'y avait rien à arrêter.
 */
export function stopBuildfarmRun(projectId: string): boolean {
  const job = jobs.get(projectId);
  const hadPending = pendingReruns.delete(projectId);
  if (!job) return hadPending;
  // Le job sort de la file IMMÉDIATEMENT : « arrêté » doit se voir tout de
  // suite (un nouvel autotest peut repartir), sans attendre la sortie du process.
  jobs.delete(projectId);
  try {
    job.controller.abort();
  } catch {
    /* déjà terminé */
  }
  return true;
}

/** RÉSERVÉ AUX TESTS : vide la file, les empreintes et le callback. */
export function resetBuildfarmForTests(): void {
  for (const job of jobs.values()) {
    try {
      job.controller.abort();
    } catch {
      /* rien */
    }
  }
  jobs.clear();
  pendingReruns.clear();
  lastFingerprints.clear();
  delivery = null;
  runCounter = 0;
  testRunner = null;
}

// ── Empreinte du projet (garde-fou anti-boucle) ─────────

const FINGERPRINT_SKIP = new Set(["node_modules", ".git", "dist", ".data"]);

/**
 * Empreinte peu coûteuse de l'arbre du projet (nombre d'entrées + mtime max +
 * taille totale). Sert UNIQUEMENT à ne pas relancer un autotest quand RIEN n'a
 * changé depuis le dernier job (sinon : rapport rouge → tour de correction →
 * fin de tour → nouveau job → boucle). Ne suit pas les liens symboliques.
 */
export function computeProjectFingerprint(projectRoot: string): string | null {
  try {
    const root = path.resolve(projectRoot || ".");
    let count = 0;
    let maxMtime = 0;
    let total = 0;
    let skipped = false;
    const stack: string[] = [root];
    while (stack.length > 0) {
      const dir = stack.pop() as string;
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (count >= FINGERPRINT_MAX_ENTRIES) {
          skipped = true;
          break;
        }
        if (entry.isSymbolicLink()) continue;
        if (FINGERPRINT_SKIP.has(entry.name)) continue;
        if (entry.name.endsWith(".tsbuildinfo")) continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(abs);
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const st = statSync(abs);
          count += 1;
          total += st.size;
          if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
        } catch {
          /* fichier disparu entre-temps : ignoré */
        }
      }
      if (skipped) break;
    }
    if (count === 0) return null;
    return `${count}:${Math.round(maxMtime)}:${total}`;
  } catch {
    return null;
  }
}

/** Sert au garde-fou anti-boucle (tests) : force l'empreinte mémorisée. */
export function setBuildfarmLastFingerprintForTests(projectId: string, fingerprint: string): void {
  lastFingerprints.set(projectId, fingerprint);
}

// ── Déclencheur « fin de tour » ─────────────────────────

/**
 * L'événement annonce-t-il la FIN D'UN RUN (et non un simple streaming) ?
 *  - `agent_settled` : VRAIE fin du run principal (retry/compaction/drain
 *    terminés — cf. project-activity.ts, BUG-72). Un run avorté ne déclenche rien.
 *  - enveloppe `subagent` dont l'événement interne est `subagent_end` : fin
 *    d'une délégation (le travail est tout aussi terminé).
 * Les deltas, `agent_end`, `turn_end` ne déclenchent rien (le run continue).
 */
export function isBuildfarmTurnEndEvent(event: unknown): boolean {
  const e = event as any;
  const type = e?.type;
  if (type === "agent_settled") return e.aborted !== true;
  if (type === "subagent") {
    const inner = e?.event;
    return inner && typeof inner === "object" && (inner as any).type === "subagent_end";
  }
  return false;
}

/**
 * Point d'entrée UNIQUE du déclencheur automatique, appelé par
 * `rawEmitToSubscribers` (session.ts) — il voit donc la session principale ET
 * les enveloppes de délégation. N'échoue jamais, ne bloque jamais.
 */
export function notifyBuildfarmTurnEnded(
  event: unknown,
  projectId: string,
  cwd: string | null | undefined,
): void {
  try {
    if (!isBuildfarmTurnEndEvent(event)) return;
    if (typeof projectId !== "string" || !projectId) return;
    if (typeof cwd !== "string" || !cwd) return;

    const cfg = resolveProjectBuildfarmConfig(loadBuildfarmConfig(), projectId);
    if (!cfg.enabled) return;

    // Garde-fou anti-boucle : rien n'a changé depuis le dernier job ⇒ rien à faire.
    const fingerprint = computeProjectFingerprint(cwd);
    if (fingerprint && lastFingerprints.get(projectId) === fingerprint) {
      console.log(`[buildfarm] ${projectId}: projet inchangé → pas de nouvel autotest`);
      return;
    }
    if (fingerprint) lastFingerprints.set(projectId, fingerprint);

    enqueueBuildfarmRun({ projectId, cwd, reason: "auto" });
  } catch (e: any) {
    console.warn(`[buildfarm] trigger failed (${projectId}): ${e?.message || e}`);
  }
}

// ── Exécution (runner) ──────────────────────────────────

export interface BuildfarmJobPlan {
  projectId: string;
  label: string;
  root: string;
  steps: BuildfarmStep[];
  nodeModulesDirs: string[];
  exclusions: string[];
}

export type BuildfarmRunner = (
  plan: BuildfarmJobPlan,
  runNumber: number,
  signal: AbortSignal,
) => Promise<BuildfarmReport>;

/** Seam de test : remplace le runner réel. */
let testRunner: BuildfarmRunner | null = null;
export function setBuildfarmRunnerForTests(runner: BuildfarmRunner | null): void {
  testRunner = runner;
}

function buildfarmTimeoutMs(): number {
  const raw = process.env[BUILDFARM_TIMEOUT_ENV]?.trim();
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : BUILDFARM_TIMEOUT_MS;
}

async function runBuildfarmJob(job: BuildfarmJob, plan: BuildfarmJobPlan): Promise<void> {
  let report: BuildfarmReport;
  try {
    const runner = testRunner ?? runBuildfarmInSandbox;
    report = await runner(plan, job.runNumber, job.controller.signal);
  } catch (e: any) {
    report = {
      verdict: "ERREUR",
      projectId: plan.projectId,
      label: plan.label,
      runNumber: job.runNumber,
      durationS: 0,
      steps: [],
      snapshot: null,
      error: String(e?.message || e).slice(0, 300),
    };
  }
  if (jobs.get(plan.projectId) === job) jobs.delete(plan.projectId);

  // Job ARRÊTÉ volontairement : aucun rapport n'est livré (le rapport d'un job
  // tué décrirait un état intermédiaire du code).
  if (job.controller.signal.aborted) {
    console.log(`[buildfarm] ${plan.projectId}: job #${job.runNumber} arrêté — aucun rapport`);
    return;
  }

  try {
    if (delivery) await delivery(plan.projectId, report);
    else console.log(`[buildfarm] ${plan.projectId}: rapport non livré (aucun callback) — ${report.verdict}`);
  } catch (e: any) {
    console.error(`[buildfarm] delivery failed (${plan.projectId}): ${e?.message || e}`);
  }

  // « À refaire » : relancé UNE SEULE FOIS, après la fin du job courant.
  if (pendingReruns.delete(plan.projectId)) {
    console.log(`[buildfarm] ${plan.projectId}: relance du job « à refaire »`);
    enqueueBuildfarmRun({ projectId: plan.projectId, cwd: plan.root, label: plan.label, reason: "rerun" });
  }
}

/** Tue le process et ses descendants (le shell tourne dans son propre groupe). */
function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* déjà mort */
    }
  }
}

function spawnBuildfarmProcess(
  argv: string[],
  cwd: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (e: any) {
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    const cap = (s: string, chunk: Buffer | string): string => {
      const next = s + String(chunk);
      return next.length > 8000 ? next.slice(-8000) : next;
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    const onAbort = () => killTree(child.pid);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    child.stdout?.on("data", (d) => (stdout = cap(stdout, d)));
    child.stderr?.on("data", (d) => (stderr = cap(stderr, d)));
    signal.addEventListener("abort", onAbort, { once: true });
    child.once("error", (err) => finish(() => reject(err)));
    child.once("close", (code) => finish(() => resolve({ exitCode: code, stdout, stderr, timedOut })));
  });
}

/**
 * Runner RÉEL : une seule commande de bac à sable (bwrap quand l'isolation
 * disque est active et `bwrap` disponible, sinon `bash -c` dans le projet),
 * puis relecture du rapport dans le `/tmp` du projet (persistant).
 */
export async function runBuildfarmInSandbox(
  plan: BuildfarmJobPlan,
  runNumber: number,
  signal: AbortSignal,
): Promise<BuildfarmReport> {
  const tmpDir = ensureProjectTmpDir(plan.projectId);
  const bwrap = resolveBwrap();
  const sandboxed = isIsolationEnabled() && bwrap.path !== null;

  // Chemins HÔTE (toujours sous /tmp du projet, persistant).
  const hostReportDir = path.join(tmpDir, "buildfarm", "last");
  const hostKeepDir = path.join(tmpDir, `pi-bf-${runNumber}`);
  // Chemins tels que le SCRIPT les voit (sous bwrap, /tmp = /tmp du projet).
  const reportDir = sandboxed ? "/tmp/buildfarm/last" : hostReportDir;
  const keepDir = sandboxed ? `/tmp/pi-bf-${runNumber}` : hostKeepDir;
  const snapshotDir = `/var/tmp/pi-bf-${runNumber}`;

  const script = buildBuildfarmScript({
    projectId: plan.projectId,
    label: plan.label,
    root: plan.root,
    runNumber,
    steps: plan.steps,
    nodeModulesDirs: plan.nodeModulesDirs,
    exclusions: plan.exclusions,
    reportDir,
    keepDir,
    snapshotDir,
  });

  let argv: string[];
  let spawnCwd = plan.root;
  if (sandboxed && bwrap.path) {
    const target = buildIsolationTarget(plan.projectId, plan.root);
    argv = buildBwrapArgv(target, { bwrapPath: bwrap.path, command: script, chdir: target.cwd });
    spawnCwd = target.cwd;
  } else {
    argv = ["bash", "-c", script];
  }

  const res = await spawnBuildfarmProcess(argv, spawnCwd, signal, buildfarmTimeoutMs());

  const errorReport = (error: string): BuildfarmReport => ({
    verdict: "ERREUR",
    projectId: plan.projectId,
    label: plan.label,
    runNumber,
    durationS: 0,
    steps: [],
    snapshot: null,
    error,
  });

  if (signal.aborted) return errorReport("job arrêté");
  if (res.timedOut) return errorReport(`délai max dépassé (${Math.round(buildfarmTimeoutMs() / 1000)} s)`);

  const reportFile = path.join(hostReportDir, "report.txt");
  let reportText = "";
  try {
    if (existsSync(reportFile)) reportText = readFileSync(reportFile, "utf-8");
  } catch (e: any) {
    return errorReport(`rapport illisible : ${e?.message || e}`);
  }
  if (!reportText.trim()) {
    const detail = (res.stderr || res.stdout || "").trim().split("\n").slice(-4).join(" | ");
    return errorReport(
      `aucun rapport produit (code ${res.exitCode ?? "?"})${detail ? ` : ${detail.slice(0, 200)}` : ""}`,
    );
  }

  return parseBuildfarmReport(reportText, (index) => {
    const file = path.join(hostReportDir, `step-${index}.log`);
    try {
      return existsSync(file) ? readFileSync(file, "utf-8") : "";
    } catch {
      return "";
    }
  });
}

/** Nombre de jobs lancés depuis le démarrage (diagnostic / tests). */
export function buildfarmRunCount(): number {
  return runCounter;
}
