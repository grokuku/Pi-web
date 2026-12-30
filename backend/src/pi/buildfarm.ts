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
 *  - SNAPSHOT : `tar --exclude=<exclusions>` du projet → `<tmp du projet>/.
 *    bf-snap-<n>-<pid>` — dans le `/tmp` DU PROJET (`/var/tmp/pi-web-iso/<id>`
 *    côté hôte = DISQUE, persistant), JAMAIS dans `/var/tmp` sous isolation
 *    (tmpfs = RAM, partagé avec les suites de tests : elles y supprimaient le
 *    snapshot en cours de route ⇒ faux ROUGE). `mkdir .data`, puis
 *    `node_modules` en « dossier local + 1 lien par entrée » (sauf `.vite`,
 *    `.vite-temp`, `.cache` : caches qui écriraient dans le vrai node_modules) ;
 *    le code de sortie du `tar` ET la présence du dossier de chaque étape sont
 *    contrôlés : copie ratée ⇒ rapport `ERREUR`, jamais un faux ROUGE ;
 *  - EXÉCUTION : tests + `tsc` dans **UNE SEULE commande** de bac à sable
 *    (`buildBwrapArgv`, utils/isolation.ts) — obligatoire : sous isolation,
 *    `/var/tmp` est un tmpfs PRIVÉ PAR INVOCATION, un snapshot laissé par un
 *    appel précédent n'existe plus ;
 *  - RAPPORT : écrit par le script dans `/tmp` du projet = `/var/tmp/pi-web-iso/
 *    <projectId>` côté hôte (PERSISTANT), relu par le backend après la sortie du
 *    process (`report.txt` + `step-<i>.log`). Le script écrit aussi `plan.txt`
 *    (étapes prévues + délais) AVANT le snapshot et `progress.txt` (début / fin
 *    de chaque étape) : un job tué par le délai max rend donc un rapport qui
 *    dit CE QUI ÉTAIT PRÉVU et OÙ ça s'est arrêté (jamais un ERREUR muet) ;
 *  - DÉLAIS : chaque étape a sa propre limite (`timeout --kill-after=5 -s TERM`
 *    dans le script, défaut 300 s) — étape trop longue ⇒ marquée « délai
 *    dépassé » et les suivantes tournent quand même ; le délai MAX du job
 *    (défaut 1200 s, réglable dans `.data/buildfarm.json` champ `timeoutSec`,
 *    surchargeable PAR PROJET via `projets.<id>.timeoutSec`, et par
 *    `PIWEB_BUILDFARM_TIMEOUT_MS`) reste le garde-fou : atteint, le backend
 *    tue la commande entière ;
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
  rmSync,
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
/** Variable d'environnement surchargeant la limite PAR ÉTAPE (ms). */
export const BUILDFARM_STEP_TIMEOUT_ENV = "PIWEB_BUILDFARM_STEP_TIMEOUT_MS";
/** Délai max d'un job complet (snapshot + tests + tsc). */
export const BUILDFARM_TIMEOUT_MS = 20 * 60_000;
/** Limite par défaut d'UNE étape (surchargée par le réglage puis par l'env). */
export const BUILDFARM_STEP_TIMEOUT_MS = 5 * 60_000;
/** Bornes du délai max d'un job, en SECONDES (réglage `timeoutSec`). */
export const BUILDFARM_TIMEOUT_MIN_S = 60;
export const BUILDFARM_TIMEOUT_MAX_S = 7200;
/** Bornes de la limite par étape, en SECONDES (réglage `stepTimeoutSec`). */
export const BUILDFARM_STEP_TIMEOUT_MIN_S = 30;
export const BUILDFARM_STEP_TIMEOUT_MAX_S = 3600;
/** Délai max par défaut (s) et limite par étape par défaut (s). */
export const BUILDFARM_TIMEOUT_DEFAULT_S = Math.round(BUILDFARM_TIMEOUT_MS / 1000);
export const BUILDFARM_STEP_TIMEOUT_DEFAULT_S = Math.round(BUILDFARM_STEP_TIMEOUT_MS / 1000);
/**
 * Nombre maximum d'étapes retenues par la détection.
 *
 * 14 (et non 8) depuis que la détection couvre aussi `pytest` dans les
 * SOUS-DOSSIERS, les harnais maison `tests/…/run*.sh` et Android/Gradle : un
 * projet LIÉ (workspace de symlinks, type « Pi-Web linked ») cumule facilement
 * vitest + tsc par sous-projet + pytest + harnais + android (9 étapes déjà
 * atteintes avant ces élargissements, la dernière était silencieusement
 * perdue ; 4 sous-projets × (vitest + tsc) + pytest + harnais + android = 12).
 * Le délai max du job (`timeoutSec`) reste le garde-fou de durée.
 */
export const MAX_STEPS = 14;
/** Taille maximale gardée d'un journal d'étape (octets, on garde la FIN). */
export const STEP_LOG_MAX_BYTES = 256 * 1024;
/** Taille maximale d'un journal relu et mis dans le rapport (chars). */
export const STEP_LOG_MAX_CHARS = 20_000;
/** Extrait d'échec : nombre de lignes maximum. */
export const FAILURE_EXCERPT_LINES = 8;
/**
 * Exclusions par défaut du snapshot (chemins/globes relatifs au projet).
 *
 * `.gradle`, `build` et `local.properties` : sorties/caches d'un projet
 * Gradle/Android — jamais nécessaires dans la copie jetable, parfois
 * volumineux (`build/intermediates`), et `local.properties` porte des chemins
 * ABSOLUS de la machine (celui du projet, pas celui de la copie) : le script
 * le RÉÉCRIT dans la copie pour les étapes Gradle.
 * ⚠️ Les `exclusions` d'un PROJET remplacent cette liste (pas de fusion) :
 * un projet qui définit ses propres exclusions doit les répéter.
 */
export const DEFAULT_EXCLUSIONS: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  ".data",
  "*.tsbuildinfo",
  ".gradle",
  "build",
  "local.properties",
];
/** Emplacement du SDK Android dans l'image (Dockerfile, bloc Java/Android). */
export const ANDROID_SDK_DIR = "/opt/android-sdk";
/**
 * Commande de l'étape Android/Gradle. `chmod +x gradlew` d'abord : le bit
 * exécutable peut manquer (checkout Windows, archive) et `./gradlew` échouerait
 * en 126 ; `--console=plain` : pas de séquences ANSI dans le journal d'étape.
 */
export const ANDROID_TEST_CMD = "chmod +x gradlew && ./gradlew test --console=plain";
/**
 * Un dossier Gradle est-il visé par une étape (wrapper `gradlew` en tête de
 * commande) ? Sert au script : préparation du wrapper + `local.properties`.
 */
