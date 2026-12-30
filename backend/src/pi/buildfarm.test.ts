/**
 * buildfarm.test.ts — AUTOTEST EN FOND (job natif du backend).
 *
 * Verrouille les points qui casseraient SILENCIEUSEMENT la fonctionnalité :
 *  - le RÉGLAGE (.data/buildfarm.json) : défauts, résolution par projet ;
 *  - la DÉTECTION des commandes (package.json/vitest, tsc, pytest, cargo) ;
 *  - le SCRIPT du snapshot (exclusions tar, `.data`, liens node_modules par
 *    entrée sans les caches, UNE seule commande par étape) ;
 *  - le RAPPORT : parsing, VERDICT EN TÊTE, extraits d'échec, commande pour rejouer ;
 *  - la FILE : 1 job par projet, « à refaire » relancé UNE fois, arrêt ;
 *  - le DÉCLENCHEUR : fin de run seulement (agent_settled / subagent_end),
 *    jamais un delta ; garde-fou anti-boucle par empreinte du projet ;
 *  - la LIVRAISON : customType `buildfarm_result`, tour déclenché sur ROUGE seulement ;
 *  - une exécution RÉELLE (sans bwrap : réglage d'isolation désactivé).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Réglage d'isolation TEMPORAIRE inexistant ⇒ isolation DÉSACTIVÉE : aucun état
// partagé avec .data/isolation.json du serveur (cf. piège documenté), et le
// runner réel écrit dans le /tmp du projet sans bwrap.
const { ISOLATION_CONFIG_FILE } = vi.hoisted(() => {
  const file = `/tmp/piweb-bf-iso-${process.pid}-${Date.now()}.json`;
  process.env.PIWEB_ISOLATION_CONFIG = file;
  return { ISOLATION_CONFIG_FILE: file };
});

import {
  ANDROID_SDK_DIR,
  ANDROID_TEST_CMD,
  BUILDFARM_CONFIG_ENV,
  BUILDFARM_STEP_TIMEOUT_ENV,
  BUILDFARM_TIMEOUT_DEFAULT_S,
  BUILDFARM_TIMEOUT_ENV,
  DEFAULT_EXCLUSIONS,
  HARNESS_MAX_STEPS,
  MAX_STEPS,
  buildBuildfarmScript,
  buildInterruptedBuildfarmReport,
  buildfarmConfigFile,
  buildfarmStepTimeoutSec,
  buildfarmTimeoutMs,
  computeProjectFingerprint,
  deliverBuildfarmResultToSession,
  detectBuildfarmCommands,
  enqueueBuildfarmRun,
  extractFailureExcerpt,
  formatBuildfarmReport,
  getBuildfarmJobStatus,
  isBuildfarmTurnEndEvent,
  loadBuildfarmConfig,
  normalizeBuildfarmConfig,
  notifyBuildfarmTurnEnded,
  parseBuildfarmReport,
  parseTscErrors,
  parseVitestSummary,
  resetBuildfarmForTests,
  resolveBuildfarmTimeouts,
  resolveProjectBuildfarmConfig,
  runBuildfarmInSandbox,
  saveBuildfarmConfig,
  setBuildfarmDelivery,
  setBuildfarmLastFingerprintForTests,
  setBuildfarmRunnerForTests,
  shQuote,
  stopBuildfarmRun,
  type BuildfarmJobPlan,
  type BuildfarmReport,
} from "./buildfarm.js";

// ── Utilitaires de test ─────────────────────────────────

const TMP_ROOTS: string[] = [];

function makeTmpDir(prefix = "piweb-bf-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  TMP_ROOTS.push(dir);
  return dir;
}

/** Projet jouet : `backend/package.json` (vitest) + `tsconfig.json`. */
function makeFakeProject(): string {
  const root = makeTmpDir();
  mkdirSync(path.join(root, "backend"), { recursive: true });
  writeFileSync(
    path.join(root, "backend", "package.json"),
    JSON.stringify({ name: "x", scripts: { test: "vitest run" } }),
  );
  writeFileSync(path.join(root, "backend", "tsconfig.json"), "{}");
  return root;
}

function report(over: Partial<BuildfarmReport> = {}): BuildfarmReport {
  return {
    verdict: "VERT",
    projectId: "pid-1",
    label: "Pi-Web",
    runNumber: 1,
    durationS: 95,
    steps: [
      { name: "backend tests (vitest)", cwd: "backend", cmd: "npx vitest run", exit: 0, log: "" },
    ],
    snapshot: null,
    error: null,
    ...over,
  };
}

const VITEST_GREEN_LOG = [
  " Test Files  130 passed (130)",
  "      Tests  1952 passed (1952)",
].join("\n");

const VITEST_RED_LOG = [
  " FAIL  src/pi/buildfarm.test.ts > file > ajoute « à refaire »",
  " AssertionError: expected 1 to be 2",
  " Test Files  1 failed | 129 passed (130)",
  "      Tests  2 failed | 1950 passed (1952)",
].join("\n");

beforeEach(() => {
  resetBuildfarmForTests();
  // Réglage par défaut : fichier inexistant ⇒ { enabled: true, projets: {} }.
  const cfgBase = path.join(os.tmpdir(), `piweb-bf-cfg-${process.pid}-${Date.now()}.json`);
  if (existsSync(cfgBase)) rmSync(cfgBase);
  process.env[BUILDFARM_CONFIG_ENV] = cfgBase;
});

afterAll(() => {
  for (const dir of TMP_ROOTS) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  try {
    if (existsSync(ISOLATION_CONFIG_FILE)) rmSync(ISOLATION_CONFIG_FILE);
  } catch {
    /* ignore */
  }
});

// ── Réglage ─────────────────────────────────────────────

describe("réglage buildfarm (.data/buildfarm.json)", () => {
  it("fichier absent ⇒ buildfarm globalement ACTIF, aucun projet surcharge", () => {
    const cfg = loadBuildfarmConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.projets).toEqual({});
  });

  it("la variable d'environnement surcharge le chemin du fichier (tests)", () => {
    expect(buildfarmConfigFile()).toBe(process.env[BUILDFARM_CONFIG_ENV]);
  });

  it("normalisation tolérante : types invalides ignorés, jamais d'exception", () => {
    const cfg = normalizeBuildfarmConfig({
      enabled: false,
      projets: {
        a: { enabled: false, commandes: [{ commande: "npm test", dossier: "backend" }, { commande: "" }] },
        b: "pas un objet",
        c: { exclusions: ["node_modules", 42] },
      },
    });
    expect(cfg.enabled).toBe(false);
    expect(cfg.projets.a.enabled).toBe(false);
    expect(cfg.projets.a.commandes).toEqual([{ commande: "npm test", dossier: "backend" }]);
    expect(cfg.projets.b).toBeUndefined();
    expect(cfg.projets.c.exclusions).toEqual(["node_modules"]);
  });

  it("résolution par projet : global ∧ projet, exclusions par défaut sinon", () => {
    const cfg = normalizeBuildfarmConfig({
      enabled: true,
      projets: { off: { enabled: false }, ex: { exclusions: ["node_modules"] } },
    });
    expect(resolveProjectBuildfarmConfig(cfg, "off")).toMatchObject({ enabled: false });
    const other = resolveProjectBuildfarmConfig(cfg, "inconnu");
    expect(other.enabled).toBe(true);
    expect(other.exclusions).toEqual([...DEFAULT_EXCLUSIONS]);
    expect(other.commandes).toBeNull();
    expect(resolveProjectBuildfarmConfig(cfg, "ex").exclusions).toEqual(["node_modules"]);
  });

  it("save → load (aller-retour)", () => {
    saveBuildfarmConfig({ enabled: true, projets: { p: { enabled: false } } });
    const cfg = loadBuildfarmConfig();
    expect(cfg.projets.p.enabled).toBe(false);
  });

  it("délais : timeoutSec / stepTimeoutSec survivent à l'aller-retour, hors bornes ignorés", () => {
    saveBuildfarmConfig({ enabled: true, timeoutSec: 900, stepTimeoutSec: 120, projets: {} });
    const cfg = loadBuildfarmConfig();
    expect(cfg.timeoutSec).toBe(900);
    expect(cfg.stepTimeoutSec).toBe(120);
    // Hors bornes / mauvais type ⇒ simplement ignorés (défauts appliqués)
    expect(normalizeBuildfarmConfig({ enabled: true, timeoutSec: 5 }).timeoutSec).toBeUndefined();
    expect(normalizeBuildfarmConfig({ enabled: true, timeoutSec: 99999 }).timeoutSec).toBeUndefined();
    expect(normalizeBuildfarmConfig({ enabled: true, timeoutSec: "900" as any }).timeoutSec).toBeUndefined();
    expect(normalizeBuildfarmConfig({ enabled: true, timeoutSec: 90.5 }).timeoutSec).toBeUndefined();
    expect(
      normalizeBuildfarmConfig({ enabled: true, stepTimeoutSec: 10 }).stepTimeoutSec,
    ).toBeUndefined();
  });

  it("resolveBuildfarmTimeouts : réglage sinon défauts (1200 s / 300 s)", () => {
    expect(resolveBuildfarmTimeouts({ enabled: true, projets: {} })).toEqual({
      timeoutSec: BUILDFARM_TIMEOUT_DEFAULT_S,
      stepTimeoutSec: 300,
    });
    expect(
      resolveBuildfarmTimeouts({ enabled: true, timeoutSec: 600, stepTimeoutSec: 90, projets: {} }),
    ).toEqual({ timeoutSec: 600, stepTimeoutSec: 90 });
  });

  it("délais EFFECTIFS : variable d'env prioritaire, sinon réglage, sinon défaut", () => {
    const savedTimeout = process.env[BUILDFARM_TIMEOUT_ENV];
    const savedStep = process.env[BUILDFARM_STEP_TIMEOUT_ENV];
    try {
      delete process.env[BUILDFARM_TIMEOUT_ENV];
      delete process.env[BUILDFARM_STEP_TIMEOUT_ENV];
      expect(buildfarmTimeoutMs()).toBe(BUILDFARM_TIMEOUT_DEFAULT_S * 1000);
      expect(buildfarmTimeoutMs({ timeoutSec: 600 })).toBe(600_000);
      expect(buildfarmStepTimeoutSec()).toBe(300);
      expect(buildfarmStepTimeoutSec({ stepTimeoutSec: 90 })).toBe(90);
      // L'env reste PRIORITAIRE sur le réglage.
      process.env[BUILDFARM_TIMEOUT_ENV] = "45000";
      process.env[BUILDFARM_STEP_TIMEOUT_ENV] = "7000";
      expect(buildfarmTimeoutMs({ timeoutSec: 600 })).toBe(45000);
      expect(buildfarmStepTimeoutSec({ stepTimeoutSec: 90 })).toBe(7);
    } finally {
      if (savedTimeout === undefined) delete process.env[BUILDFARM_TIMEOUT_ENV];
      else process.env[BUILDFARM_TIMEOUT_ENV] = savedTimeout;
      if (savedStep === undefined) delete process.env[BUILDFARM_STEP_TIMEOUT_ENV];
      else process.env[BUILDFARM_STEP_TIMEOUT_ENV] = savedStep;
    }
  });
});

