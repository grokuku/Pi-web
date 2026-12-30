/**
 * buildfarm-settings.test.ts — RÉGLAGE du buildfarm (lot 3).
 *
 * Contrat :
 *  - GET /api/settings/buildfarm → config effective + DÉTECTION par projet ;
 *    `?projectId=` filtre et un id inconnu est REFUSÉ (jamais deviné) ;
 *  - PUT → validation stricte (400 + `code` anglais) → écriture du fichier
 *    `.data/buildfarm.json` → la vue renvoyée EST la config effective ;
 *  - ROUND-TRIP : ce qui est écrit est ce que `pi/buildfarm.ts` relit
 *    (`loadBuildfarmConfig` + `resolveProjectBuildfarmConfig`) — pas de
 *    redémarrage nécessaire, la restriction par projet est bien celle-là.
 *
 * Aucun projet réel : le registre (`projects/manager.ts`) est simulé sur des
 * dossiers temporaires ; le fichier de réglage est TEMPORAIRE.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Fichier de réglage TEMPORAIRE (jamais le .data du serveur).
const { CONFIG_FILE } = vi.hoisted(() => {
  const file = `/tmp/piweb-buildfarm-route-cfg-${process.pid}-${Date.now()}.json`;
  process.env.PIWEB_BUILDFARM_CONFIG = file;
  return { CONFIG_FILE: file };
});

// Projets simulés (remplis dans beforeEach) — aucun accès au vrai registre.
const { registry } = vi.hoisted(() => ({
  registry: { projects: [] as { id: string; name: string; cwd: string; storage: string }[] },
}));

vi.mock("../projects/manager.js", () => ({
  getAllProjects: () => registry.projects,
  getProject: (id: string) => registry.projects.find((p) => p.id === id),
}));

// Le routeur settings importe la session du SDK : on la remplace.
vi.mock("../pi/session.js", () => ({
  setModel: vi.fn(),
  setThinkingLevel: vi.fn(),
  cycleModel: vi.fn(),
  getSessionInfo: vi.fn(),
  compactSession: vi.fn(),
  newSession: vi.fn(),
  reloadModelRegistry: vi.fn(async () => {}),
  getSession: vi.fn(),
}));

import router from "./settings.js";
import {
  loadBuildfarmConfig,
  resolveBuildfarmTimeouts,
  resolveProjectBuildfarmConfig,
  detectBuildfarmCommands,
  MAX_STEPS,
  type BuildfarmConfig,
} from "../pi/buildfarm.js";
import {
  serializeBuildfarmSettings,
  validateBuildfarmSettingsPayload,
  isSafeStepFolder,
  BUILDFARM_MAX_EXCLUSIONS,
} from "./buildfarm-settings.js";

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "piweb-buildfarm-route-"));

/** Un projet « vitest + tsc » (racine) et un dossier vide (rien à détecter). */
function seedProjects() {
  const rich = path.join(tmpRoot, "projet-riche");
  mkdirSync(path.join(rich, "backend"), { recursive: true });
  writeFileSync(path.join(rich, "package.json"), JSON.stringify({ name: "rich", devDependencies: { vitest: "^1" } }));
  writeFileSync(path.join(rich, "tsconfig.json"), "{}");
  const vide = path.join(tmpRoot, "projet-vide");
  mkdirSync(vide, { recursive: true });
  registry.projects = [
    { id: "pid-rich", name: "Projet riche", cwd: rich, storage: "local" },
    { id: "pid-vide", name: "Projet vide", cwd: vide, storage: "local" },
    { id: "pid-lie", name: "Projet lié", cwd: rich, storage: "linked" },
  ];
}

function deleteConfig() {
  try {
    if (existsSync(CONFIG_FILE)) rmSync(CONFIG_FILE, { force: true });
  } catch {
    /* ignore */
  }
}

