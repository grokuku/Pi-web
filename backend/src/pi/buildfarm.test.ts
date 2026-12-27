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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  BUILDFARM_CONFIG_ENV,
  DEFAULT_EXCLUSIONS,
  buildBuildfarmScript,
  buildfarmConfigFile,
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
});

// ── Détection ───────────────────────────────────────────

describe("détection des commandes du projet", () => {
  it("package.json vitest + tsconfig ⇒ tests vitest puis tsc, dans le sous-dossier", () => {
    const root = makeFakeProject();
    const { steps } = detectBuildfarmCommands(root);
    expect(steps.map((s) => s.name)).toEqual(["backend tests (vitest)", "backend tsc"]);
    expect(steps[0]).toMatchObject({ cwd: "backend" });
    expect(steps[0].cmd).toContain("npx vitest run");
    expect(steps[1].cmd).toContain("npx tsc --noEmit");
  });

  it("projet sans rien de tout cela ⇒ aucune commande (donc aucun job)", () => {
    const root = makeTmpDir();
    writeFileSync(path.join(root, "README.md"), "vide");
    expect(detectBuildfarmCommands(root).steps).toEqual([]);
  });

  it("npm test classique (sans vitest) ⇒ npm test", () => {
    const root = makeTmpDir();
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "x", scripts: { test: "node run-tests.js" } }),
    );
    const { steps } = detectBuildfarmCommands(root);
    expect(steps).toHaveLength(1);
    expect(steps[0].cmd).toBe("npm test --silent");
  });

  it("pytest et cargo sont détectés à la racine", () => {
    const py = makeTmpDir();
    writeFileSync(path.join(py, "pyproject.toml"), "");
    expect(detectBuildfarmCommands(py).steps.map((s) => s.name)).toContain("tests (pytest)");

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
    snapshotDir: "/var/tmp/pi-bf-3",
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
    expect(script).toContain("if [ ! -L '/var/tmp/pi-bf-3/backend' ]; then");
  });

  it("chaque étape tourne dans son sous-dossier du snapshot, journal séparé", () => {
    expect(script).toContain('( cd "$SNAP/backend" && bash -c ');
    expect(script).toContain('( cd "$SNAP" && bash -c ');
    expect(script).toContain('> "$REPORT/step-0.log" 2>&1');
    expect(script).toContain('> "$REPORT/step-1.log" 2>&1');
    expect(script).toContain("c1=$?");
  });

  it("écrit report.txt (verdict) et gère le snapshot : supprimé si vert, conservé si rouge", () => {
    expect(script).toContain('echo "verdict=VERT"');
    expect(script).toContain('echo "verdict=ROUGE"');
    expect(script).toContain('rm -rf "$SNAP" 2>/dev/null; echo "snapshot="');
    expect(script).toContain('cp -a "$SNAP" "$KEEP"');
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
});