// ── Délais par projet ──────────────────────────────────

describe("délais par projet (projets.<id>.timeoutSec / stepTimeoutSec)", () => {
  it("normalisation : délais du projet conservés, hors bornes ignorés", () => {
    const cfg = normalizeBuildfarmConfig({
      enabled: true,
      timeoutSec: 600,
      projets: {
        p1: { timeoutSec: 3600, stepTimeoutSec: 900 },
        p2: { timeoutSec: 5, stepTimeoutSec: 99999 },
        p3: { timeoutSec: 120.5 },
      },
    });
    expect(cfg.projets.p1).toMatchObject({ timeoutSec: 3600, stepTimeoutSec: 900 });
    expect(cfg.projets.p2.timeoutSec).toBeUndefined();
    expect(cfg.projets.p2.stepTimeoutSec).toBeUndefined();
    expect(cfg.projets.p3.timeoutSec).toBeUndefined();
  });

  it("resolveProjectBuildfarmConfig : le délai du PROJET prime, sinon le global, sinon le défaut", () => {
    const cfg = normalizeBuildfarmConfig({
      enabled: true,
      timeoutSec: 900,
      stepTimeoutSec: 120,
      projets: { p1: { timeoutSec: 3600 }, p2: {} },
    });
    expect(resolveProjectBuildfarmConfig(cfg, "p1")).toMatchObject({
      timeoutSec: 3600,
      stepTimeoutSec: 120,
    });
    expect(resolveProjectBuildfarmConfig(cfg, "p2")).toMatchObject({
      timeoutSec: 900,
      stepTimeoutSec: 120,
    });
    // Projet inconnu ou réglage vide ⇒ défauts du module.
    expect(resolveProjectBuildfarmConfig(cfg, "inconnu")).toMatchObject({ timeoutSec: 900 });
    const vide = normalizeBuildfarmConfig({ enabled: true });
    expect(resolveProjectBuildfarmConfig(vide, "p")).toMatchObject({
      timeoutSec: BUILDFARM_TIMEOUT_DEFAULT_S,
      stepTimeoutSec: 300,
    });
  });

  it("enqueue : le job reçoit le délai du PROJET, pas le global", () => {
    saveBuildfarmConfig(
      normalizeBuildfarmConfig({
        enabled: true,
        timeoutSec: 900,
        stepTimeoutSec: 120,
        projets: {
          "pid-t": {
            timeoutSec: 2400,
            stepTimeoutSec: 600,
            commandes: [{ nom: "jouet", commande: "echo ok" }],
          },
        },
      }),
    );
    const { started } = controlledRunner();
    expect(enqueueBuildfarmRun({ projectId: "pid-t", cwd: makeTmpDir(), reason: "tool" }).started).toBe(
      true,
    );
    expect(started[0].plan.timeoutSec).toBe(2400);
    expect(started[0].plan.stepTimeoutSec).toBe(600);
    started[0].finish(report({ projectId: "pid-t" }));
  });

  it("enqueue : sans délai de projet, le global (puis le défaut) s'applique", () => {
    saveBuildfarmConfig(
      normalizeBuildfarmConfig({
        enabled: true,
        timeoutSec: 900,
        stepTimeoutSec: 120,
        projets: { "pid-g": { commandes: [{ nom: "jouet", commande: "echo ok" }] } },
      }),
    );
    const { started } = controlledRunner();
    enqueueBuildfarmRun({ projectId: "pid-g", cwd: makeTmpDir(), reason: "tool" });
    expect(started[0].plan.timeoutSec).toBe(900);
    expect(started[0].plan.stepTimeoutSec).toBe(120);
    started[0].finish(report({ projectId: "pid-g" }));
  });
});

// ── Détection ───────────────────────────────────────────