function call(method: string, url: string, body?: unknown, query: Record<string, any> = {}) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = { method, url, body, headers: {}, query, params: {} };
    const res: any = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: any) {
        resolve({ status: this.statusCode, body: payload });
        return this;
      },
    };
    (router as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

beforeEach(() => {
  deleteConfig();
  seedProjects();
});

afterAll(() => {
  deleteConfig();
  rmSync(tmpRoot, { recursive: true, force: true });
});

// ── 1. Vue (pure) ────────────────────────────────────────

describe("serializeBuildfarmSettings — ce que l'interface affiche", () => {
  it("sans fichier : global actif, détection proposée, exclusions par défaut", () => {
    const view = serializeBuildfarmSettings(loadBuildfarmConfig(), registry.projects, detectBuildfarmCommands);
    expect(view.enabled).toBe(true);
    // 14 depuis l'élargissement de la détection (pytest en sous-dossier,
    // harnais `tests/…/run*.sh`, Android/Gradle) : un projet LIÉ cumule vite
    // plus de 8 étapes.
    expect(view.maxSteps).toBe(14);
    expect(view.defaultExclusions).toEqual([
      "node_modules",
      ".git",
      "dist",
      ".data",
      "*.tsbuildinfo",
      ".gradle",
      "build",
      "local.properties",
    ]);
    const rich = view.projects.find((p) => p.id === "pid-rich")!;
    expect(rich.enabled).toBe(true);
    expect(rich.commandes).toBeNull();
    expect(rich.exclusionsCustom).toBe(false);
    expect(rich.exclusions).toEqual(view.defaultExclusions);
    // Détection : vitest + tsc remontés depuis la racine.
    expect(rich.detection?.steps.map((s) => s.name)).toEqual(["racine tests (vitest)", "racine tsc"]);
    // Sans configuration, les étapes effectives SONT la détection.
    expect(rich.effectiveSteps.map((s) => s.cmd)).toEqual(rich.detection!.steps.map((s) => s.cmd));
    // Projet sans rien de détectable : aucune étape (aucun job, comportement voulu).
    expect(view.projects.find((p) => p.id === "pid-vide")!.effectiveSteps).toEqual([]);
    // Workspace lié : signalé (l'autotest y couvre tout).
    expect(view.projects.find((p) => p.id === "pid-lie")!.linked).toBe(true);
    expect(rich.linked).toBe(false);
  });

  it("config par projet : interrupteur, commandes restreintes, exclusions", () => {
    const config: BuildfarmConfig = {
      enabled: true,
      projets: {
        "pid-rich": {
          enabled: false,
          commandes: [{ nom: "backend", commande: "npx vitest run", dossier: "backend" }],
          exclusions: ["node_modules", ".cache"],
        },
      },
    };
    const view = serializeBuildfarmSettings(config, registry.projects, detectBuildfarmCommands);
    const rich = view.projects.find((p) => p.id === "pid-rich")!;
    expect(rich.enabled).toBe(false);
    expect(rich.commandes).toEqual([{ nom: "backend", commande: "npx vitest run", dossier: "backend" }]);
    expect(rich.exclusions).toEqual(["node_modules", ".cache"]);
    expect(rich.exclusionsCustom).toBe(true);
    // Les commandes configurées REMPLACENT la détection.
    expect(rich.effectiveSteps).toEqual([
      { name: "backend", cwd: "backend", cmd: "npx vitest run" },
    ]);
    // Les autres projets ne sont pas touchés.
    expect(view.projects.find((p) => p.id === "pid-vide")!.enabled).toBe(true);
  });

  it("interrupteur global coupé ⇒ tous les projets inactifs", () => {
    const view = serializeBuildfarmSettings(
      { enabled: false, projets: { "pid-rich": { enabled: true } } },
      registry.projects,
      detectBuildfarmCommands,
    );
    expect(view.projects.every((p) => p.enabled === false)).toBe(true);
  });

  it("une détection qui échoue ne casse pas la vue (projet éditable quand même)", () => {
    const view = serializeBuildfarmSettings(loadBuildfarmConfig(), registry.projects, () => {
      throw new Error("detect failed");
    });
    expect(view.projects).toHaveLength(3);
    expect(view.projects[0].detection).toBeNull();
    expect(view.projects[0].detectionError).toBe("detect failed");
    expect(view.projects[0].effectiveSteps).toEqual([]);
  });

  it("délais : défauts exposés (1200 s / 300 s), bornes et valeurs du réglage", () => {
    const view = serializeBuildfarmSettings(loadBuildfarmConfig(), registry.projects, detectBuildfarmCommands);
    expect(view.timeoutSec).toBe(1200);
    expect(view.stepTimeoutSec).toBe(300);
    expect(view.timeoutDefaults).toEqual({ timeoutSec: 1200, stepTimeoutSec: 300 });
    expect(view.timeoutBounds).toEqual({
      timeoutMinSec: 60,
      timeoutMaxSec: 7200,
      stepTimeoutMinSec: 30,
      stepTimeoutMaxSec: 3600,
    });
    const custom = serializeBuildfarmSettings(
      { enabled: true, timeoutSec: 3600, stepTimeoutSec: 600, projets: {} },
      registry.projects,
      detectBuildfarmCommands,
    );
    expect(custom.timeoutSec).toBe(3600);
    expect(custom.stepTimeoutSec).toBe(600);
  });

  it("délais par projet : null quand le projet hérite, valeur + délai EFFECTIF sinon", () => {
    const view = serializeBuildfarmSettings(
      {
        enabled: true,
        timeoutSec: 900,
        stepTimeoutSec: 120,
        projets: { "pid-rich": { timeoutSec: 3600 } },
      },
      registry.projects,
      detectBuildfarmCommands,
    );
    const rich = view.projects.find((p) => p.id === "pid-rich")!;
    expect(rich.timeoutSec).toBe(3600);
    expect(rich.stepTimeoutSec).toBeNull();
    expect(rich.effectiveTimeoutSec).toBe(3600);
    expect(rich.effectiveStepTimeoutSec).toBe(120);
    const vide = view.projects.find((p) => p.id === "pid-vide")!;
    expect(vide.timeoutSec).toBeNull();
    expect(vide.stepTimeoutSec).toBeNull();
    expect(vide.effectiveTimeoutSec).toBe(900);
    expect(vide.effectiveStepTimeoutSec).toBe(120);
  });
});

// ── 2. Validation (pure) ─────────────────────────────────

describe("validateBuildfarmSettingsPayload", () => {
  const known = ["pid-rich", "pid-vide"];

  it("accepte une config valide et la normalise", () => {
    const parsed = validateBuildfarmSettingsPayload(
      {
        enabled: true,
        projets: {
          "pid-rich": {
            enabled: true,
            commandes: [{ nom: " backend ", commande: "npx vitest run\n", dossier: "backend" }],
            exclusions: ["node_modules", "  "],
          },
        },
      },
      known,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config).toEqual({
      enabled: true,
      // `enabled: true` est le défaut → non conservé ; le reste nettoyé.
      projets: {
        "pid-rich": {
          commandes: [{ nom: "backend", commande: "npx vitest run", dossier: "backend" }],
          exclusions: ["node_modules"],
        },
      },
    });
  });

  it("corps invalide ⇒ SETTINGS_BUILDFARM_INVALID", () => {
    for (const body of [null, [], "x", {}, { enabled: "true" }, { enabled: true, projets: [] }]) {
      const parsed = validateBuildfarmSettingsPayload(body, known);
      expect(parsed.ok, JSON.stringify(body)).toBe(false);
      if (!parsed.ok) {
        expect(parsed.code).toBe("SETTINGS_BUILDFARM_INVALID");
        expect(parsed.error).not.toMatch(/[àâäçéèêëîïôöùûüÿœ]/i);
      }
    }
  });

  it("projectId inconnu ⇒ SETTINGS_BUILDFARM_PROJECT_UNKNOWN (jamais deviné)", () => {
    const parsed = validateBuildfarmSettingsPayload(
      { enabled: true, projets: { "pid-inexistant": { enabled: false } } },
      known,
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.code).toBe("SETTINGS_BUILDFARM_PROJECT_UNKNOWN");
      expect(parsed.details).toEqual({ projectId: "pid-inexistant" });
    }
  });

  it("trop d'étapes ⇒ SETTINGS_BUILDFARM_TOO_MANY_STEPS", () => {
    const commandes = Array.from({ length: MAX_STEPS + 1 }, (_, i) => ({ commande: `echo ${i}` }));
    const parsed = validateBuildfarmSettingsPayload({ enabled: true, projets: { "pid-rich": { commandes } } }, known);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.code).toBe("SETTINGS_BUILDFARM_TOO_MANY_STEPS");
  });

  it("commande vide / multiligne trop longue / non chaîne ⇒ SETTINGS_BUILDFARM_COMMAND_INVALID", () => {
    const bad = [
      [{ commande: "   " }],
      [{ commande: 42 }],
      [{ nom: 3, commande: "echo ok" }],
      [{ nom: "x".repeat(200), commande: "echo ok" }],
      [{ commande: "y".repeat(600) }],
      [{ commande: "echo ok", dossier: 42 }],
      [{ commande: "echo ok", dossier: "../ailleurs" }],
      [{ commande: "echo ok", dossier: "/etc" }],
      [{ commande: "echo ok", dossier: "a/../b" }],
    ];
    for (const commandes of bad) {
      const parsed = validateBuildfarmSettingsPayload({ enabled: true, projets: { "pid-rich": { commandes } } }, known);
      expect(parsed.ok, JSON.stringify(commandes)).toBe(false);
      if (!parsed.ok) {
        expect(["SETTINGS_BUILDFARM_COMMAND_INVALID", "SETTINGS_BUILDFARM_DOSSIER_INVALID"]).toContain(parsed.code);
      }
    }
  });

  it("isSafeStepFolder", () => {
    expect(isSafeStepFolder(".")).toBe(true);
    expect(isSafeStepFolder("")).toBe(true);
    expect(isSafeStepFolder("Pi-Web/backend")).toBe(true);
    expect(isSafeStepFolder("../x")).toBe(false);
    expect(isSafeStepFolder("/abs")).toBe(false);
    expect(isSafeStepFolder("C:/windows")).toBe(false);
    expect(isSafeStepFolder("a\\b")).toBe(false);
  });

  it("exclusions invalides ⇒ SETTINGS_BUILDFARM_EXCLUSIONS_INVALID", () => {
    const nonTableau = validateBuildfarmSettingsPayload(
      { enabled: true, projets: { "pid-rich": { exclusions: "node_modules" } } },
      known,
    );
    expect(nonTableau.ok).toBe(false);
    if (!nonTableau.ok) expect(nonTableau.code).toBe("SETTINGS_BUILDFARM_EXCLUSIONS_INVALID");

    const trop = validateBuildfarmSettingsPayload(
      {
        enabled: true,
        projets: { "pid-rich": { exclusions: Array.from({ length: BUILDFARM_MAX_EXCLUSIONS + 1 }, (_, i) => `e${i}`) } },
      },
      known,
    );
    expect(trop.ok).toBe(false);
    if (!trop.ok) expect(trop.code).toBe("SETTINGS_BUILDFARM_EXCLUSIONS_INVALID");
  });

  it("timeoutSec : accepté dans les bornes, sinon SETTINGS_BUILDFARM_TIMEOUT_INVALID", () => {
    const ok = validateBuildfarmSettingsPayload({ enabled: true, timeoutSec: 600, projets: {} }, known);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.config.timeoutSec).toBe(600);

    // bornes incluses
    for (const value of [60, 7200]) {
      const parsed = validateBuildfarmSettingsPayload({ enabled: true, timeoutSec: value, projets: {} }, known);
      expect(parsed.ok, String(value)).toBe(true);
    }
    // hors bornes / mauvais type ⇒ refus explicite (anglais + code)
    for (const value of [0, 59, 7201, -1, 90.5, "600", true, [], {}]) {
      const parsed = validateBuildfarmSettingsPayload(
        { enabled: true, timeoutSec: value as any, projets: {} },
        known,
      );
      expect(parsed.ok, JSON.stringify(value)).toBe(false);
      if (!parsed.ok) {
        expect(parsed.code).toBe("SETTINGS_BUILDFARM_TIMEOUT_INVALID");
        expect(parsed.error).toBe("invalid buildfarm timeout");
        expect(parsed.error).not.toMatch(/[àâäçéèêëîïôöùûüÿœ]/i);
      }
    }
  });

  it("stepTimeoutSec : accepté dans les bornes, sinon SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID", () => {
    const ok = validateBuildfarmSettingsPayload({ enabled: true, stepTimeoutSec: 120, projets: {} }, known);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.config.stepTimeoutSec).toBe(120);
    for (const value of [0, 29, 3601, 45.5, "60"]) {
      const parsed = validateBuildfarmSettingsPayload(
        { enabled: true, stepTimeoutSec: value as any, projets: {} },
        known,
      );
      expect(parsed.ok, JSON.stringify(value)).toBe(false);
      if (!parsed.ok) expect(parsed.code).toBe("SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID");
    }
  });

  it("délais PAR PROJET : acceptés dans les mêmes bornes, refus DISTINGUÉ (code + projectId)", () => {
    const ok = validateBuildfarmSettingsPayload(
      {
        enabled: true,
        projets: { "pid-rich": { timeoutSec: 2400, stepTimeoutSec: 600 } },
      },
      known,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.config.projets["pid-rich"]).toMatchObject({ timeoutSec: 2400, stepTimeoutSec: 600 });
      // Les globaux ne sont PAS touchés par un délai de projet.
      expect(ok.config.timeoutSec).toBeUndefined();
    }
    // Hors bornes ⇒ code + détails pointant le PROJET (et pas le global)
    const bad = validateBuildfarmSettingsPayload(
      { enabled: true, projets: { "pid-rich": { timeoutSec: 10 } } },
      known,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe("SETTINGS_BUILDFARM_TIMEOUT_INVALID");
      expect(bad.details).toEqual({
        projectId: "pid-rich",
        field: "projets.pid-rich.timeoutSec",
        min: 60,
        max: 7200,
      });
    }
    const badStep = validateBuildfarmSettingsPayload(
      { enabled: true, projets: { "pid-vide": { stepTimeoutSec: 5 } } },
      known,
    );
    expect(badStep.ok).toBe(false);
    if (!badStep.ok) {
      expect(badStep.code).toBe("SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID");
      expect(badStep.details).toMatchObject({ projectId: "pid-vide" });
    }
    // Mauvais type ⇒ refus aussi
    for (const value of ["600", 60.5, true]) {
      const parsed = validateBuildfarmSettingsPayload(
        { enabled: true, projets: { "pid-rich": { timeoutSec: value as any } } },
        known,
      );
      expect(parsed.ok, JSON.stringify(value)).toBe(false);
    }
  });
});

