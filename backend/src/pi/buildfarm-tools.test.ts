/**
 * buildfarm-tools.test.ts — OUTILS DE L'ORCHESTRATEUR pour l'autotest.
 *
 * Décision utilisateur : PAS de bouton « autotest » dans l'UI — l'utilisateur
 * demande à l'orchestrateur, qui doit donc avoir des outils :
 *   - `lancer_autotest`  : met un job en file (1 job/projet, « à refaire » géré
 *     par buildfarm.ts) ;
 *   - `arreter_autotest` : arrête le job en cours.
 *
 * Verrous :
 *  - les 2 noms sont dans la LISTE BLANCHE du mode harness (rôles : principal +
 *    harness seulement — aucun rôle de sous-agent) ;
 *  - les 2 tools sont déclarés dans les `customTools` de session.ts ;
 *  - la description est en FRANÇAIS, les guidelines en ANGLAIS (convention) ;
 *  - un `projectId` d'un AUTRE projet est REFUSÉ (jamais de job croisé) ;
 *  - chaque issue (lancé / déjà en cours / désactivé / aucune commande) rend un
 *    texte actionnable au modèle.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { CONFIG_FILE } = vi.hoisted(() => {
  const file = `/tmp/piweb-bf-tools-${process.pid}-${Date.now()}.json`;
  process.env.PIWEB_BUILDFARM_CONFIG = file;
  process.env.PIWEB_ISOLATION_CONFIG = `/tmp/piweb-bf-tools-iso-${process.pid}.json`;
  return { CONFIG_FILE: file };
});

const { getProjectMock } = vi.hoisted(() => ({ getProjectMock: vi.fn() }));
vi.mock("../projects/manager.js", () => ({ getProject: getProjectMock }));

import {
  ARRETER_AUTOTEST_TOOL_NAME,
  LANCER_AUTOTEST_TOOL_NAME,
  createBuildfarmTools,
} from "./buildfarm-tools.js";
import { resetBuildfarmForTests, saveBuildfarmConfig, setBuildfarmRunnerForTests } from "./buildfarm.js";
import { HARNESS_TOOL_WHITELIST, isHarnessToolAllowed } from "./tool-whitelist.js";

const SESSION_SOURCE = readFileSync(fileURLToPath(new URL("./session.ts", import.meta.url)), "utf8");
const EXTENSION_SOURCE = readFileSync(
  fileURLToPath(new URL("../../../extensions/harness-orchestrator/index.ts", import.meta.url)),
  "utf8",
);

const FRENCH_ACCENTS = /[àâçéèêëîïôùûüœÀÂÇÉÈÊËÎÏÔÙÛÜŒ]/;
const PROJECT_ID = "pid-bf-tools";

const [LANCER, ARRETER] = createBuildfarmTools(PROJECT_ID) as any[];

const TMP_ROOTS: string[] = [];
function makeFakeProject(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "piweb-bf-proj-"));
  TMP_ROOTS.push(root);
  mkdirSync(path.join(root, "backend"), { recursive: true });
  writeFileSync(
    path.join(root, "backend", "package.json"),
    JSON.stringify({ name: "x", scripts: { test: "vitest run" } }),
  );
  return root;
}

async function call(tool: any, params: Record<string, unknown> = {}) {
  const res = await tool.execute("call-1", params, undefined, undefined, { cwd: "/" });
  return { text: res.content.map((c: any) => c.text).join(""), details: res.details };
}

beforeEach(() => {
  resetBuildfarmForTests();
  getProjectMock.mockReset();
  // Runner inerte : le job ne se termine pas (on ne teste pas l'exécution ici).
  setBuildfarmRunnerForTests(() => new Promise(() => {}));
  try {
    rmSync(CONFIG_FILE, { force: true });
  } catch {
    /* ignore */
  }
});

afterAll(() => {
  for (const root of TMP_ROOTS) rmSync(root, { recursive: true, force: true });
  rmSync(CONFIG_FILE, { force: true });
});

describe("déclaration des 2 tools", () => {
  it("noms, labels et convention de langue (description FR, guidelines EN)", () => {
    expect(LANCER.name).toBe("lancer_autotest");
    expect(ARRETER.name).toBe("arreter_autotest");
    expect(LANCER.label).toBe("Lancer un autotest");
    expect(FRENCH_ACCENTS.test(LANCER.description)).toBe(true);
    expect(FRENCH_ACCENTS.test(ARRETER.description)).toBe(true);
    const en = [LANCER.promptSnippet, ...LANCER.promptGuidelines, ARRETER.promptSnippet, ...ARRETER.promptGuidelines].join("\n");
    expect(FRENCH_ACCENTS.test(en)).toBe(false);
  });

  it("la description dit la vérité : job en fond, 1 job/projet, rapport plus tard", () => {
    expect(LANCER.description).toMatch(/fond/);
    expect(LANCER.description).toMatch(/Un seul job par projet/);
    expect(LANCER.description).toMatch(/PLUS TARD/);
    expect(LANCER.description).toMatch(/0 jeton/);
    expect(LANCER.promptGuidelines.join("\n")).toMatch(/do not wait/i);
  });
});