describe("détection des commandes du projet", () => {
  it("package.json vitest + tsconfig ⇒ tests vitest puis tsc, dans le sous-dossier", () => {
    const root = makeFakeProject();
    const { steps } = detectBuildfarmCommands(root);
    expect(steps.map((s) => s.name)).toEqual(["backend tests (vitest)", "backend tsc"]);
    expect(steps[0]).toMatchObject({ cwd: "backend" });
    expect(steps[0].cmd).toContain("npx --no-install vitest run");
    expect(steps[1].cmd).toContain("npx --no-install tsc --noEmit");
    // Jamais de téléchargement par npx (un `tsc` manquant installerait le faux
    // paquet `tsc@2.0.4` au lieu d'échouer clairement).
    for (const s of steps) expect(s.cmd).not.toMatch(/npx (?!-)/);
  });

  it("projet sans rien de tout cela ⇒ aucune commande (donc aucun job)", () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "README.md"), "vide");
    expect(detectBuildfarmCommands(root).steps).toEqual([]);
  });

  it("npm test classique (sans vitest) ⇒ npm test, en mode NON interactif (CI=1)", () => {
    const root = makeTmpDir();
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "x", scripts: { test: "node run-tests.js" } }),
    );
    const { steps } = detectBuildfarmCommands(root);
    expect(steps).toHaveLength(1);
    // `CI=1` : un lanceur en mode « watch » ne finirait jamais (la limite par
    // étape du script reste le filet de sécurité).
    expect(steps[0].cmd).toBe("CI=1 npm test --silent");
  });

  it("pytest et cargo sont détectés à la racine", () => {
    const py = makeTmpDir();
    writeFileSync(path.join(py, "pyproject.toml"), "");
    const pySteps = detectBuildfarmCommands(py).steps;
    expect(pySteps.map((s) => s.name)).toContain("tests (pytest)");
    expect(pySteps.find((s) => s.name === "tests (pytest)")?.cmd).toBe("python3 -m pytest -q");

    const rust = makeTmpDir();
    writeFileSync(path.join(rust, "Cargo.toml"), "");
    const steps = detectBuildfarmCommands(rust).steps;
    expect(steps.map((s) => s.name)).toContain("tests (cargo)");
    expect(steps.find((s) => s.name === "tests (cargo)")?.cmd).toContain("--target-dir /var/tmp");
  });

  it("un node_modules présent est signalé pour les liens du snapshot", () => {
    const root = makeFakeProject();
    mkdirSync(path.join(root, "backend", "node_modules", "pkg"), { recursive: true });
    expect(detectBuildfarmCommands(root).nodeModulesDirs).toEqual(["backend"]);
  });

  it("projet LIÉ (workspace de symlinks) : les sous-projets sont détectés (profondeur 2)", () => {
    const group = makeTmpDir();
    const sub = makeFakeProject();
    symlinkSync(sub, path.join(group, "Pi-Web"), "dir");
    writeFileSync(path.join(group, "AGENTS.md"), "consignes");
    const { steps } = detectBuildfarmCommands(group);
    expect(steps.map((s) => s.name)).toEqual(["Pi-Web/backend tests (vitest)", "Pi-Web/backend tsc"]);
    expect(steps[0].cwd).toBe("Pi-Web/backend");
  });

  // ── Élargissement 2026-12-28 : pytest en sous-dossier + harnais maison ──

  it("pytest dans un SOUS-DOSSIER (conftest.py) ⇒ étape au dossier trouvé", () => {
    const root = makeTmpDir();
    mkdirSync(path.join(root, "service", "tests"), { recursive: true });
    writeFileSync(path.join(root, "service", "tests", "conftest.py"), "");
    writeFileSync(path.join(root, "service", "tests", "test_api.py"), "def test_ok(): pass\n");
    const { steps } = detectBuildfarmCommands(root);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ name: "service tests (pytest)", cwd: "service", cmd: "python3 -m pytest -q" });
    // `python3` et non `python` : l'image n'installe pas `python-is-python3`
    // (`python` est introuvable dans le bac à sable), seul /usr/bin/python3 existe.
    expect(steps[0].cmd.startsWith("python3 ")).toBe(true);
    // Aucun `npx` dans une commande pytest.
    expect(steps[0].cmd).not.toContain("npx");
  });

  it("pytest dans un sous-dossier : indices reconnus = pytest.ini, pyproject [tool.pytest.ini_options], tests/test_*.py", () => {
    // pyproject.toml SANS configuration pytest ⇒ pas de pytest (évite le bruit).
    const plain = makeTmpDir();
    mkdirSync(path.join(plain, "tool"), { recursive: true });
    writeFileSync(path.join(plain, "tool", "pyproject.toml"), "[project]\nname = 'tool'\n");
    expect(detectBuildfarmCommands(plain).steps).toEqual([]);

    const withOptions = makeTmpDir();
    mkdirSync(path.join(withOptions, "tool"), { recursive: true });
    writeFileSync(
      path.join(withOptions, "tool", "pyproject.toml"),
      "[project]\nname = 'tool'\n\n[tool.pytest.ini_options]\ntestpaths = ['tests']\n",
    );
    expect(detectBuildfarmCommands(withOptions).steps.map((s) => s.name)).toEqual([
      "tool tests (pytest)",
    ]);

    const withPytestIni = makeTmpDir();
    mkdirSync(path.join(withPytestIni, "tool"), { recursive: true });
    writeFileSync(path.join(withPytestIni, "tool", "pytest.ini"), "[pytest]\n");
    expect(detectBuildfarmCommands(withPytestIni).steps.map((s) => s.name)).toEqual([
      "tool tests (pytest)",
    ]);

    // Dossier `tests/` portant des fichiers test_*.py (sans conftest ni pytest.ini).
    const withTestsDir = makeTmpDir();
    mkdirSync(path.join(withTestsDir, "tool", "tests"), { recursive: true });
    writeFileSync(path.join(withTestsDir, "tool", "tests", "test_x.py"), "def test_a(): pass\n");
    expect(detectBuildfarmCommands(withTestsDir).steps.map((s) => s.name)).toEqual([
      "tool tests (pytest)",
    ]);
  });

  it("pytest : pas de DOUBLON quand un ancêtre porte déjà l'étape (pytest collecte récursivement)", () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "pyproject.toml"), "[tool.pytest.ini_options]\n");
    mkdirSync(path.join(root, "service", "tests"), { recursive: true });
    writeFileSync(path.join(root, "service", "tests", "conftest.py"), "");
    writeFileSync(path.join(root, "service", "tests", "test_api.py"), "def test_ok(): pass\n");
    const steps = detectBuildfarmCommands(root).steps;
    expect(steps.map((s) => s.name)).toEqual(["tests (pytest)"]);
    expect(steps[0].cwd).toBe(".");
  });

  it("harnais maison : `run*.sh` dans un dossier tests/ ⇒ étape `bash …`, bornée à 2", () => {
    const root = makeTmpDir();
    mkdirSync(path.join(root, "tests", "front"), { recursive: true });
    writeFileSync(path.join(root, "tests", "front", "runall.sh"), "echo ok\n");
    // Un `run*.sh` HORS dossier tests n'est PAS un harnais retenu.
    mkdirSync(path.join(root, "scripts"), { recursive: true });
    writeFileSync(path.join(root, "scripts", "run-local.sh"), "echo non\n");
    // Un script de test au nom inattendu (`check.sh`) n'est pas retenu non plus.
    writeFileSync(path.join(root, "tests", "front", "check.sh"), "echo non\n");

    const { steps } = detectBuildfarmCommands(root);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ cwd: "." });
    expect(steps[0].name).toBe("harnais tests/front/runall.sh");
    expect(steps[0].cmd).toBe("bash 'tests/front/runall.sh'");
  });

  it("harnais maison : plafonné à HARNESS_MAX_STEPS (bruit borné)", () => {
    const root = makeTmpDir();
    mkdirSync(path.join(root, "tests"), { recursive: true });
    for (const n of ["runall.sh", "run-a.sh", "run-b.sh"]) {
      writeFileSync(path.join(root, "tests", n), "echo ok\n");
    }
    const steps = detectBuildfarmCommands(root).steps.filter((s) => s.name.startsWith("harnais "));
    expect(steps).toHaveLength(HARNESS_MAX_STEPS);
    // Ordre stable (alphabétique) : les 2 premiers.
    expect(steps.map((s) => s.name)).toEqual([
      "harnais tests/run-a.sh",
      "harnais tests/run-b.sh",
    ]);
  });

  it("le plafond MAX_STEPS laisse la place aux étapes élargies (14, pas 8)", () => {
    expect(MAX_STEPS).toBe(14);
    const root = makeTmpDir();
    // 4 sous-projets × (vitest + tsc) + 2 harnais + pytest racine + android = 12 étapes.
    for (let i = 0; i < 4; i++) {
      const sub = path.join(root, `s${i}`);
      mkdirSync(sub, { recursive: true });
      writeFileSync(
        path.join(sub, "package.json"),
        JSON.stringify({ name: `s${i}`, dependencies: { vitest: "^1.0.0" } }),
      );
      writeFileSync(path.join(sub, "tsconfig.json"), "{}\n");
    }
    writeFileSync(path.join(root, "pytest.ini"), "[pytest]\n");
    writeFileSync(path.join(root, "gradlew"), "#!/bin/sh\n");
    mkdirSync(path.join(root, "tests"), { recursive: true });
    writeFileSync(path.join(root, "tests", "runall.sh"), "echo ok\n");
    const steps = detectBuildfarmCommands(root).steps;
    expect(steps.length).toBeLessThanOrEqual(MAX_STEPS);
    expect(steps.map((s) => s.name)).toContain("tests (pytest)");
    expect(steps.map((s) => s.name)).toContain("tests (android)");
  });
});

// ── Détection Android / Gradle ──────────────────