const GRADLEW_CMD_RE = /\bgradlew\b/;
/** Fichiers qui font d'un dossier la racine d'un projet Gradle. */
const GRADLE_SETTINGS_FILES = ["settings.gradle", "settings.gradle.kts"];
/** Fichiers de build Gradle d'un module. */
const GRADLE_BUILD_FILES = ["build.gradle", "build.gradle.kts"];
/** Plugins Android dans un `build.gradle(.kts)` ⇒ projet Android. */
const ANDROID_PLUGIN_RE = /\bcom\.android\.(?:application|library)\b/;
/** Entrées de `node_modules` JAMAIS liées (caches écrits à l'exécution). */
export const NODE_MODULES_SKIP: readonly string[] = [".vite", ".vite-temp", ".cache"];
/** Dossiers parcourus par la détection (profondeur, depuis la racine). */
export const DETECTION_MAX_DEPTH = 2;
/** Nombre maximum de dossiers candidats examinés. */
const DETECTION_MAX_DIRS = 40;
/** Dossiers jamais parcourus par la détection. */
const DETECTION_SKIP = new Set(["node_modules", ".git", "dist", ".data", "build", "coverage"]);
/**
 * Nombre maximum de harnais maison (`tests/…/run*.sh`) retenus.
 * Un harnais est une devinette (motif de nom) : on borne le bruit à 2 étapes.
 */
export const HARNESS_MAX_STEPS = 2;
/** Motif d'un harnais maison : un script `run*.sh` (nom commençant par « run »). */
const HARNESS_SCRIPT_RE = /^run[A-Za-z0-9._-]*\.sh$/;
/** Configuration pytest explicite dans un `pyproject.toml` (table dédiée). */
const PYPROJECT_PYTEST_RE = /^[ \t]*\[tool\.pytest\.ini_options\]/m;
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
  /**
   * Délai max d'un job POUR CE PROJET (secondes). Absent ⇒ délai global
   * (`config.timeoutSec`, puis défaut).
   */
  timeoutSec?: number;
  /** Limite d'UNE étape POUR CE PROJET (secondes). Absent ⇒ global. */
  stepTimeoutSec?: number;
}

export interface BuildfarmConfig {
  /** Interrupteur GLOBAL (défaut : true). */
  enabled: boolean;
  /** Délai max d'un job complet (secondes). Absent ⇒ défaut (1200 s). */
  timeoutSec?: number;
  /** Limite d'UNE étape (secondes). Absent ⇒ défaut (300 s). */
  stepTimeoutSec?: number;
  projets: Record<string, BuildfarmProjectConfig>;
}

/** Un entier dans les bornes (sinon `null`). */
function intInRange(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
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
    // Délais par projet : mêmes bornes que les globaux, hors bornes ⇒ ignorés.
    Object.assign(entry, timeoutFields(p));
    projets[id] = entry;
  }
  return { enabled: src.enabled !== false, ...timeoutFields(src), projets };
}

/** Champs de délai d'un JSON arbitraire (hors bornes ⇒ ignorés, jamais d'exception). */
function timeoutFields(src: Record<string, unknown>): { timeoutSec?: number; stepTimeoutSec?: number } {
  const timeoutSec = intInRange(src.timeoutSec, BUILDFARM_TIMEOUT_MIN_S, BUILDFARM_TIMEOUT_MAX_S);
  const stepTimeoutSec = intInRange(
    src.stepTimeoutSec,
    BUILDFARM_STEP_TIMEOUT_MIN_S,
    BUILDFARM_STEP_TIMEOUT_MAX_S,
  );
  return {
    ...(timeoutSec !== null ? { timeoutSec } : {}),
    ...(stepTimeoutSec !== null ? { stepTimeoutSec } : {}),
  };
}

/** Délais EFFECTIFS d'un réglage (défauts appliqués si absents). */
export function resolveBuildfarmTimeouts(config: BuildfarmConfig): {
  timeoutSec: number;
  stepTimeoutSec: number;
} {
  const timeoutSec = intInRange(config?.timeoutSec, BUILDFARM_TIMEOUT_MIN_S, BUILDFARM_TIMEOUT_MAX_S);
  const stepTimeoutSec = intInRange(
    config?.stepTimeoutSec,
    BUILDFARM_STEP_TIMEOUT_MIN_S,
    BUILDFARM_STEP_TIMEOUT_MAX_S,
  );
  return {
    timeoutSec: timeoutSec ?? BUILDFARM_TIMEOUT_DEFAULT_S,
    stepTimeoutSec: stepTimeoutSec ?? BUILDFARM_STEP_TIMEOUT_DEFAULT_S,
  };
}