// ── 3. Routes ────────────────────────────────────────────

describe("GET /api/settings/buildfarm", () => {
  it("renvoie la config effective + la détection de chaque projet", async () => {
    const res = await call("GET", "/buildfarm");
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.projects.map((p: any) => p.id)).toEqual(["pid-rich", "pid-vide", "pid-lie"]);
    const rich = res.body.projects.find((p: any) => p.id === "pid-rich");
    expect(rich.detection.steps.length).toBeGreaterThan(0);
    expect(rich.effectiveSteps).toEqual(rich.detection.steps);
  });

  it("?projectId= filtre la liste", async () => {
    const res = await call("GET", "/buildfarm", undefined, { projectId: "pid-vide" });
    expect(res.status).toBe(200);
    expect(res.body.projects.map((p: any) => p.id)).toEqual(["pid-vide"]);
  });

  it("?projectId= inconnu ⇒ 400 SETTINGS_BUILDFARM_PROJECT_UNKNOWN (jamais deviné)", async () => {
    const res = await call("GET", "/buildfarm", undefined, { projectId: "pid-inexistant" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "unknown project id",
      code: "SETTINGS_BUILDFARM_PROJECT_UNKNOWN",
      details: { projectId: "pid-inexistant" },
    });
  });
});

describe("PUT /api/settings/buildfarm", () => {
  it("enregistre et renvoie la vue effective (écriture du fichier)", async () => {
    const res = await call("PUT", "/buildfarm", {
      enabled: false,
      projets: { "pid-rich": { commandes: [{ nom: "backend", commande: "npx vitest run", dossier: "backend" }] } },
    });
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    const rich = res.body.projects.find((p: any) => p.id === "pid-rich");
    expect(rich.enabled).toBe(false);
    expect(rich.effectiveSteps).toEqual([{ name: "backend", cwd: "backend", cmd: "npx vitest run" }]);
    // Le fichier est bien écrit (JSON canonique).
    expect(JSON.parse(readFileSync(CONFIG_FILE, "utf-8"))).toEqual({
      enabled: false,
      projets: { "pid-rich": { commandes: [{ nom: "backend", commande: "npx vitest run", dossier: "backend" }] } },
    });
  });

  it("corps invalide ⇒ 400 avec `code` anglais, RIEN n'est écrit", async () => {
    const res = await call("PUT", "/buildfarm", { enabled: true, projets: { "pid-inconnu": {} } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SETTINGS_BUILDFARM_PROJECT_UNKNOWN");
    expect(existsSync(CONFIG_FILE)).toBe(false);
  });

  it("ROUND-TRIP : la config écrite est celle que le module relit (restriction par projet)", async () => {
    // L'utilisateur restreint le workspace lié à 2 étapes.
    const res = await call("PUT", "/buildfarm", {
      enabled: true,
      projets: {
        "pid-lie": {
          commandes: [
            { nom: "Pi-Web backend", commande: "npx vitest run", dossier: "Pi-Web/backend" },
            { nom: "Pi-Web frontend", commande: "npx vitest run", dossier: "Pi-Web/frontend" },
          ],
          exclusions: ["node_modules", ".git", "dist", ".data", "*.tsbuildinfo", "coverage"],
        },
      },
    });
    expect(res.status).toBe(200);

    // Ce que fait le module au déclenchement d'un job (pi/buildfarm.ts) :
    const resolved = resolveProjectBuildfarmConfig(loadBuildfarmConfig(), "pid-lie");
    expect(resolved.enabled).toBe(true);
    expect(resolved.commandes).toHaveLength(2);
    expect(resolved.commandes!.map((c) => c.dossier)).toEqual(["Pi-Web/backend", "Pi-Web/frontend"]);
    expect(resolved.exclusions).toContain("coverage");
    // Un projet non configuré garde la détection + les exclusions par défaut.
    const autre = resolveProjectBuildfarmConfig(loadBuildfarmConfig(), "pid-rich");
    expect(autre.commandes).toBeNull();
    expect(autre.exclusions).toEqual([
      "node_modules",
      ".git",
      "dist",
      ".data",
      "*.tsbuildinfo",
      ".gradle",
      "build",
      "local.properties",
    ]);
  });

  it("désactiver un seul projet : les autres restent actifs", async () => {
    const res = await call("PUT", "/buildfarm", {
      enabled: true,
      projets: { "pid-rich": { enabled: false } },
    });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.projects.map((p: any) => [p.id, p.enabled]));
    expect(byId).toEqual({ "pid-rich": false, "pid-vide": true, "pid-lie": true });
  });

  it("ROUND-TRIP des délais : PUT timeoutSec/stepTimeoutSec → fichier → GET → module", async () => {
    const put = await call("PUT", "/buildfarm", {
      enabled: true,
      timeoutSec: 900,
      stepTimeoutSec: 120,
      projets: {},
    });
    expect(put.status).toBe(200);
    expect(put.body.timeoutSec).toBe(900);
    expect(put.body.stepTimeoutSec).toBe(120);
    // Le fichier porte les deux valeurs…
    const onDisk = JSON.parse(readFileSync(CONFIG_FILE, "utf-8"));
    expect(onDisk.timeoutSec).toBe(900);
    expect(onDisk.stepTimeoutSec).toBe(120);
    // … et le GET les renvoie (vue de l'interface)
    const get = await call("GET", "/buildfarm");
    expect(get.body.timeoutSec).toBe(900);
    expect(get.body.stepTimeoutSec).toBe(120);
    // … et le module les relit pour le job (aucun redémarrage)
    expect(resolveBuildfarmTimeouts(loadBuildfarmConfig())).toEqual({
      timeoutSec: 900,
      stepTimeoutSec: 120,
    });
  });

  it("délais par projet : null quand le projet hérite, valeur + délai EFFECTIF sinon", () => {
    const view = serializeBuildfarmSettings(
      {
        enabled: true,
        timeoutSec: 900,
        stepTimeoutSec: 120,
        projets: { "pid-rich": { timeoutSec: 3600 } },
      },
      registry.projects,
      detectBuildfarmCommands,
    );
    const rich = view.projects.find((p) => p.id === "pid-rich")!;
    expect(rich.timeoutSec).toBe(3600);
    expect(rich.stepTimeoutSec).toBeNull();
    expect(rich.effectiveTimeoutSec).toBe(3600);
    expect(rich.effectiveStepTimeoutSec).toBe(120);
    const vide = view.projects.find((p) => p.id === "pid-vide")!;
    expect(vide.timeoutSec).toBeNull();
    expect(vide.stepTimeoutSec).toBeNull();
    expect(vide.effectiveTimeoutSec).toBe(900);
    expect(vide.effectiveStepTimeoutSec).toBe(120);
  });

  it("délais par projet : round-trip PUT → fichier → GET → module (priorité sur le global)", async () => {
    const put = await call("PUT", "/buildfarm", {
      enabled: true,
      timeoutSec: 900,
      stepTimeoutSec: 120,
      projets: { "pid-rich": { timeoutSec: 2400, stepTimeoutSec: 600 } },
    });
    expect(put.status).toBe(200);
    const rich = put.body.projects.find((p: any) => p.id === "pid-rich");
    expect(rich.timeoutSec).toBe(2400);
    expect(rich.stepTimeoutSec).toBe(600);
    expect(rich.effectiveTimeoutSec).toBe(2400);
    const onDisk = JSON.parse(readFileSync(CONFIG_FILE, "utf-8"));
    expect(onDisk.projets["pid-rich"]).toMatchObject({ timeoutSec: 2400, stepTimeoutSec: 600 });
    const get = await call("GET", "/buildfarm");
    const richGet = get.body.projects.find((p: any) => p.id === "pid-rich");
    expect(richGet.timeoutSec).toBe(2400);
    // Le module relit le délai du PROJET (pas le global) pour le job.
    const resolved = resolveProjectBuildfarmConfig(loadBuildfarmConfig(), "pid-rich");
    expect(resolved.timeoutSec).toBe(2400);
    expect(resolved.stepTimeoutSec).toBe(600);
    // Un autre projet garde le global.
    const autre = resolveProjectBuildfarmConfig(loadBuildfarmConfig(), "pid-vide");
    expect(autre.timeoutSec).toBe(900);
    expect(autre.stepTimeoutSec).toBe(120);
  });

  it("délai de projet hors bornes ⇒ 400 + code anglais + projectId, RIEN n'est écrit", async () => {
    const res = await call("PUT", "/buildfarm", {
      enabled: true,
      projets: { "pid-rich": { timeoutSec: 5 } },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SETTINGS_BUILDFARM_TIMEOUT_INVALID");
    expect(res.body.details).toMatchObject({ projectId: "pid-rich" });
    expect(existsSync(CONFIG_FILE)).toBe(false);
  });

  it("délai hors bornes ⇒ 400 + code anglais, RIEN n'est écrit", async () => {
    const res = await call("PUT", "/buildfarm", { enabled: true, timeoutSec: 10, projets: {} });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SETTINGS_BUILDFARM_TIMEOUT_INVALID");
    expect(res.body.error).toBe("invalid buildfarm timeout");
    expect(existsSync(CONFIG_FILE)).toBe(false);

    const res2 = await call("PUT", "/buildfarm", { enabled: true, stepTimeoutSec: 5, projets: {} });
    expect(res2.status).toBe(400);
    expect(res2.body.code).toBe("SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID");
    expect(existsSync(CONFIG_FILE)).toBe(false);
  });
});