describe("détection Android / Gradle", () => {
  it("un `gradlew` à la racine ⇒ étape android (wrapper rendu exécutable + --console=plain)", () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "gradlew"), "#!/bin/sh\n");
    const steps = detectBuildfarmCommands(root).steps;
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ name: "tests (android)", cwd: "." });
    expect(steps[0].cmd).toBe("chmod +x gradlew && ./gradlew test --console=plain");
    expect(steps[0].cmd).toBe(ANDROID_TEST_CMD);
  });

  it("`settings.gradle(.kts)` + plugin Android (racine ou module) ⇒ étape android", () => {
    // Plugin déclaré par le build.gradle RACINE (version catalog classique).
    const root = makeTmpDir();
    writeFileSync(path.join(root, "settings.gradle.kts"), 'include(":app")\n');
    writeFileSync(
      path.join(root, "build.gradle.kts"),
      'plugins { id("com.android.application") version "8.7.0" apply false }\n',
    );
    expect(detectBuildfarmCommands(root).steps.map((s) => s.name)).toEqual(["tests (android)"]);

    // Plugin déclaré par le MODULE (`app/build.gradle`), build racine muet.
    const root2 = makeTmpDir();
    mkdirSync(path.join(root2, "app"), { recursive: true });
    writeFileSync(path.join(root2, "settings.gradle"), "include ':app'\n");
    writeFileSync(path.join(root2, "build.gradle"), "// racine sans plugin\n");
    writeFileSync(
      path.join(root2, "app", "build.gradle"),
      "apply plugin: 'com.android.application'\n",
    );
    const steps2 = detectBuildfarmCommands(root2).steps;
    expect(steps2.map((s) => s.name)).toEqual(["tests (android)"]);
    expect(steps2[0].cwd).toBe(".");

    // Variante bibliothèque.
    const root3 = makeTmpDir();
    writeFileSync(path.join(root3, "settings.gradle"), "include ':lib'\n");
    writeFileSync(
      path.join(root3, "build.gradle"),
      "plugins { id 'com.android.library' }\n",
    );
    expect(detectBuildfarmCommands(root3).steps.map((s) => s.name)).toEqual(["tests (android)"]);
  });

  it("anti-doublon par ancêtre : UNE étape pour le projet Gradle, pas une par module", () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "gradlew"), "#!/bin/sh\n");
    writeFileSync(path.join(root, "settings.gradle"), "include ':app', ':core', ':feature'\n");
    for (const mod of ["app", "core", "feature"]) {
      const abs = path.join(root, mod);
      mkdirSync(abs, { recursive: true });
      writeFileSync(path.join(abs, "build.gradle"), "apply plugin: 'com.android.application'\n");
      // Un module qui porte aussi son propre wrapper ne crée PAS d'étape en plus.
      writeFileSync(path.join(abs, "gradlew"), "#!/bin/sh\n");
      writeFileSync(path.join(abs, "settings.gradle"), "include ':sub'\n");
    }
    const steps = detectBuildfarmCommands(root).steps;
    const android = steps.filter((s) => /android/.test(s.name));
    expect(android).toHaveLength(1);
    expect(android[0]).toMatchObject({ name: "tests (android)", cwd: "." });
  });

  it("cas NON Android : settings.gradle + build.gradle sans plugin Android ⇒ aucune étape", () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "settings.gradle"), "include ':lib'\n");
    writeFileSync(path.join(root, "build.gradle"), "plugins { id 'java' }\n");
    mkdirSync(path.join(root, "lib"), { recursive: true });
    writeFileSync(path.join(root, "lib", "build.gradle"), "plugins { id 'java-library' }\n");
    const steps = detectBuildfarmCommands(root).steps;
    expect(steps.filter((s) => /android/.test(s.name))).toHaveLength(0);
    // Et aucun `gradlew` ⇒ vraiment rien.
    expect(steps).toHaveLength(0);
  });

  it("position : l'étape android vient APRÈS vitest/tsc/pytest et AVANT les harnais maison", () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "gradlew"), "#!/bin/sh\n");
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "a", dependencies: { vitest: "^1.0.0" } }),
    );
    mkdirSync(path.join(root, "tests"), { recursive: true });
    writeFileSync(path.join(root, "tests", "runall.sh"), "echo ok\n");
    expect(detectBuildfarmCommands(root).steps.map((s) => s.name)).toEqual([
      "racine tests (vitest)",
      "tests (android)",
      "harnais tests/runall.sh",
    ]);
  });
});

// ── Script du snapshot ──────────────────────────────────

describe("script du snapshot (fonction pure)", () => {
  const spec = {
    projectId: "pid-1",
    label: "Pi-Web",
    root: "/projects/Pi-Web linked/Pi-Web",
    runNumber: 3,
    steps: [
      { name: "backend tests (vitest)", cwd: "backend", cmd: "npx vitest run --reporter=dot" },
      { name: "tsc", cwd: ".", cmd: "npx tsc --noEmit -p ." },
    ],
    nodeModulesDirs: ["backend"],
    exclusions: [...DEFAULT_EXCLUSIONS],
    reportDir: "/tmp/buildfarm/last",
    keepDir: "/tmp/pi-bf-3",
    snapshotDir: "/tmp/.bf-snap-3-99",
  };
  const script = buildBuildfarmScript(spec);

  it("shQuote protège les espaces et les apostrophes", () => {
    expect(shQuote("/projects/Pi-Web linked")).toBe("'/projects/Pi-Web linked'");
    expect(shQuote("l'apostrophe")).toBe("'l'\\''apostrophe'");
    // Le chemin avec espace est bien cité dans le tar.
    expect(script).toContain("tar -C '/projects/Pi-Web linked/Pi-Web'");
    // Les liens symboliques sont DÉRÉFÉRENCÉS (projet lié = copie réelle).
    expect(script).toContain("-cf - -h --exclude='node_modules'");
  });

  it("exclusions tar : node_modules, .git, dist, .data, *.tsbuildinfo (citées)", () => {
    for (const ex of ["node_modules", ".git", "dist", ".data", "*.tsbuildinfo"]) {
      expect(script).toContain(`--exclude='${ex}'`);
    }
  });

  it("exclusions tar : .gradle, build et local.properties sont exclus par défaut", () => {
    for (const ex of [".gradle", "build", "local.properties"]) {
      expect(DEFAULT_EXCLUSIONS).toContain(ex);
      expect(script).toContain(`--exclude='${ex}'`);
    }
  });

  it("aucun dossier Gradle détecté ⇒ ni chmod gradlew ni local.properties réécrit", () => {
    expect(script).not.toContain('> "$SNAP/local.properties"');
    expect(script).not.toContain('chmod +x "$SNAP/gradlew"');
  });

  it("étape Gradle : `chmod +x gradlew` + `local.properties` (sdk.dir) DANS LA COPIE seulement", () => {
    const gradle = buildBuildfarmScript({
      ...spec,
      steps: [
        { name: "tests (android)", cwd: ".", cmd: ANDROID_TEST_CMD },
        { name: "app tests (android)", cwd: "app", cmd: ANDROID_TEST_CMD },
      ],
    });
    expect(gradle).toContain('[ -f "$SNAP/gradlew" ] && chmod +x "$SNAP/gradlew"');
    expect(gradle).toContain(
      `printf 'sdk.dir=%s\\n' '${ANDROID_SDK_DIR}' > "$SNAP/local.properties"`,
    );
    expect(gradle).toContain('[ -f "$SNAP/app/gradlew" ] && chmod +x "$SNAP/app/gradlew"');
    expect(gradle).toContain(`> "$SNAP/app/local.properties"`);
    // Jamais dans le dépôt vivant : toutes les écritures passent par $SNAP.
    const chmods = gradle.split("\n").filter((l) => l.includes("&& chmod +x"));
    expect(chmods).toHaveLength(2);
    const writes = gradle.split("\n").filter((l) => l.includes('> "$SNAP') && l.includes("local.properties"));
    expect(writes).toHaveLength(2);
    for (const line of [...chmods, ...writes]) expect(line).toContain('"$SNAP');
    // La préparation Gradle passe AVANT les étapes.
    expect(gradle.indexOf('$SNAP/local.properties')).toBeLessThan(gradle.indexOf("runstep bash -c"));
  });

  it("crée .data dans le snapshot", () => {
    expect(script).toContain('mkdir -p "$SNAP/.data"');
  });

  it("node_modules : dossier local + un lien par entrée, caches JAMAIS liés", () => {
    expect(script).toContain('dst="$SNAP/backend/node_modules"');
    expect(script).toContain('ln -s "$e" "$dst/$b"');
    expect(script).toContain("case \"$b\" in '.vite'|'.vite-temp'|'.cache') continue;; esac");
  });

  it("un garde-fou protège les sous-projets LIÉS (dossier lié = symlink)", () => {
    // Sans ce garde-fou, `mkdir -p $SNAP/<lien>/node_modules` écrirait dans le
    // VRAI projet lié.
    expect(script).toContain("if [ ! -L '/tmp/.bf-snap-3-99/backend' ]; then");
  });

  it("le code de sortie du tar EST contrôlé ⇒ rapport ERREUR explicite, jamais un faux ROUGE", () => {
    expect(script).toContain("TARRC=$?");
    expect(script).toContain('if [ "$TARRC" -ne 0 ]');
    expect(script).toContain("snapshot-failed: copie du projet en échec");
    expect(script).toContain('  echo "error=$BFERR"');
    expect(script).toContain('  exit 1');
  });

  it("un dossier d'étape absent de la copie ⇒ ERREUR (snapshot-incomplete), étapes NON lancées", () => {
    expect(script).toContain('[ -d "$SNAP/backend" ] || MISSING="$MISSING backend"');
    expect(script).toContain('BFERR="snapshot-incomplete: dossier absent de la copie :$MISSING"');
    // le contrôle passe AVANT les étapes : aucune étape n'est lancée sur un arbre incomplet
    expect(script.indexOf("snapshot-incomplete")).toBeLessThan(script.indexOf("bash -c '"));
  });

  it("chaque étape tourne dans son sous-dossier du snapshot, journal séparé", () => {
    expect(script).toContain('( cd "$SNAP/backend" && runstep bash -c ');
    expect(script).toContain('( cd "$SNAP" && runstep bash -c ');
    expect(script).toContain('> "$REPORT/step-0.log" 2>&1');
    expect(script).toContain('> "$REPORT/step-1.log" 2>&1');
    expect(script).toContain("c1=$?");
  });

  it("CHAQUE étape a sa propre limite (timeout coreutils) dans le script", () => {
    // `timeout` (coreutils) est présent dans l'image ET le bac à sable monte /
    // en lecture seule : la limite par étape est appliquée par le script.
    expect(script).toContain("timeout --kill-after=5 -s TERM \"$STEPLIM\" \"$@\"");
    expect(script).toContain("STEPLIM=300");
    // Absent du bac à sable ⇒ on le DIT dans le rapport (champ dédié).
    expect(script).toContain('echo "step_timeout_active=$STEPLOCK"');
    // Sortie 124 (timeout TERM) ou 137 (kill-after, étape au moins aussi longue
    // que la limite) ⇒ l'étape est marquée « délai dépassé ».
    expect(script).toContain('if [ "$c0" -eq 124 ]; then to0=1');
    expect(script).toContain('st0=done; [ "$c0" -eq 0 ] || st0=failed; [ "$to0" -eq 1 ] && st0=timeout');
  });

  it("le PLAN (étapes prévues + délais) est écrit AVANT le snapshot", () => {
    // Sans ce plan, un job tué par le délai max ne laisserait AUCUNE trace des
    // étapes prévues ni de l'endroit où il s'est arrêté.
    const planAt = script.indexOf('> "$REPORT/plan.txt"');
    expect(planAt).toBeGreaterThan(0);
    expect(planAt).toBeLessThan(script.indexOf("tar -C "));
    expect(script).toContain('echo "step.0.name=backend tests (vitest)"');
    expect(script).toContain('echo "step.0.cmd=npx vitest run --reporter=dot"');
    expect(script).toContain('echo "timeout_s=1200"');
    expect(script).toContain('echo "step_timeout_s=300"');
  });

  it("la progression (début/fin/état) est écrite étape par étape", () => {
    expect(script).toContain('echo "step.0.start=$ts0" >> "$REPORT/progress.txt"');
    expect(script).toContain('echo "step.0.state=$st0"');
  });

  it("spec : délais explicites (timeoutSec / stepTimeoutSec) repris dans le script", () => {
    const custom = buildBuildfarmScript({ ...spec, timeoutSec: 1800, stepTimeoutSec: 120 });
    expect(custom).toContain("STEPLIM=120");
    expect(custom).toContain('echo "timeout_s=1800"');
    expect(custom).toContain('echo "step_timeout_s=120"');
  });

  it("écrit report.txt (verdict) et gère le snapshot : supprimé si vert, conservé si rouge", () => {
    expect(script).toContain('echo "verdict=VERT"');
    expect(script).toContain('echo "verdict=ROUGE"');
    expect(script).toContain('rm -rf "$SNAP" 2>/dev/null; echo "snapshot="');
    // ROUGE : snapshot DÉPLACÉ (même système de fichiers) vers le dossier conservé.
    expect(script).toContain('mv "$SNAP" "$KEEP"');
    expect(script).toContain('echo "snapshot=$KEEP"');
    expect(script).toContain('exit "$FAILED"');
  });
});