/** Le délai global est-il imposé par la variable d'environnement (prioritaire) ? */
export function buildfarmTimeoutEnvOverride(): boolean {
  const raw = process.env[BUILDFARM_TIMEOUT_ENV]?.trim();
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0;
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

/**
 * Réglage EFFECTIF d'un projet (global ∧ projet) + exclusions retenues et
 * délais EFFECTIFS : le délai du PROJET (s'il est défini) prime sur le global,
 * qui prime sur le défaut. Les variables d'environnement restent prioritaires
 * (voir `buildfarmTimeoutMs` / `buildfarmStepTimeoutSec`).
 */
export function resolveProjectBuildfarmConfig(
  config: BuildfarmConfig,
  projectId: string,
): {
  enabled: boolean;
  exclusions: string[];
  commandes: BuildfarmStepConfig[] | null;
  timeoutSec: number;
  stepTimeoutSec: number;
} {
  const project = config.projets?.[projectId] ?? {};
  const enabled = config.enabled !== false && project.enabled !== false;
  const exclusions =
    Array.isArray(project.exclusions) && project.exclusions.length > 0
      ? project.exclusions
      : [...DEFAULT_EXCLUSIONS];
  const commandes =
    Array.isArray(project.commandes) && project.commandes.length > 0 ? project.commandes : null;
  const global = resolveBuildfarmTimeouts(config);
  const projectTimeout = timeoutFields(project as Record<string, unknown>);
  return {
    enabled,
    exclusions,
    commandes,
    timeoutSec: projectTimeout.timeoutSec ?? global.timeoutSec,
    stepTimeoutSec: projectTimeout.stepTimeoutSec ?? global.stepTimeoutSec,
  };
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

/** Contenu texte d'un fichier (`null` si absent ou illisible). */
function readTextFile(file: string): string | null {
  try {
    if (!existsSync(file)) return null;
    return readFileSync(file, "utf-8");
  } catch {
    return null;
  }
}

/** Le dossier porte-t-il des fichiers de test Python (`test_*.py` / `*_test.py`) ? */
function hasPythonTestFiles(abs: string): boolean {
  try {
    return readdirSync(abs).some((name) => /^(?:test_.+|[A-Za-z0-9_]+_test)\.py$/.test(name));
  } catch {
    return false;
  }
}

/**
 * Indice pytest d'un dossier — règle des SOUS-DOSSIERS (plus stricte qu'à la
 * racine, où la simple présence de `pyproject.toml`/`pytest.ini` suffit) :
 * `pytest.ini`, `conftest.py`, un `pyproject.toml` déclarant
 * `[tool.pytest.ini_options]`, ou un sous-dossier `tests/` contenant des
 * fichiers de test Python. Sans cette prudence, chaque dossier portant un
 * `pyproject.toml` (outillage, packaging) lancerait un pytest vide.
 */
function hasPytestSignal(abs: string): boolean {
  if (existsSync(path.join(abs, "pytest.ini"))) return true;
  if (existsSync(path.join(abs, "conftest.py"))) return true;
  const pyproject = readTextFile(path.join(abs, "pyproject.toml"));
  if (pyproject !== null && PYPROJECT_PYTEST_RE.test(pyproject)) return true;
  const testsDir = path.join(abs, "tests");
  return isDirectory(testsDir) && hasPythonTestFiles(testsDir);
}

/**
 * Le dossier est-il DÉJÀ couvert par une étape pytest (lui-même ou un ancêtre) ?
 * `pytest` collecte récursivement : une étape par sous-dossier ferait tourner
 * deux fois les mêmes tests.
 */
function isCoveredByPytestDir(dir: string, pytestDirs: string[]): boolean {
  return pytestDirs.some((p) => p === "." || dir === p || dir.startsWith(`${p}/`));
}

/** Un `build.gradle(.kts)` du dossier déclare-t-il un plugin Android ? */
function hasAndroidPluginBuildFile(abs: string): boolean {
  return GRADLE_BUILD_FILES.some((file) => {
    const text = readTextFile(path.join(abs, file));
    return text !== null && ANDROID_PLUGIN_RE.test(text);
  });
}

/**
 * Signal Android d'un dossier candidat :
 *  1. un wrapper `gradlew` à sa racine (projet Gradle, Android ou non) ;
 *  2. sinon `settings.gradle(.kts)` + un `build.gradle(.kts)` déclarant
 *     `com.android.application` ou `com.android.library` — à la racine OU dans
 *     un sous-dossier IMMÉDIAT (dans beaucoup de projets Android le plugin est
 *     déclaré par le module `app/`, pas par le `build.gradle` racine).
 */
function hasAndroidSignal(abs: string): boolean {
  if (existsSync(path.join(abs, "gradlew"))) return true;
  if (!GRADLE_SETTINGS_FILES.some((file) => existsSync(path.join(abs, file)))) return false;
  if (hasAndroidPluginBuildFile(abs)) return true;
  let names: string[];
  try {
    names = readdirSync(abs).filter((name) => !name.startsWith(".") && !DETECTION_SKIP.has(name));
  } catch {
    return false;
  }
  return names.some((name) => {
    const childAbs = path.join(abs, name);
    return isDirectory(childAbs) && hasAndroidPluginBuildFile(childAbs);
  });
}

/**
 * Le dossier est-il DÉJÀ couvert par une étape Android (lui-même ou un
 * ancêtre) ? Un projet Gradle se construit depuis sa racine : une étape par
 * module multiplierait les mêmes tests (et le même `gradlew`).
 */
function isCoveredByAndroidDir(dir: string, androidDirs: string[]): boolean {
  return androidDirs.some((p) => p === "." || dir === p || dir.startsWith(`${p}/`));
}

/** Scripts harnais (`run*.sh`) d'un dossier — fichiers réguliers, noms triés. */
function listHarnessScripts(abs: string): string[] {
  let names: string[];
  try {
    names = readdirSync(abs).filter((name) => HARNESS_SCRIPT_RE.test(name)).sort();
  } catch {
    return [];
  }
  return names.filter((name) => {
    try {
      return statSync(path.join(abs, name)).isFile();
    } catch {
      return false;
    }
  });
}

/** Le dossier est-il un dossier `tests` (ou situé dans un) ? */
function inTestsFolder(rel: string): boolean {
  return rel !== "." && rel.split("/").includes("tests");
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
 * `pytest` (racine ET sous-dossiers), Android/Gradle (`gradlew`, ou
 * `settings.gradle(.kts)` + plugin Android), les harnais maison
 * `tests/…/run*.sh`, `cargo test` (racine). Un projet sans rien de tout cela ⇒
 * `steps` vide (aucun job ne sera lancé — comportement voulu).
 */
export function detectBuildfarmCommands(projectRoot: string): BuildfarmDetection {
  const root = path.resolve(projectRoot || ".");
  const steps: BuildfarmStep[] = [];
  const nodeModulesDirs: string[] = [];
  /** Dossiers portant déjà une étape pytest (anti-doublon par ancêtre). */
  const pytestDirs: string[] = [];
  /** Racines Gradle/Android retenues (anti-doublon par ancêtre). */
  const androidDirs: string[] = [];
  /** Harnais maison repérés (chemins relatifs, ordre stable). */
  const harnessCandidates: string[] = [];
  let dropped = 0;
  const push = (step: BuildfarmStep): void => {
    if (steps.some((s) => s.name === step.name)) return;
    if (steps.length >= MAX_STEPS) {
      dropped += 1;
      return;
    }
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
        // `--no-install` : JAMAIS de téléchargement d'un paquet par npx (un
        // `tsc` absent du node_modules lié ferait installer le faux `tsc@2.0.4`).
        push({
          name: `${label} tests (vitest)`,
          cwd: dir,
          cmd: "npx --no-install vitest run --reporter=dot --maxWorkers=4",
        });
      } else if (testScript && !/no test specified/i.test(testScript)) {
        // Repli `npm test`. `CI=1` : les lanceurs connus (vitest, jest, mocha)
        // ne passent pas en mode « watch » (un script watch ne finit JAMAIS).
        // Si le script reste bloquant, la limite PAR ÉTAPE le tue (voir
        // STEPLIM dans le script).
        push({ name: `${label} tests (npm)`, cwd: dir, cmd: "CI=1 npm test --silent" });
      }
    }
    if (existsSync(path.join(abs, "tsconfig.json"))) {
      push({ name: `${label} tsc`, cwd: dir, cmd: "npx --no-install tsc --noEmit -p ." });
    }

    // pytest : à la RACINE les indices historiques (`pyproject.toml` ou
    // `pytest.ini`, même sans configuration pytest — comportement inchangé) ;
    // dans les SOUS-DOSSIERS les indices stricts (`hasPytestSignal`). Un dossier
    // déjà couvert par une étape pytest d'un ancêtre n'en reçoit pas
    // (pytest collecte récursivement). La commande reste `python3 -m pytest -q`
    // (aucun `npx`, aucun téléchargement). `python3` et NON `python` : l'image
    // n'installe pas `python-is-python3` (`python` n'existe pas dans le bac à
    // sable — 127), seul `/usr/bin/python3` est là ; `python3-pytest` est
    // installé par le bloc « Python » du Dockerfile.
    const rootPytestConfig =
      dir === "." &&
      (existsSync(path.join(abs, "pyproject.toml")) || existsSync(path.join(abs, "pytest.ini")));
    if (!isCoveredByPytestDir(dir, pytestDirs) && (rootPytestConfig || hasPytestSignal(abs))) {
      pytestDirs.push(dir);
      push({
        name: dir === "." ? "tests (pytest)" : `${label} tests (pytest)`,
        cwd: dir,
        cmd: "python3 -m pytest -q",
      });
    }

    // Android/Gradle : `gradlew` à la racine du dossier, ou `settings.gradle(.kts)`
    // + un `build.gradle(.kts)` déclarant un plugin Android. Anti-doublon par
    // ancêtre : une seule étape par projet Gradle (pas une par module).
    if (!isCoveredByAndroidDir(dir, androidDirs) && hasAndroidSignal(abs)) {
      androidDirs.push(dir);
    }

    // Harnais maison : un script `run*.sh` dans un dossier `tests` (ex.
    // `tests/front/runall.sh`). Motif étroit (nom exact, dossier `tests`,
    // profondeur de parcours bornée) et nombre d'étapes borné (HARNESS_MAX_STEPS) :
    // ces étapes sont exécutées par défaut, on refuse donc les devinettes larges.
    if (inTestsFolder(dir)) {
      for (const script of listHarnessScripts(abs)) harnessCandidates.push(`${dir}/${script}`);
    }
  }

  // Android/Gradle : APRÈS les étapes vitest/tsc/pytest (indices plus sûrs),
  // AVANT les harnais maison (devinettes de nom). Le script du job prépare
  // ensuite la copie : `chmod +x gradlew` + `local.properties` (sdk.dir).
  for (const dir of androidDirs) {
    push({
      name: dir === "." ? "tests (android)" : `${dirLabel(dir)} tests (android)`,
      cwd: dir,
      cmd: ANDROID_TEST_CMD,
    });
  }

  // Harnais : APRÈS les étapes de tests/typage détectées sur des indices sûrs.
  // Exécuté par `bash` (le bit exécutable n'est pas requis).
  for (const scriptRel of harnessCandidates.slice(0, HARNESS_MAX_STEPS)) {
    push({ name: `harnais ${scriptRel}`, cwd: ".", cmd: `bash ${shQuote(scriptRel)}` });
  }

  if (existsSync(path.join(root, "Cargo.toml"))) {
    push({
      name: "tests (cargo)",
      cwd: ".",
      cmd: "cargo test --quiet --target-dir /var/tmp/pi-bf-target",
    });
  }

  if (dropped > 0) {
    console.warn(
      `[buildfarm] detection: ${dropped} step(s) dropped (MAX_STEPS=${MAX_STEPS}) — raise MAX_STEPS or configure the commands manually`,
    );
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
  /** Limite d'UNE étape (secondes). 0/absent ⇒ défaut (300 s). */
  stepTimeoutSec?: number;
  /** Délai max du job (secondes) — recopié dans le rapport (garde-fou : le backend). */
  timeoutSec?: number;
}

/**
 * Script shell de tout un job : PLAN → snapshot → liens node_modules → étapes
 * → rapport. UNE SEULE commande (obligatoire : sous isolation, `/var/tmp` est un
 * tmpfs privé par invocation). PURE — testable sans rien exécuter.
 *
 * TROIS fichiers dans `reportDir` :
 *  - `plan.txt`  : écrit AVANT TOUT (étapes prévues, délais). Un job tué par le
 *    délai max laisse donc de quoi dire CE QUI ÉTAIT PRÉVU et OÙ ça s'arrêtait ;
 *  - `progress.txt` : ajouté étape par étape (début / fin / état) — même rôle ;
 *  - `report.txt` : rapport final (inchangé pour un job allé au bout).
 *
 * CHAQUE ÉTAPE a sa propre limite (`timeout --kill-after=5 -s TERM <s> …`) :
 * une étape trop longue est marquée « délai dépassé » et les suivantes
 * tournent quand même (sauf si le délai max du job est atteint, lui, tué par
 * le backend).
 */
export function buildBuildfarmScript(spec: BuildfarmRunSpec): string {
  const lines: string[] = [];
  const root = shQuote(spec.root);
  const stepLimitS =
    typeof spec.stepTimeoutSec === "number" && Number.isFinite(spec.stepTimeoutSec) && spec.stepTimeoutSec > 0
      ? Math.floor(spec.stepTimeoutSec)
      : BUILDFARM_STEP_TIMEOUT_DEFAULT_S;
  const jobTimeoutS =
    typeof spec.timeoutSec === "number" && Number.isFinite(spec.timeoutSec) && spec.timeoutSec > 0
      ? Math.floor(spec.timeoutSec)
      : BUILDFARM_TIMEOUT_DEFAULT_S;

  lines.push("set -u");
  lines.push("set -o pipefail");
  lines.push(`REPORT=${shQuote(spec.reportDir)}`);
  lines.push(`SNAP=${shQuote(spec.snapshotDir)}`);
  lines.push(`KEEP=${shQuote(spec.keepDir)}`);
  lines.push(`LOGMAX=${STEP_LOG_MAX_BYTES}`);
  lines.push(`STEPLIM=${stepLimitS}`);
  lines.push('mkdir -p "$REPORT" 2>/dev/null || { echo "buildfarm: report dir not writable" >&2; exit 1; }');
  lines.push('rm -f "$REPORT/report.txt" "$REPORT/plan.txt" "$REPORT/progress.txt" 2>/dev/null');
  lines.push('for f in "$REPORT"/step-*.log; do [ -e "$f" ] && rm -f "$f"; done');
  lines.push("t0=$(date +%s)");
  // La limite par étape suppose `timeout` (coreutils). Absent ⇒ on le DIT dans
  // le rapport (aucune limite par étape, le délai max du job reste le garde-fou).
  lines.push('if [ "$STEPLIM" -gt 0 ] && command -v timeout >/dev/null 2>&1; then STEPLOCK=1; else STEPLOCK=0; fi');
  lines.push("runstep() {");
  lines.push('  if [ "$STEPLOCK" -eq 1 ]; then');
  lines.push('    timeout --kill-after=5 -s TERM "$STEPLIM" "$@"');
  lines.push("  else");
  lines.push('    "$@"');
  lines.push("  fi");
  lines.push("}");

  // 0. PLAN — écrit AVANT le snapshot : même un job tué (délai max, arrêt) dit
  //    quelles étapes étaient prévues et laquelle était en cours.
  lines.push("{");
  lines.push('  echo "version=1"');
  lines.push(`  echo "project_id=${safeField(spec.projectId)}"`);
  lines.push(`  echo "label=${safeField(spec.label)}"`);
  lines.push(`  echo "run_number=${spec.runNumber}"`);
  lines.push('  echo "started_epoch=$t0"');
  lines.push(`  echo "timeout_s=${jobTimeoutS}"`);
  lines.push(`  echo "step_timeout_s=${stepLimitS}"`);
  lines.push('  echo "step_timeout_active=$STEPLOCK"');
  lines.push(`  echo "steps=${spec.steps.length}"`);
  spec.steps.forEach((step, i) => {
    lines.push(`  echo "step.${i}.name=${safeField(step.name)}"`);
    lines.push(`  echo "step.${i}.cwd=${safeField(step.cwd)}"`);
    lines.push(`  echo "step.${i}.cmd=${safeField(step.cmd)}"`);
  });
  lines.push('} > "$REPORT/plan.txt"');

  // 1. Snapshot (les liens symboliques sont DÉRÉFÉRENCÉS : un projet LIÉ —
  //    workspace de symlinks — doit être copié pour de vrai, sinon les tests
  //    tourneraient sur le code réel au lieu de la copie jetable).
  const excludes = spec.exclusions.map((e) => `--exclude=${shQuote(e)}`).join(" ");
  lines.push('rm -rf "$SNAP" 2>/dev/null; mkdir -p "$SNAP" 2>/dev/null || exit 1');
  lines.push(
    `tar -C ${root} -cf - -h ${excludes} . 2>"$REPORT/snapshot.err" | tar -C "$SNAP" -xf - 2>>"$REPORT/snapshot.err"`,
  );
  // ⚠️ Le code de sortie du tar EST contrôlé (`set -o pipefail` + TARRC) : une
  //    copie ratée ou partielle doit donner un rapport ERREUR explicite, jamais
  //    un ROUGE (les étapes tourneraient sur un arbre incomplet).
  lines.push("TARRC=$?");
  lines.push('BFERR=""');
  lines.push('if [ "$TARRC" -ne 0 ] || [ -z "$(ls -A "$SNAP" 2>/dev/null)" ]; then');
  lines.push("  DETAIL=$(tail -n 1 \"$REPORT/snapshot.err\" 2>/dev/null | tr -d '\\r\\n\"' | cut -c1-160)");
  lines.push('  BFERR="snapshot-failed: copie du projet en échec (tar code $TARRC)${DETAIL:+ : $DETAIL}"');
  lines.push("fi");
  // Contrôle d'arbre COMPLET : le dossier de chaque étape doit exister dans la
  // copie (sinon un `cd` raté passerait pour un test rouge).
  const stepDirs = Array.from(
    new Set(spec.steps.map((s) => (s.cwd || ".").replace(/^\.\//, "")).filter((d) => d !== ".")),
  );
  if (stepDirs.length > 0) {
    lines.push('if [ -z "$BFERR" ]; then');
    lines.push('  MISSING=""');
    for (const dir of stepDirs) lines.push(`  [ -d "$SNAP/${dir}" ] || MISSING="$MISSING ${dir}"`);
    lines.push('  [ -n "$MISSING" ] && BFERR="snapshot-incomplete: dossier absent de la copie :$MISSING"');
    lines.push("fi");
  }
  lines.push('if [ -n "$BFERR" ]; then');
  lines.push("  {");
  lines.push('    echo "version=1"');
  lines.push(`    echo "project_id=${safeField(spec.projectId)}"`);
  lines.push(`    echo "label=${safeField(spec.label)}"`);
  lines.push(`    echo "run_number=${spec.runNumber}"`);
  lines.push('    echo "duration_s=0"');
  lines.push(`    echo "timeout_s=${jobTimeoutS}"`);
  lines.push(`    echo "step_timeout_s=${stepLimitS}"`);
  lines.push('    echo "step_timeout_active=$STEPLOCK"');
  // Les étapes PRÉVUES sont listées (état « planned ») : un rapport ERREUR ne
  // doit jamais être muet sur ce que le job devait faire.
  lines.push(`    echo "steps=${spec.steps.length}"`);
  spec.steps.forEach((step, i) => {
    lines.push(`    echo "step.${i}.name=${safeField(step.name)}"`);
    lines.push(`    echo "step.${i}.cwd=${safeField(step.cwd)}"`);
    lines.push(`    echo "step.${i}.cmd=${safeField(step.cmd)}"`);
    lines.push(`    echo "step.${i}.state=planned"`);
  });
  lines.push('    echo "verdict=ERREUR"');
  lines.push('    echo "error=$BFERR"');
  lines.push('  } > "$REPORT/report.txt"');
  lines.push('  echo "$BFERR" >&2');
  lines.push('  rm -rf "$SNAP" 2>/dev/null');
  lines.push('  exit 1');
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

  // 2bis. Gradle/Android : dans la COPIE uniquement (jamais dans le dépôt
  //    vivant) — `gradlew` reçoit le bit exécutable (il peut manquer : checkout
  //    Windows, archive) et `local.properties` est RÉÉCRIT avec le SDK de
  //    l'image (`local.properties` du projet est exclu du snapshot : il porte
  //    des chemins absolus de la machine hôte).
  const gradleDirs = Array.from(
    new Set(
      spec.steps
        .filter((step) => GRADLEW_CMD_RE.test(step.cmd || ""))
        .map((step) => (step.cwd || ".").replace(/^\.\//, "")),
    ),
  );
  for (const dir of gradleDirs) {
    const gradleDir = dir === "." ? "$SNAP" : `$SNAP/${dir}`;
    lines.push(`if [ -d "${gradleDir}" ]; then`);
    lines.push(`  [ -f "${gradleDir}/gradlew" ] && chmod +x "${gradleDir}/gradlew" 2>/dev/null;`);
    lines.push(`  printf 'sdk.dir=%s\\n' ${shQuote(ANDROID_SDK_DIR)} > "${gradleDir}/local.properties" 2>/dev/null || true;`);
    lines.push("fi");
  }

  // 3. Étapes (tests + tsc) — la sortie de chacune va dans son journal.
  //    CHAQUE étape a sa propre limite (`runstep` = `timeout --kill-after=5`).
  //    Une étape en délai dépassé ne bloque pas les suivantes : le job continue.
  spec.steps.forEach((step, i) => {
    const cwdExpr = step.cwd && step.cwd !== "." ? `"$SNAP/${step.cwd}"` : '"$SNAP"';
    lines.push(`ts${i}=$(date +%s)`);
    lines.push(`echo "step.${i}.start=$ts${i}" >> "$REPORT/progress.txt"`);
    lines.push(`( cd ${cwdExpr} && runstep bash -c ${shQuote(step.cmd)} ) > "$REPORT/step-${i}.log" 2>&1`);
    lines.push(`c${i}=$?`);
    lines.push(`el${i}=$(( $(date +%s) - ts${i} ))`);
    lines.push(`to${i}=0`);
    lines.push(`if [ "$c${i}" -eq 124 ]; then to${i}=1`);
    lines.push(
      `elif [ "$STEPLIM" -gt 0 ] && [ "$c${i}" -eq 137 ] && [ "$el${i}" -ge "$STEPLIM" ]; then to${i}=1`,
    );
    lines.push("fi");
    lines.push(`st${i}=done; [ "$c${i}" -eq 0 ] || st${i}=failed; [ "$to${i}" -eq 1 ] && st${i}=timeout`);
    lines.push(`{ echo "step.${i}.exit=$c${i}"; echo "step.${i}.duration_s=$el${i}"; echo "step.${i}.state=$st${i}"; [ "$to${i}" -eq 1 ] && echo "step.${i}.timeout=1"; } >> "$REPORT/progress.txt"`);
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
  lines.push(`  echo "timeout_s=${jobTimeoutS}"`);
  lines.push(`  echo "step_timeout_s=${stepLimitS}"`);
  lines.push('  echo "step_timeout_active=$STEPLOCK"');
  lines.push(`  echo "steps=${spec.steps.length}"`);
  spec.steps.forEach((step, i) => {
    lines.push(`  echo "step.${i}.name=${safeField(step.name)}"`);
    lines.push(`  echo "step.${i}.cwd=${safeField(step.cwd)}"`);
    lines.push(`  echo "step.${i}.cmd=${safeField(step.cmd)}"`);
    lines.push(`  echo "step.${i}.state=$st${i}"`);
    lines.push(`  echo "step.${i}.exit=$c${i}"`);
    lines.push(`  echo "step.${i}.duration_s=$el${i}"`);
  });
  lines.push('  if [ "$FAILED" -eq 0 ]; then echo "verdict=VERT"; else echo "verdict=ROUGE"; fi');
  lines.push('} > "$REPORT/report.txt"');
  // ROUGE : le snapshot est DÉPLACÉ (même système de fichiers : `mv` au lieu
  // d'une copie complète) vers le dossier conservé.
  lines.push('if [ "$FAILED" -eq 0 ]; then rm -rf "$SNAP" 2>/dev/null; echo "snapshot=" >> "$REPORT/report.txt"; else rm -rf "$KEEP" 2>/dev/null; if mv "$SNAP" "$KEEP" 2>/dev/null; then echo "snapshot=$KEEP" >> "$REPORT/report.txt"; else echo "snapshot=" >> "$REPORT/report.txt"; fi; fi');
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
  /** false : l'étape n'a JAMAIS démarré (job arrêté, copie ratée…). Absent = démarrée. */
  started?: boolean;
  /** true : l'étape a dépassé sa PROPRE limite (délai par étape). */
  timedOut?: boolean;
  /** true : étape commencée mais jamais terminée (job interrompu ou tué). */
  interrupted?: boolean;
  /** Durée de l'étape (secondes), quand elle a tourné. */
  durationS?: number;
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
  /** Délai max accordé au job (secondes), 0 si inconnu. */
  timeoutS?: number;
  /** Limite par étape (secondes), 0 si aucune. */
  stepTimeoutS?: number;
  /** false : la limite par étape n'a PAS pu être appliquée (`timeout` absent). */
  stepTimeoutActive?: boolean;
}

/** Champs clé=valeur d'un fichier du rapport (lignes `clé=valeur`). */
function parseReportFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of String(text || "").split("\n")) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    fields.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  return fields;
}

/** Lit un entier de champ (undefined si absent/invalide). */
function fieldInt(fields: Map<string, string>, key: string): number | undefined {
  const raw = fields.get(key);
  if (raw === undefined || raw === "") return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

/** Limite par étape déclarée (0 si aucune) et son application effective. */
function timeoutMeta(fields: Map<string, string>): Pick<
  BuildfarmReport,
  "timeoutS" | "stepTimeoutS" | "stepTimeoutActive"
> {
  const timeoutS = fieldInt(fields, "timeout_s");
  const stepTimeoutS = fieldInt(fields, "step_timeout_s");
  const active = fields.get("step_timeout_active");
  return {
    ...(timeoutS !== undefined && timeoutS > 0 ? { timeoutS } : {}),
    ...(stepTimeoutS !== undefined && stepTimeoutS >= 0 ? { stepTimeoutS } : {}),
    ...(active === "0" || active === "1" ? { stepTimeoutActive: active === "1" } : {}),
  };
}

/** Parse `report.txt` (clé=valeur) + journaux d'étapes. PURE (I/O par l'appelant). */
export function parseBuildfarmReport(
  reportText: string,
  readStepLog?: (index: number) => string,
): BuildfarmReport {
  const fields = parseReportFields(reportText);
  const verdictRaw = fields.get("verdict") || "";
  const verdict: BuildfarmVerdict =
    verdictRaw === "VERT" || verdictRaw === "ROUGE" ? verdictRaw : "ERREUR";
  const stepCount = Number.parseInt(fields.get("steps") || "0", 10) || 0;
  const steps: BuildfarmStepResult[] = [];
  for (let i = 0; i < stepCount; i++) {
    const name = fields.get(`step.${i}.name`);
    if (name === undefined) continue;
    const state = fields.get(`step.${i}.state`) || "";
    const exitRaw = fields.get(`step.${i}.exit`);
    let exit = exitRaw === undefined || exitRaw === "" ? NaN : Number.parseInt(exitRaw, 10);
    if (!Number.isFinite(exit)) exit = state === "planned" ? -1 : 1;
    let log = "";
    try {
      log = readStepLog ? String(readStepLog(i) ?? "") : "";
    } catch {
      log = "";
    }
    const step: BuildfarmStepResult = {
      name,
      cwd: fields.get(`step.${i}.cwd`) || ".",
      cmd: fields.get(`step.${i}.cmd`) || "",
      exit,
      log: log.length > STEP_LOG_MAX_CHARS ? log.slice(-STEP_LOG_MAX_CHARS) : log,
    };
    if (state === "planned") step.started = false;
    if (state === "interrupted") step.interrupted = true;
    if (state === "timeout" || fields.get(`step.${i}.timeout`) === "1") step.timedOut = true;
    const dur = fieldInt(fields, `step.${i}.duration_s`);
    if (dur !== undefined && dur >= 0) step.durationS = dur;
    steps.push(step);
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
    ...timeoutMeta(fields),
  };
}

/**
 * Rapport d'un job INTERROMPU (délai max du job, arrêt, rapport absent) :
 * reconstitué depuis `plan.txt` (étapes PRÉVUES) et `progress.txt` (celles qui
 * ont démarré / fini). But : un rapport ERREUR ne doit jamais être muet — il
 * dit ce que le job devait faire et où il s'est arrêté. PURE.
 */
export function buildInterruptedBuildfarmReport(input: {
  planText: string;
  progressText: string;
  error: string;
  readStepLog?: (index: number) => string;
  /** Horodatage courant (secondes epoch) — injecté par les tests. */
  nowS?: number;
}): BuildfarmReport {
  const plan = parseReportFields(input.planText);
  const prog = parseReportFields(input.progressText);
  const stepCount = Number.parseInt(plan.get("steps") || "0", 10) || 0;
  const steps: BuildfarmStepResult[] = [];
  for (let i = 0; i < stepCount; i++) {
    const name = plan.get(`step.${i}.name`);
    if (name === undefined) continue;
    let log = "";
    try {
      log = input.readStepLog ? String(input.readStepLog(i) ?? "") : "";
    } catch {
      log = "";
    }
    const state = prog.get(`step.${i}.state`) || "";
    const exit = fieldInt(prog, `step.${i}.exit`);
    const step: BuildfarmStepResult = {
      name,
      cwd: plan.get(`step.${i}.cwd`) || ".",
      cmd: plan.get(`step.${i}.cmd`) || "",
      exit: exit ?? -1,
      log: log.length > STEP_LOG_MAX_CHARS ? log.slice(-STEP_LOG_MAX_CHARS) : log,
    };
    if (state === "done" || state === "failed" || state === "timeout") {
      if (state === "timeout" || prog.get(`step.${i}.timeout`) === "1") step.timedOut = true;
    } else if (prog.get(`step.${i}.start`) !== undefined) {
      step.interrupted = true;
      step.exit = -1;
    } else {
      step.started = false;
      step.exit = -1;
    }
    const dur = fieldInt(prog, `step.${i}.duration_s`);
    if (dur !== undefined && dur >= 0) step.durationS = dur;
    steps.push(step);
  }
  const startedEpoch = fieldInt(plan, "started_epoch");
  const nowS = input.nowS ?? Math.floor(Date.now() / 1000);
  const durationS =
    startedEpoch !== undefined && startedEpoch > 0 ? Math.max(0, nowS - startedEpoch) : 0;
  return {
    verdict: "ERREUR",
    projectId: plan.get("project_id") || "",
    label: plan.get("label") || "",
    runNumber: Number.parseInt(plan.get("run_number") || "0", 10) || 0,
    durationS,
    steps,
    snapshot: null,
    error: input.error,
    ...timeoutMeta(plan),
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

  // Où le job s'est ARRÊTÉ (ERREUR : délai max atteint, copie ratée…) : le
  // rapport doit dire ce qui était prévu et jusqu'où ça a été.
  const startedCount = report.steps.filter((s) => s.started !== false).length;
  const finished = report.steps.filter((s) => s.started !== false && !s.interrupted);
  if (report.error && report.steps.length > 0) {
    const lastStarted = [...report.steps].reverse().find((s) => s.started !== false);
    const lastFinished = [...finished].reverse()[0];
    const parts: string[] = [];
    parts.push(
      lastStarted
        ? `dernière étape commencée : « ${lastStarted.name} »`
        : "aucune étape commencée",
    );
    parts.push(
      lastFinished ? `dernière étape terminée : « ${lastFinished.name} »` : "aucune étape terminée",
    );
    out.push(`Arrêt : ${parts.join(" ; ")} (${finished.length}/${report.steps.length} étape(s) terminée(s))`);
  }
  if (report.stepTimeoutActive === false) {
    out.push("Limite par étape indisponible (commande `timeout` absente du bac à sable) : seul le délai max du job s'applique.");
  }

  report.steps.forEach((step, index) => {
    const cmdLine = clipLine(step.cmd, 90);
    if (step.started === false) {
      out.push(`⬜ ${step.name} — non exécutée — ${cmdLine}`);
      return;
    }
    if (step.interrupted) {
      out.push(`⏹ ${step.name} — interrompue (arrêt du job) — ${cmdLine}`);
      return;
    }
    if (step.timedOut) {
      const secs = step.durationS ?? report.stepTimeoutS ?? 0;
      const more = index < report.steps.length - 1 ? ", suite poursuivie" : "";
      out.push(`❌ ${step.name} — délai dépassé (${secs} s)${more} — ${cmdLine}`);
      const excerpt = extractFailureExcerpt(step.log);
      if (excerpt.length > 0) {
        out.push("   extrait :");
        for (const line of excerpt) out.push(`   ${line}`);
      }
      return;
    }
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
    out.push(`${ok ? "✅" : "❌"} ${step.name}${parts.length > 0 ? ` — ${parts.join(", ")}` : ""} — ${cmdLine}`);
    if (!ok) {
      const excerpt = extractFailureExcerpt(step.log);
      if (excerpt.length > 0) {
        out.push("   extrait :");
        for (const line of excerpt) out.push(`   ${line}`);
      }
    }
  });

  // Rejeu : seulement si au moins une étape a RÉELLEMENT tourné (sinon il n'y
  // a pas de copie à utiliser).
  if (startedCount > 0) {
    const failed =
      report.steps.find((s) => s.started !== false && (s.timedOut || s.exit !== 0)) ??
      report.steps.find((s) => s.started !== false) ??
      report.steps[0];
    const base = report.snapshot || "(snapshot supprimé — relance l'autotest avec lancer_autotest)";
    const cwd = failed.cwd && failed.cwd !== "." ? `${base}/${failed.cwd}` : base;
    out.push(`Rejouer la 1re étape : cd ${cwd} && ${clipLine(failed.cmd, 120)}`);
  }
  if (report.snapshot) {
    out.push(
      report.verdict === "ROUGE"
        ? `Snapshot conservé : ${report.snapshot}`
        : `Copie de travail laissée en place : ${report.snapshot}`,
    );
  }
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

  const config = loadBuildfarmConfig();
  const cfg = resolveProjectBuildfarmConfig(config, projectId);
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
    // Délais : celui du PROJET s'il est défini, sinon le global
    // (`.data/buildfarm.json`) ; la variable d'env reste prioritaire
    // (buildfarmTimeoutMs / buildfarmStepTimeoutSec).
    timeoutSec: cfg.timeoutSec,
    stepTimeoutSec: cfg.stepTimeoutSec,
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
  /** Délai max du job (secondes), 0/absent ⇒ défaut (1200 s). */
  timeoutSec?: number;
  /** Limite d'UNE étape (secondes), 0/absent ⇒ défaut (300 s). */
  stepTimeoutSec?: number;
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

/**
 * Délai max EFFECTIF d'un job (ms) : variable d'environnement (prioritaire,
 * pour les tests et l'exploitation) → réglage `timeoutSec` → défaut (20 min).
 */
export function buildfarmTimeoutMs(plan?: { timeoutSec?: number }): number {
  const raw = process.env[BUILDFARM_TIMEOUT_ENV]?.trim();
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(n) && n > 0) return n;
  const fromPlan = plan?.timeoutSec;
  if (typeof fromPlan === "number" && Number.isFinite(fromPlan) && fromPlan > 0) {
    return Math.round(fromPlan * 1000);
  }
  return BUILDFARM_TIMEOUT_MS;
}

/**
 * Limite par étape EFFECTIVE (secondes) : env (prioritaire) → réglage
 * `stepTimeoutSec` → défaut (300 s).
 */
export function buildfarmStepTimeoutSec(plan?: { stepTimeoutSec?: number }): number {
  const raw = process.env[BUILDFARM_STEP_TIMEOUT_ENV]?.trim();
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(n) && n > 0) return Math.max(1, Math.ceil(n / 1000));
  const fromPlan = plan?.stepTimeoutSec;
  if (typeof fromPlan === "number" && Number.isFinite(fromPlan) && fromPlan > 0) {
    return Math.max(1, Math.floor(fromPlan));
  }
  return BUILDFARM_STEP_TIMEOUT_DEFAULT_S;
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
      // Même en cas d'exception : les étapes PRÉVUES sont listées (jamais muet).
      steps: plan.steps.map((s) => ({
        name: s.name,
        cwd: s.cwd,
        cmd: s.cmd,
        exit: -1,
        log: "",
        started: false,
      })),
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
  // Snapshot TRANSITOIRE : dans le /tmp du PROJET (= disque de l'hôte), jamais
  // dans `/var/tmp` (tmpfs = RAM, et partagé avec les suites de tests qui y
  // supprimaient le snapshot en cours de route). Nom unique par job (pid).
  const snapName = `.bf-snap-${runNumber}-${process.pid}`;
  const hostSnapshotDir = path.join(tmpDir, snapName);
  // Ménage : un snapshot transitoire laissé par un job KILLÉ (arrêt manuel,
  // crash) n'est jamais réutilisé (le rapport vit ailleurs) → on le supprime.
  // Sûr : la file garantit 1 job par projet, donc un seul snapshot à la fois.
  try {
    for (const name of readdirSync(tmpDir)) {
      if (name.startsWith(".bf-snap-")) {
        rmSync(path.join(tmpDir, name), { recursive: true, force: true });
      }
    }
  } catch {
    /* /tmp du projet absent ou illisible : rien à nettoyer */
  }
  // Chemins tels que le SCRIPT les voit (sous bwrap, /tmp = /tmp du projet).
  const reportDir = sandboxed ? "/tmp/buildfarm/last" : hostReportDir;
  const keepDir = sandboxed ? `/tmp/pi-bf-${runNumber}` : hostKeepDir;
  const snapshotDir = sandboxed ? `/tmp/${snapName}` : hostSnapshotDir;

  const timeoutMs = buildfarmTimeoutMs(plan);
  const timeoutS = Math.max(1, Math.ceil(timeoutMs / 1000));
  const stepTimeoutSec = buildfarmStepTimeoutSec(plan);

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
    timeoutSec: timeoutS,
    stepTimeoutSec,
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

  const res = await spawnBuildfarmProcess(argv, spawnCwd, signal, timeoutMs);

  const readStepLog = (index: number): string => {
    const file = path.join(hostReportDir, `step-${index}.log`);
    try {
      return existsSync(file) ? readFileSync(file, "utf-8") : "";
    } catch {
      return "";
    }
  };
  const readText = (name: string): string => {
    const file = path.join(hostReportDir, name);
    try {
      return existsSync(file) ? readFileSync(file, "utf-8") : "";
    } catch {
      return "";
    }
  };

  /**
   * Rapport d'un job sans `report.txt` (délai max atteint, arrêt, rapport
   * illisible) : reconstitué depuis `plan.txt` + `progress.txt` → il dit les
   * étapes PRÉVUES et où ça s'est arrêté (jamais un ERREUR muet).
   */
  const partialReport = (error: string): BuildfarmReport => {
    const built = buildInterruptedBuildfarmReport({
      planText: readText("plan.txt"),
      progressText: readText("progress.txt"),
      error,
      readStepLog,
    });
    return {
      ...built,
      projectId: built.projectId || plan.projectId,
      label: built.label || plan.label,
      runNumber: built.runNumber || runNumber,
      timeoutS: built.timeoutS ?? timeoutS,
      stepTimeoutS: built.stepTimeoutS ?? stepTimeoutSec,
      // Job tué : la copie de travail existe encore → on la SIGNALE (chemin hôte).
      snapshot: built.snapshot ?? (existsSync(hostSnapshotDir) ? hostSnapshotDir : null),
    };
  };

  if (signal.aborted) return partialReport("job arrêté");
  // Délai max du job atteint : le backend a tué la commande entière (une seule
  // commande dans le bac à sable) — le rapport partiel dit où on en était.
  if (res.timedOut) return partialReport(`délai max dépassé (${timeoutS} s)`);

  const reportText = readText("report.txt");
  if (!reportText.trim()) {
    const detail = (res.stderr || res.stdout || "").trim().split("\n").slice(-4).join(" | ");
    return partialReport(
      `aucun rapport produit (code ${res.exitCode ?? "?"})${detail ? ` : ${detail.slice(0, 200)}` : ""}`,
    );
  }

  return parseBuildfarmReport(reportText, readStepLog);
}

/** Nombre de jobs lancés depuis le démarrage (diagnostic / tests). */
export function buildfarmRunCount(): number {
  return runCounter;
}
