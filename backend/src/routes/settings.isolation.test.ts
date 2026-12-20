/**
 * settings.isolation.test.ts — API du réglage d'isolation disque du LLM.
 *
 * Contrat :
 *  - GET  /api/settings/isolation → { enabled, available, reason } ;
 *  - PUT  { enabled } → 200 avec l'état, SAUF `enabled:true` sans `bwrap`
 *    (400 SETTINGS_ISOLATION_UNAVAILABLE : on n'enregistre jamais un réglage
 *    « actif » qui ne le serait pas) ;
 *  - corps invalide → 400 SETTINGS_ISOLATION_INVALID.
 *
 * Aucun vrai bwrap : la disponibilité vient de PIWEB_BWRAP_PATH (faux script).
 */
import { chmodSync, existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Fichier de réglage TEMPORAIRE (jamais le .data du serveur).
const { CONFIG_FILE } = vi.hoisted(() => {
  const file = `/tmp/piweb-iso-route-cfg-${process.pid}-${Date.now()}.json`;
  process.env.PIWEB_ISOLATION_CONFIG = file;
  return { CONFIG_FILE: file };
});

// Le routeur settings importe la session du SDK (non utilisé ici) : on la remplace
// pour garder le test rapide et sans effet de bord.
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
import { ISOLATION_BWRAP_ENV } from "../utils/isolation.js";

// état du réglage isolé dans CONFIG_FILE (voir vi.hoisted).

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "piweb-iso-route-"));
const fakeBwrap = path.join(tmpDir, "bwrap");
writeFileSync(fakeBwrap, "#!/bin/sh\nexit 0\n", "utf-8");
chmodSync(fakeBwrap, 0o755);
const previousBwrapEnv = process.env[ISOLATION_BWRAP_ENV];

function call(method: string, url: string, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = { method, url, body, headers: {}, query: {}, params: {} };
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

function deleteConfig() {
  try {
    if (existsSync(CONFIG_FILE)) unlinkSync(CONFIG_FILE);
  } catch {
    /* ignore */
  }
}

afterAll(() => {
  deleteConfig();
  if (previousBwrapEnv === undefined) delete process.env[ISOLATION_BWRAP_ENV];
  else process.env[ISOLATION_BWRAP_ENV] = previousBwrapEnv;
  rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  deleteConfig();
  process.env[ISOLATION_BWRAP_ENV] = fakeBwrap;
});

describe("GET /api/settings/isolation", () => {
  it("état par défaut : désactivé, disponible (faux bwrap)", async () => {
    const res = await call("GET", "/isolation");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false, available: true, reason: null });
  });

  it("bwrap absent ⇒ available:false + raison anglaise", async () => {
    process.env[ISOLATION_BWRAP_ENV] = path.join(tmpDir, "absent");
    const res = await call("GET", "/isolation");
    expect(res.body.available).toBe(false);
    expect(res.body.enabled).toBe(false);
    expect(typeof res.body.reason).toBe("string");
    expect(res.body.reason).not.toMatch(/[àâäçéèêëîïôöùûüÿœ]/i);
  });
});

describe("PUT /api/settings/isolation", () => {
  it("refusé (400 SETTINGS_ISOLATION_UNAVAILABLE) si enabled:true et bwrap absent", async () => {
    process.env[ISOLATION_BWRAP_ENV] = path.join(tmpDir, "absent");
    const res = await call("PUT", "/isolation", { enabled: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SETTINGS_ISOLATION_UNAVAILABLE");
    expect(res.body.error).toBe("isolation_unavailable");
    // Rien n'a été enregistré : le réglage reste désactivé.
    const after = await call("GET", "/isolation");
    expect(after.body.enabled).toBe(false);
  });

  it("OK avec bwrap présent, et le GET reflète le réglage", async () => {
    const res = await call("PUT", "/isolation", { enabled: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: true, available: true, reason: null });
    const after = await call("GET", "/isolation");
    expect(after.body.enabled).toBe(true);
  });

  it("désactivation toujours acceptée, même sans bwrap", async () => {
    process.env[ISOLATION_BWRAP_ENV] = fakeBwrap;
    await call("PUT", "/isolation", { enabled: true });
    process.env[ISOLATION_BWRAP_ENV] = path.join(tmpDir, "absent");
    const res = await call("PUT", "/isolation", { enabled: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: false, available: false });
  });

  it("corps invalide ⇒ 400 SETTINGS_ISOLATION_INVALID", async () => {
    for (const body of [{}, { enabled: "true" }, { enabled: 1 }, null]) {
      const res = await call("PUT", "/isolation", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe("SETTINGS_ISOLATION_INVALID");
    }
  });
});