// ── Rapport : parsing + formatage ───────────────────────

describe("rapport d'autotest", () => {
  it("parseVitestSummary lit les résumés vert et rouge", () => {
    expect(parseVitestSummary(VITEST_GREEN_LOG)).toEqual({ files: "130", tests: "1952" });
    expect(parseVitestSummary(VITEST_RED_LOG)).toEqual({ files: "1 échec(s) / 130", tests: "2 échec(s) / 1952" });
    expect(parseVitestSummary("rien")).toEqual({ files: null, tests: null });
  });

  it("parseTscErrors extrait les lignes d'erreur TS", () => {
    const log = "src/a.ts(3,5): error TS2322: Type 'x' is not assignable.\n1 more line";
    expect(parseTscErrors(log)).toEqual(["src/a.ts(3,5): error TS2322: Type 'x' is not assignable."]);
  });

  it("extractFailureExcerpt prend les lignes d'échec, bornées", () => {
    const lines = extractFailureExcerpt(VITEST_RED_LOG, 3);
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines.join("\n")).toContain("AssertionError");
  });

  it("parseBuildfarmReport relit report.txt et les journaux", () => {
    const text = [
      "version=1",
      "project_id=pid-1",
      "label=Pi-Web",
      "run_number=2",
      "duration_s=95",
      "steps=2",
      "step.0.name=backend tests (vitest)",
      "step.0.cwd=backend",
      "step.0.cmd=npx vitest run",
      "step.0.exit=1",
      "step.1.name=tsc",
      "step.1.cwd=.",
      "step.1.cmd=npx tsc --noEmit -p .",
      "step.1.exit=0",
      "verdict=ROUGE",
      "snapshot=/tmp/pi-bf-2",
    ].join("\n");
    const parsed = parseBuildfarmReport(text, (i) => (i === 0 ? VITEST_RED_LOG : ""));
    expect(parsed.verdict).toBe("ROUGE");
    expect(parsed.steps).toHaveLength(2);
    expect(parsed.steps[0].exit).toBe(1);
    expect(parsed.steps[0].log).toContain("AssertionError");
    expect(parsed.snapshot).toBe("/tmp/pi-bf-2");
  });

  it("rapport illisible ⇒ verdict ERREUR (jamais VERT)", () => {
    expect(parseBuildfarmReport("").verdict).toBe("ERREUR");
    expect(parseBuildfarmReport("verdict=n-importe-quoi").verdict).toBe("ERREUR");
  });

  it("formatBuildfarmReport : VERDICT en PREMIÈRE ligne, en français", () => {
    const text = formatBuildfarmReport(
      report({
        steps: [
          { name: "backend tests (vitest)", cwd: "backend", cmd: "npx vitest run", exit: 0, log: VITEST_GREEN_LOG },
        ],
      }),
    );
    const lines = text.split("\n");
    expect(lines[0]).toBe("VERDICT: VERT");
    expect(lines[1]).toContain("Autotest buildfarm — Pi-Web");
    expect(text).toContain("✅ backend tests (vitest) — 1952 test(s), 130 fichier(s)");
  });

  it("formatBuildfarmReport : un rouge montre l'extrait d'échec et le snapshot conservé", () => {
    const text = formatBuildfarmReport(
      report({
        verdict: "ROUGE",
        snapshot: "/var/tmp/pi-web-iso/pid-1/pi-bf-3",
        steps: [
          { name: "backend tests (vitest)", cwd: "backend", cmd: "npx vitest run", exit: 1, log: VITEST_RED_LOG },
        ],
      }),
    );
    expect(text.split("\n")[0]).toBe("VERDICT: ROUGE");
    expect(text).toContain("❌ backend tests (vitest) — 2 échec(s) / 1952 test(s)");
    expect(text).toContain("AssertionError");
    expect(text).toContain("Snapshot conservé : /var/tmp/pi-web-iso/pid-1/pi-bf-3");
    expect(text).toContain("Rejouer la 1re étape : cd /var/tmp/pi-web-iso/pid-1/pi-bf-3/backend");
  });

  it("formatBuildfarmReport : sans snapshot, la commande de relance renvoie vers l'outil", () => {
    const text = formatBuildfarmReport(report());
    expect(text).toContain("lancer_autotest");
  });

  it("parseBuildfarmReport : état planned ⇒ étape NON exécutée ; timeout ⇒ délai dépassé", () => {
    const text = [
      "version=1",
      "steps=2",
      "step.0.name=backend tsc",
      "step.0.cwd=backend",
      "step.0.cmd=npx tsc --noEmit -p .",
      "step.0.state=timeout",
      "step.0.exit=124",
      "step.0.duration_s=300",
      "step.1.name=frontend tests",
      "step.1.cwd=frontend",
      "step.1.cmd=npx vitest run",
      "step.1.state=planned",
      "timeout_s=1200",
      "step_timeout_s=300",
      "step_timeout_active=1",
      "verdict=ROUGE",
    ].join("\n");
    const parsed = parseBuildfarmReport(text);
    expect(parsed.steps[0].timedOut).toBe(true);
    expect(parsed.steps[0].durationS).toBe(300);
    expect(parsed.steps[1].started).toBe(false);
    expect(parsed.steps[1].exit).toBe(-1);
    expect(parsed.timeoutS).toBe(1200);
    expect(parsed.stepTimeoutS).toBe(300);
    expect(parsed.stepTimeoutActive).toBe(true);
  });

  it("buildInterruptedBuildfarmReport : délai max ⇒ étapes prévues + où ça s'est arrêté", () => {
    const planText = [
      "version=1",
      "project_id=pid-1",
      "label=Pi-Web",
      "run_number=4",
      "started_epoch=1000",
      "timeout_s=1200",
      "step_timeout_s=300",
      "step_timeout_active=1",
      "steps=3",
      "step.0.name=backend tests (vitest)",
      "step.0.cwd=backend",
      "step.0.cmd=npx vitest run",
      "step.1.name=backend tsc",
      "step.1.cwd=backend",
      "step.1.cmd=npx tsc --noEmit -p .",
      "step.2.name=frontend tests",
      "step.2.cwd=frontend",
      "step.2.cmd=npx vitest run",
    ].join("\n");
    const progressText = [
      "step.0.start=1000",
      "step.0.exit=0",
      "step.0.state=done",
      "step.1.start=1020",
    ].join("\n");
    const rep = buildInterruptedBuildfarmReport({
      planText,
      progressText,
      error: "délai max dépassé (1200 s)",
      nowS: 2200,
    });
    expect(rep.verdict).toBe("ERREUR");
    expect(rep.durationS).toBe(1200);
    expect(rep.steps).toHaveLength(3);
    expect(rep.steps[0].exit).toBe(0);
    expect(rep.steps[1].interrupted).toBe(true);
    expect(rep.steps[2].started).toBe(false);

    const text = formatBuildfarmReport(rep);
    const lines = text.split("\n");
    expect(lines[0]).toBe("VERDICT: ERREUR");
    expect(text).toContain("Cause : délai max dépassé (1200 s)");
    // Les étapes PRÉVUES sont listées (le rapport n'est plus muet)
    expect(text).toContain("✅ backend tests (vitest)");
    expect(text).toContain("⏹ backend tsc — interrompue (arrêt du job)");
    expect(text).toContain("⬜ frontend tests — non exécutée");
    // … et l'endroit précis où le job s'est arrêté
    expect(text).toContain(
      "Arrêt : dernière étape commencée : « backend tsc » ; dernière étape terminée : « backend tests (vitest) » (1/3 étape(s) terminée(s))",
    );
  });

  it("formatBuildfarmReport : étape en délai dépassé ⇒ ❌ + durée + « suite poursuivie »", () => {
    const text = formatBuildfarmReport(
      report({
        verdict: "ROUGE",
        stepTimeoutS: 300,
        steps: [
          {
            name: "backend tests (vitest)",
            cwd: "backend",
            cmd: "npx vitest run",
            exit: 124,
            log: "",
            timedOut: true,
            durationS: 300,
          },
          { name: "backend tsc", cwd: "backend", cmd: "npx tsc --noEmit -p .", exit: 0, log: "" },
        ],
      }),
    );
    expect(text.split("\n")[0]).toBe("VERDICT: ROUGE");
    expect(text).toContain("❌ backend tests (vitest) — délai dépassé (300 s), suite poursuivie");
    expect(text).toContain("✅ backend tsc");
  });
});