describe("rôles : principal + harness seulement", () => {
  it("les 2 tools sont dans la liste blanche du mode harness", () => {
    for (const name of [LANCER_AUTOTEST_TOOL_NAME, ARRETER_AUTOTEST_TOOL_NAME]) {
      expect(HARNESS_TOOL_WHITELIST as readonly string[]).toContain(name);
      expect(isHarnessToolAllowed(name)).toBe(true);
    }
  });

  it("aucun rôle de SOUS-AGENT ne les reçoit (les jobs ne se pilotent pas d'en bas)", () => {
    expect(EXTENSION_SOURCE).not.toContain("lancer_autotest");
    expect(EXTENSION_SOURCE).not.toContain("arreter_autotest");
  });

  it("les 2 tools sont déclarés dans les customTools de la session principale", () => {
    const start = SESSION_SOURCE.indexOf("customTools: [");
    const block = SESSION_SOURCE.slice(start, SESSION_SOURCE.indexOf("]", start));
    expect(block).toContain("createBuildfarmTools(projectId)");
  });
});

describe("lancer_autotest", () => {
  it("projet sans commande détectable ⇒ message explicite, aucun job", async () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), "piweb-bf-empty-"));
    TMP_ROOTS.push(empty);
    writeFileSync(path.join(empty, "README.md"), "x");
    getProjectMock.mockReturnValue({ id: PROJECT_ID, name: "Vide", cwd: empty });
    const { text, details } = await call(LANCER);
    expect(text).toMatch(/no test command was detected/i);
    expect(details).toMatchObject({ started: false, reason: "no-commands" });
  });

  it("buildfarm désactivé pour le projet ⇒ message explicite", async () => {
    const root = makeFakeProject();
    getProjectMock.mockReturnValue({ id: PROJECT_ID, name: "P", cwd: root });
    saveBuildfarmConfig({ enabled: true, projets: { [PROJECT_ID]: { enabled: false } } });
    const { text, details } = await call(LANCER);
    expect(text).toMatch(/buildfarm is disabled/i);
    expect(details).toMatchObject({ started: false, reason: "disabled" });
  });

  it("projet avec vitest ⇒ job lancé, message non bloquant", async () => {
    const root = makeFakeProject();
    getProjectMock.mockReturnValue({ id: PROJECT_ID, name: "P", cwd: root });
    const { text, details } = await call(LANCER);
    expect(text).toMatch(/started in the background/i);
    expect(text).toMatch(/do not wait/i);
    expect(details).toMatchObject({ started: true, reason: "ok" });
  });

  it("2e appel pendant un job ⇒ « à refaire », message dédié", async () => {
    const root = makeFakeProject();
    getProjectMock.mockReturnValue({ id: PROJECT_ID, name: "P", cwd: root });
    await call(LANCER);
    const second = await call(LANCER);
    expect(second.text).toMatch(/already running/i);
    expect(second.details).toMatchObject({ started: false, pending: true, reason: "running" });
  });

  it("un projectId d'un AUTRE projet est REFUSÉ (aucun job croisé)", async () => {
    const root = makeFakeProject();
    getProjectMock.mockReturnValue({ id: "autre-projet", name: "Autre", cwd: root });
    const { text, details } = await call(LANCER, { projectId: "autre-projet" });
    expect(text).toMatch(/Refused/i);
    expect(details).toEqual({});
    expect(getProjectMock).not.toHaveBeenCalled();
  });

  it("le projectId du projet COURANT est accepté", async () => {
    const root = makeFakeProject();
    getProjectMock.mockReturnValue({ id: PROJECT_ID, name: "P", cwd: root });
    const { details } = await call(LANCER, { projectId: PROJECT_ID });
    expect(details).toMatchObject({ started: true });
  });

  it("cwd introuvable ⇒ refus explicite", async () => {
    getProjectMock.mockReturnValue(undefined);
    const { text } = await call(LANCER);
    expect(text).toMatch(/could not be resolved/i);
  });
});

describe("arreter_autotest", () => {
  it("arrête le job en cours", async () => {
    const root = makeFakeProject();
    getProjectMock.mockReturnValue({ id: PROJECT_ID, name: "P", cwd: root });
    await call(LANCER);
    const { text, details } = await call(ARRETER);
    expect(text).toMatch(/Autotest stopped/i);
    expect(details).toEqual({ stopped: true });
  });

  it("sans job en cours ⇒ message explicite (aucune erreur)", async () => {
    const { text, details } = await call(ARRETER);
    expect(text).toMatch(/No autotest was running/i);
    expect(details).toEqual({ stopped: false });
  });

  it("refuse un autre projet", async () => {
    const { text, details } = await call(ARRETER, { projectId: "autre" });
    expect(text).toMatch(/Refused/i);
    expect(details).toEqual({});
  });
});