// ── Livraison ───────────────────────────────────────────

describe("livraison du rapport dans la session", () => {
  function fakeSession() {
    const sent: { message: any; options: any }[] = [];
    return {
      sent,
      session: {
        sendCustomMessage: async (message: any, options: any) => {
          sent.push({ message, options });
        },
      },
    };
  }

  it("message conversationnel `buildfarm_result` (display:true), VERT ⇒ pas de tour LLM", async () => {
    const { sent, session } = fakeSession();
    await deliverBuildfarmResultToSession(session, report(), false);
    expect(sent).toHaveLength(1);
    expect(sent[0].message.customType).toBe("buildfarm_result");
    expect(sent[0].message.display).toBe(true);
    expect(sent[0].message.content.split("\n")[0]).toBe("VERDICT: VERT");
    expect(sent[0].message.details.buildfarm.verdict).toBe("VERT");
    expect(sent[0].options).toEqual({ triggerTurn: false });
  });

  it("ROUGE ⇒ tour déclenché (l'orchestrateur enchaîne) ; en streaming ⇒ followUp", async () => {
    const { sent, session } = fakeSession();
    await deliverBuildfarmResultToSession(session, report({ verdict: "ROUGE" }), false);
    expect(sent[0].options).toEqual({ triggerTurn: true });
    const { sent: sent2, session: session2 } = fakeSession();
    await deliverBuildfarmResultToSession(session2, report({ verdict: "ROUGE" }), true);
    expect(sent2[0].options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
  });

  it("ERREUR technique ⇒ affiché sans tour LLM", async () => {
    const { sent, session } = fakeSession();
    await deliverBuildfarmResultToSession(session, report({ verdict: "ERREUR", error: "délai max dépassé" }), false);
    expect(sent[0].options).toEqual({ triggerTurn: false });
    expect(sent[0].message.content).toContain("Cause : délai max dépassé");
  });
});

// ── File d'attente : 1 job par projet ───────────────────

/** Runner contrôlé : ne se termine que quand on appelle `finish`. */
function controlledRunner() {
  const started: { plan: BuildfarmJobPlan; runNumber: number; finish: (r: BuildfarmReport) => void }[] = [];
  setBuildfarmRunnerForTests(
    (plan, runNumber) =>
      new Promise<BuildfarmReport>((resolve) => {
        started.push({
          plan,
          runNumber,
          finish: (r) => resolve(r),
        });
      }),
  );
  return { started };
}

describe("file d'attente (1 job par projet)", () => {

  it("un 2e déclenchement pendant un job ⇒ « à refaire » (pending), aucun 2e job parallèle", async () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    const first = enqueueBuildfarmRun({ projectId: "pid-q", cwd: root });
    expect(first.started).toBe(true);
    expect(started).toHaveLength(1);
    const second = enqueueBuildfarmRun({ projectId: "pid-q", cwd: root });
    expect(second).toMatchObject({ started: false, pending: true, reason: "running" });
    expect(started).toHaveLength(1); // jamais deux suites en parallèle
    expect(getBuildfarmJobStatus("pid-q")).toMatchObject({ running: true, pendingRerun: true });
  });

  it("le « à refaire » est relancé UNE seule fois après la fin du job courant", async () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    enqueueBuildfarmRun({ projectId: "pid-r", cwd: root });
    enqueueBuildfarmRun({ projectId: "pid-r", cwd: root });
    enqueueBuildfarmRun({ projectId: "pid-r", cwd: root }); // 2e demande : toujours 1 seule relance
    started[0].finish(report({ projectId: "pid-r" }));
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toHaveLength(2); // le job relancé
    expect(getBuildfarmJobStatus("pid-r").pendingRerun).toBe(false);
    started[1].finish(report({ projectId: "pid-r" }));
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toHaveLength(2); // rien de plus
  });

  it("deux projets différents ne s'attendent pas (une file PAR projet)", async () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    expect(enqueueBuildfarmRun({ projectId: "pid-a", cwd: root }).started).toBe(true);
    expect(enqueueBuildfarmRun({ projectId: "pid-b", cwd: root }).started).toBe(true);
    expect(started).toHaveLength(2);
  });

  it("projet désactivé ⇒ aucun job ; projet sans commande ⇒ aucun job (journalisé)", async () => {
    const root = makeFakeProject();
    saveBuildfarmConfig({ enabled: true, projets: { "pid-off": { enabled: false } } });
    const { started } = controlledRunner();
    expect(enqueueBuildfarmRun({ projectId: "pid-off", cwd: root })).toMatchObject({
      started: false,
      reason: "disabled",
    });
    const empty = makeTmpDir();
    writeFileSync(path.join(empty, "README.md"), "x");
    expect(enqueueBuildfarmRun({ projectId: "pid-empty", cwd: empty })).toMatchObject({
      started: false,
      reason: "no-commands",
    });
    expect(started).toHaveLength(0);
  });

  it("stop : tue le job en cours et annule le « à refaire »", async () => {
    const root = makeFakeProject();
    controlledRunner();
    enqueueBuildfarmRun({ projectId: "pid-stop", cwd: root });
    enqueueBuildfarmRun({ projectId: "pid-stop", cwd: root });
    expect(stopBuildfarmRun("pid-stop")).toBe(true);
    expect(getBuildfarmJobStatus("pid-stop")).toMatchObject({ running: false, pendingRerun: false });
    expect(stopBuildfarmRun("pid-stop")).toBe(false); // plus rien à arrêter
  });

  it("le rapport est livré au callback branché (une seule fois)", async () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    const delivered: BuildfarmReport[] = [];
    setBuildfarmDelivery((_pid, rep) => {
      delivered.push(rep);
    });
    enqueueBuildfarmRun({ projectId: "pid-d", cwd: root });
    started[0].finish(report({ projectId: "pid-d", verdict: "ROUGE" }));
    await new Promise((r) => setTimeout(r, 0));
    expect(delivered).toHaveLength(1);
    expect(delivered[0].verdict).toBe("ROUGE");
  });
});

// ── Déclencheur « fin de tour » ─────────────────────────

describe("déclencheur automatique (fin de tour)", () => {
  it("reconnaît la FIN D'UN RUN, jamais un delta de streaming", () => {
    expect(isBuildfarmTurnEndEvent({ type: "agent_settled" })).toBe(true);
    expect(isBuildfarmTurnEndEvent({ type: "subagent", event: { type: "subagent_end" } })).toBe(true);
    // jamais : streaming, fin de tour partielle, run avorté, sous-agent en cours
    expect(isBuildfarmTurnEndEvent({ type: "agent_end" })).toBe(false);
    expect(isBuildfarmTurnEndEvent({ type: "turn_end" })).toBe(false);
    expect(isBuildfarmTurnEndEvent({ type: "message_update" })).toBe(false);
    expect(isBuildfarmTurnEndEvent({ type: "agent_settled", aborted: true })).toBe(false);
    expect(isBuildfarmTurnEndEvent({ type: "subagent", event: { type: "subagent_start" } })).toBe(false);
    expect(isBuildfarmTurnEndEvent(null)).toBe(false);
  });

  it("agent_settled ⇒ un job est mis en file", async () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    notifyBuildfarmTurnEnded({ type: "agent_settled" }, "pid-t", root);
    expect(started).toHaveLength(1);
    expect(started[0].plan.steps.length).toBeGreaterThan(0);
  });

  it("un delta de streaming ne déclenche rien", () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    notifyBuildfarmTurnEnded({ type: "message_update", assistantMessageEvent: { type: "text_delta" } }, "pid-t2", root);
    expect(started).toHaveLength(0);
  });

  it("garde-fou anti-boucle : projet inchangé ⇒ aucun second job", async () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    notifyBuildfarmTurnEnded({ type: "agent_settled" }, "pid-loop", root);
    expect(started).toHaveLength(1);
    started[0].finish(report({ projectId: "pid-loop", verdict: "ROUGE" }));
    await new Promise((r) => setTimeout(r, 0));
    // fin du tour de correction SANS modification de fichier ⇒ même empreinte
    notifyBuildfarmTurnEnded({ type: "agent_settled" }, "pid-loop", root);
    expect(started).toHaveLength(1);
    // une modification réelle ⇒ nouvelle empreinte ⇒ nouveau job
    writeFileSync(path.join(root, "backend", "nouveau.ts"), "export const x = 1;");
    notifyBuildfarmTurnEnded({ type: "agent_settled" }, "pid-loop", root);
    expect(started).toHaveLength(2);
  });

  it("projet désactivé (réglage) ⇒ aucun job", () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    saveBuildfarmConfig({ enabled: true, projets: { "pid-d2": { enabled: false } } });
    notifyBuildfarmTurnEnded({ type: "agent_settled" }, "pid-d2", root);
    expect(started).toHaveLength(0);
  });

  it("l'empreinte ignore node_modules / .git / dist / .data et ne lève jamais", () => {
    const root = makeFakeProject();
    const before = computeProjectFingerprint(root);
    expect(before).toBeTruthy();
    mkdirSync(path.join(root, "dist"), { recursive: true });
    writeFileSync(path.join(root, "dist", "bundle.js"), "x".repeat(100));
    mkdirSync(path.join(root, ".data"), { recursive: true });
    writeFileSync(path.join(root, ".data", "state.json"), "{}");
    expect(computeProjectFingerprint(root)).toBe(before);
    expect(computeProjectFingerprint("/chemin/qui/n/existe/pas")).toBeNull();
  });

  it("sans cwd résolu, le déclencheur ne fait rien (jamais de job orphelin)", () => {
    const { started } = controlledRunner();
    notifyBuildfarmTurnEnded({ type: "agent_settled" }, "pid-nowhere", null);
    expect(started).toHaveLength(0);
  });

  it("setBuildfarmLastFingerprintForTests verrouille la comparaison", () => {
    const root = makeFakeProject();
    const { started } = controlledRunner();
    const fp = computeProjectFingerprint(root) as string;
    setBuildfarmLastFingerprintForTests("pid-fp", fp);
    notifyBuildfarmTurnEnded({ type: "agent_settled" }, "pid-fp", root);
    expect(started).toHaveLength(0);
  });
});

// ── Exécution RÉELLE (sans bwrap : isolation désactivée) ──

describe("exécution réelle du runner (sans bwrap)", () => {
  function planFor(root: string, cmd: string, name = "étape"): BuildfarmJobPlan {
    return {
      projectId: "pid-real",
      label: "Projet jouet",
      root,
      steps: [{ name, cwd: ".", cmd }],
      nodeModulesDirs: ["."],
      exclusions: [...DEFAULT_EXCLUSIONS],
    };
  }

  it("VERT : le rapport est relu, le snapshot est supprimé", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "contenu");
    mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "module.exports = 1;");
    mkdirSync(path.join(root, "node_modules", ".vite"), { recursive: true });
    const controller = new AbortController();
    const rep = await runBuildfarmInSandbox(planFor(root, "test -f a.txt && echo tout-va-bien"), 1, controller.signal);
    expect(rep.verdict).toBe("VERT");
    expect(rep.snapshot).toBeNull();
    expect(rep.steps[0].exit).toBe(0);
    expect(rep.steps[0].log).toContain("tout-va-bien");
    // le rapport est écrit dans le /tmp du projet (persistant)
    expect(existsSync(`/var/tmp/pi-web-iso/${"pid-real"}/buildfarm/last/report.txt`)).toBe(true);
    // snapshot supprimé après un vert
    expect(existsSync(`/var/tmp/pi-web-iso/pid-real/pi-bf-1`)).toBe(false);
  });

  it("ROUGE : extrait d'échec, snapshot conservé avec node_modules lié (sans les caches) et .data", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "contenu");
    mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "module.exports = 1;");
    mkdirSync(path.join(root, "node_modules", ".vite"), { recursive: true });
    const controller = new AbortController();
    const rep = await runBuildfarmInSandbox(
      planFor(root, "echo 'FAIL  src/x.test.ts'; echo 'AssertionError: boom'; exit 1"),
      2,
      controller.signal,
    );
    expect(rep.verdict).toBe("ROUGE");
    expect(rep.steps[0].exit).toBe(1);
    expect(extractFailureExcerpt(rep.steps[0].log).join("\n")).toContain("AssertionError");
    const keep = `/var/tmp/pi-web-iso/pid-real/pi-bf-2`;
    expect(rep.snapshot).toBe(keep);
    expect(existsSync(path.join(keep, ".data"))).toBe(true);
    expect(existsSync(path.join(keep, "a.txt"))).toBe(true);
    // node_modules : dossier local + lien par entrée, jamais .vite
    expect(existsSync(path.join(keep, "node_modules", "pkg"))).toBe(true);
    expect(existsSync(path.join(keep, "node_modules", ".vite"))).toBe(false);
  });

  it("un job arrêté (AbortSignal) ⇒ verdict ERREUR, jamais VERT", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "x");
    const controller = new AbortController();
    controller.abort();
    const rep = await runBuildfarmInSandbox(planFor(root, "echo hi"), 3, controller.signal);
    expect(rep.verdict).toBe("ERREUR");
  });

  it("copie en échec (tar) ⇒ verdict ERREUR avec la cause, PAS un ROUGE", async () => {
    // Un lien symbolique cassé fait échouer `tar -h` (code de sortie ≠ 0) alors
    // que la copie existe partiellement : c'est exactement le cas qui rendait un
    // FAUX ROUGE avant le contrôle de TARRC.
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "x");
    symlinkSync("/nowhere/absent", path.join(root, "lien-casse"), "file");
    const controller = new AbortController();
    const rep = await runBuildfarmInSandbox(planFor(root, "echo ne-doit-pas-tourner"), 5, controller.signal);
    expect(rep.verdict).toBe("ERREUR");
    expect(rep.error).toContain("snapshot-failed");
    // aucune étape lancée sur une copie ratée — mais elles sont LISTÉES
    expect(rep.steps).toHaveLength(1);
    expect(rep.steps[0].started).toBe(false);
    expect(rep.steps[0].exit).toBe(-1);
  });

  it("dossier d'étape absent de la copie ⇒ verdict ERREUR (snapshot-incomplete), pas des tests rouges", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "x");
    const controller = new AbortController();
    const plan = planFor(root, "echo ne-doit-pas-tourner");
    plan.steps = [{ name: "frontend tests", cwd: "absent", cmd: "echo ne-doit-pas-tourner" }];
    const rep = await runBuildfarmInSandbox(plan, 6, controller.signal);
    expect(rep.verdict).toBe("ERREUR");
    expect(rep.error).toContain("snapshot-incomplete");
    expect(rep.error).toContain("absent");
    // étape listée mais marquée « non exécutée » (jamais un ROUGE)
    expect(rep.steps).toHaveLength(1);
    expect(rep.steps[0].started).toBe(false);
  });

  it("le snapshot transitoire vit dans le /tmp du PROJET (disque), jamais dans /var/tmp (RAM)", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "x");
    const controller = new AbortController();
    const rep = await runBuildfarmInSandbox(planFor(root, "pwd"), 4, controller.signal);
    expect(rep.verdict).toBe("VERT");
    expect(rep.steps[0].log).toContain("/var/tmp/pi-web-iso/pid-real/.bf-snap-4-");
    expect(rep.steps[0].log).not.toContain("/var/tmp/pi-bf-");
  });

  it("ménage : un snapshot transitoire laissé par un job TUÉ est supprimé au job suivant", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "x");
    const stale = "/var/tmp/pi-web-iso/pid-real/.bf-snap-99-1";
    mkdirSync(stale, { recursive: true });
    writeFileSync(path.join(stale, "reste.txt"), "x");
    const controller = new AbortController();
    const rep = await runBuildfarmInSandbox(planFor(root, "echo ok"), 7, controller.signal);
    expect(rep.verdict).toBe("VERT");
    expect(existsSync(stale)).toBe(false);
  });

  /** Exécute un test avec des délais d'environnement donnés, puis restaure. */
  async function withTimeoutsEnv<T>(
    env: { jobMs?: string; stepMs?: string },
    fn: () => Promise<T>,
  ): Promise<T> {
    const savedJob = process.env[BUILDFARM_TIMEOUT_ENV];
    const savedStep = process.env[BUILDFARM_STEP_TIMEOUT_ENV];
    try {
      if (env.jobMs === undefined) delete process.env[BUILDFARM_TIMEOUT_ENV];
      else process.env[BUILDFARM_TIMEOUT_ENV] = env.jobMs;
      if (env.stepMs === undefined) delete process.env[BUILDFARM_STEP_TIMEOUT_ENV];
      else process.env[BUILDFARM_STEP_TIMEOUT_ENV] = env.stepMs;
      return await fn();
    } finally {
      if (savedJob === undefined) delete process.env[BUILDFARM_TIMEOUT_ENV];
      else process.env[BUILDFARM_TIMEOUT_ENV] = savedJob;
      if (savedStep === undefined) delete process.env[BUILDFARM_STEP_TIMEOUT_ENV];
      else process.env[BUILDFARM_STEP_TIMEOUT_ENV] = savedStep;
    }
  }

  it("délai PAR ÉTAPE : étape trop longue ❌ délai dépassé, LES SUIVANTES TOURNENT, VERDICT ROUGE", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "x");
    const rep = await withTimeoutsEnv({ stepMs: "1000" }, async () => {
      const plan = planFor(root, "sleep 30", "étape lente");
      plan.steps.push({ name: "étape rapide", cwd: ".", cmd: "echo rapide-ok" });
      return runBuildfarmInSandbox(plan, 8, new AbortController().signal);
    });
    expect(rep.verdict).toBe("ROUGE");
    expect(rep.stepTimeoutS).toBe(1);
    expect(rep.steps[0].timedOut).toBe(true);
    // L'étape suivante a bien tourné (le job continue après un délai par étape)
    expect(rep.steps[1].exit).toBe(0);
    expect(rep.steps[1].log).toContain("rapide-ok");
    const text = formatBuildfarmReport(rep);
    expect(text.split("\n")[0]).toBe("VERDICT: ROUGE");
    expect(text).toContain("❌ étape lente — délai dépassé (1 s), suite poursuivie");
    expect(text).toContain("✅ étape rapide");
  });

  it("délai MAX du job : le rapport dit les étapes PRÉVUES et OÙ ça s'est arrêté", async () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "a.txt"), "x");
    const rep = await withTimeoutsEnv({ jobMs: "3000" }, async () => {
      const plan = planFor(root, "echo premiere-ok", "étape 1");
      plan.steps.push({ name: "étape 2 (bloquante)", cwd: ".", cmd: "sleep 60" });
      plan.steps.push({ name: "étape 3", cwd: ".", cmd: "echo jamais" });
      return runBuildfarmInSandbox(plan, 9, new AbortController().signal);
    });
    expect(rep.verdict).toBe("ERREUR");
    expect(rep.error).toContain("délai max dépassé (3 s)");
    // Les 3 étapes prévues sont dans le rapport (avant : steps=[] ⇒ muet)
    expect(rep.steps.map((s) => s.name)).toEqual(["étape 1", "étape 2 (bloquante)", "étape 3"]);
    expect(rep.steps[0].exit).toBe(0);
    expect(rep.steps[1].interrupted).toBe(true);
    expect(rep.steps[2].started).toBe(false);
    const text = formatBuildfarmReport(rep);
    expect(text.split("\n")[0]).toBe("VERDICT: ERREUR");
    expect(text).toContain("Cause : délai max dépassé (3 s)");
    expect(text).toContain("✅ étape 1");
    expect(text).toContain("⏹ étape 2 (bloquante) — interrompue (arrêt du job)");
    expect(text).toContain("⬜ étape 3 — non exécutée");
    expect(text).toContain("dernière étape commencée : « étape 2 (bloquante) »");
    expect(text).toContain("dernière étape terminée : « étape 1 »");
  });

  it("étape Gradle réelle : `gradlew` sans bit exécutable ⇒ chmod +x, `local.properties` = SDK de l'image ; le dépôt vivant reste INTACT", async () => {
    const root = makeTmpDir();
    writeFileSync(
      path.join(root, "gradlew"),
      '#!/bin/sh\necho "gradlew-appele:$*"\ncat local.properties\n',
      { mode: 0o644 },
    );
    writeFileSync(path.join(root, "local.properties"), "sdk.dir=/chemin-de-la-machine-hote\n");
    // Étape réelle via la commande de détection (wrapper rendu exécutable).
    const rep = await runBuildfarmInSandbox(
      planFor(root, ANDROID_TEST_CMD, "tests (android)"),
      11,
      new AbortController().signal,
    );
    expect(rep.verdict).toBe("VERT");
    expect(rep.steps[0].log).toContain("gradlew-appele:test --console=plain");
    expect(rep.steps[0].log).toContain("sdk.dir=/opt/android-sdk");
    expect(rep.steps[0].log).not.toContain("chemin-de-la-machine-hote");
    // ⚠️ Le dépôt VIVANT n'est pas touché : gradlew toujours non exécutable,
    // local.properties toujours celui de la machine.
    expect(statSync(path.join(root, "gradlew")).mode & 0o111).toBe(0);
    expect(readFileSync(path.join(root, "local.properties"), "utf-8")).toContain(
      "chemin-de-la-machine-hote",
    );
  });
});
