/**
 * Tests des mutations de providers (routes/providers.ts).
 *
 * - `fs` mocké en mémoire : providers.json n'est jamais touché sur le disque.
 * - `logger` mocké : on vérifie la TRAÇABILITÉ sans écrire de vraie ligne.
 * - `model-library`/`concurrency` mockés : `syncConcurrencyProviderLimits`
 *   n'effectue aucun I/O réel.
 *
 * Objectif : un PUT partiel ne doit PAS écraser les autres champs ; un id
 * inconnu renvoie 404 ; un changement de `type` est refusé (400) ; la clé API
 * n'est jamais journalisée.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fsState, loggerMock } = vi.hoisted(() => ({
  fsState: { files: {} as Record<string, string> },
  loggerMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("fs", () => ({
  existsSync: vi.fn((p: string) => Object.prototype.hasOwnProperty.call(fsState.files, p)),
  mkdirSync: vi.fn(() => {}),
  readFileSync: vi.fn((p: string) => fsState.files[p]),
  writeFileSync: vi.fn((p: string, data: string) => {
    fsState.files[p] = data;
  }),
}));

vi.mock("../utils/logger.js", () => ({ logger: loggerMock }));

const modelLibraryMock = vi.hoisted(() => ({
  concurrency: { providerMaxLLMSlots: {} },
  models: [] as any[],
}));

vi.mock("../pi/model-library.js", () => ({
  loadModelLibrary: vi.fn(() => ({
    concurrency: { providerMaxLLMSlots: {} },
    models: modelLibraryMock.models,
  })),
  saveModelLibrary: vi.fn(),
  // Utilisé par writeModelsJson (sync-providers) pour les modèles enregistrés.
  resolveModelCapability: vi.fn(() => false),
}));

vi.mock("../pi/concurrency.js", () => ({
  concurrencyManager: { setConfig: vi.fn() },
}));

// Le rechargement du registre SDK est vérifié sans initialiser le SDK réel.
const reloadModelRegistryMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../pi/session.js", () => ({ reloadModelRegistry: reloadModelRegistryMock }));

import router, { testAllowsLocalNetwork } from "./providers.js";
import { saveProviders, type ProviderConfig } from "../pi/providers.js";
import os from "os";
import path from "path";

const MODELS_JSON_PATH = path.join(os.homedir(), ".pi", "agent", "models.json");

/** models.json tel qu'écrit par writeModelsJson (fs simulé, aucun I/O réel). */
function modelsJson(): any {
  const raw = fsState.files[MODELS_JSON_PATH];
  return raw ? JSON.parse(raw) : null;
}

// ── Harnais : invocation directe du Router Express (pas de serveur HTTP) ──
function request(method: string, url: string, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = { method, url, body, headers: {}, query: {} };
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: any) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    // Express expose le Router comme une fonction middleware `(req, res, next)`.
    (router as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

function seed(providers: ProviderConfig[]): void {
  saveProviders(providers);
}

const seedProvider: ProviderConfig = {
  id: "p1",
  name: "Original",
  type: "openai-compatible",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-secret-xyz",
  maxConcurrentCalls: 3,
  discoveredModels: [],
  connectionStatus: "untested",
};

beforeEach(() => {
  fsState.files = {};
  loggerMock.info.mockClear();
  loggerMock.warn.mockClear();
  reloadModelRegistryMock.mockClear();
  modelLibraryMock.models = [];
});

describe("PUT /api/providers/:id — mise à jour partielle", () => {
  it("body { maxConcurrentCalls } seul : name/baseUrl/apiKey inchangés", async () => {
    seed([seedProvider]);

    const res = await request("PUT", "/p1", { maxConcurrentCalls: 5 });

    expect(res.status).toBe(200);
    expect(res.body.maxConcurrentCalls).toBe(5);
    // Les autres champs ne sont PAS écrasés par un payload partiel.
    expect(res.body.name).toBe("Original");
    expect(res.body.baseUrl).toBe("https://api.example.com/v1");
    expect(res.body.hasApiKey).toBe(true);

    // Vérifié aussi côté persistance (loadProviders relit le "disque" simulé).
    const { loadProviders } = await import("../pi/providers.js");
    const stored = loadProviders().find((p) => p.id === "p1")!;
    expect(stored).toMatchObject({
      name: "Original",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-secret-xyz",
      maxConcurrentCalls: 5,
    });
  });

  it("id inconnu → 404", async () => {
    seed([seedProvider]);
    const res = await request("PUT", "/inconnu", { maxConcurrentCalls: 5 });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: "Provider not found" });
  });

  it("changement de type refusé (400) et signalé au logger", async () => {
    seed([seedProvider]);
    const res = await request("PUT", "/p1", { type: "anthropic" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "type cannot be changed" });
    expect(loggerMock.warn).toHaveBeenCalledWith("providers", expect.stringContaining("type refusé"), expect.anything());
  });

  it("un PUT normal journalise id + champs modifiés SANS la valeur de la clé API", async () => {
    seed([seedProvider]);

    await request("PUT", "/p1", { maxConcurrentCalls: 9, apiKey: "sk-new-TOP-SECRET" });

    const [category, message, details] = loggerMock.info.mock.calls.at(-1)!;
    expect(category).toBe("providers");
    expect(String(message)).toContain("p1");
    expect(details).toMatchObject({ id: "p1", fields: expect.arrayContaining(["apiKey", "maxConcurrentCalls"]), apiKeyChanged: true });
    // La VALEUR de la clé n'apparaît nulle part dans les logs.
    expect(JSON.stringify(loggerMock.info.mock.calls)).not.toContain("sk-new-TOP-SECRET");
    expect(JSON.stringify(loggerMock.info.mock.calls)).not.toContain("sk-secret-xyz");
  });
});

// ── Défaut ② : propagation immédiate au moteur (models.json + registre) ──

describe("PUT/POST /api/providers — propagation au moteur (models.json)", () => {
  /** models.json tel qu'il était AU MOMENT du rechargement du registre. */
  let fileAtReload: string | undefined;

  beforeEach(() => {
    fileAtReload = undefined;
    reloadModelRegistryMock.mockImplementation(async () => {
      fileAtReload = fsState.files[MODELS_JSON_PATH];
    });
  });

  it("PUT avec une nouvelle clé : models.json reçoit la clé, puis le registre est rechargé", async () => {
    seed([{ ...seedProvider, connectionStatus: "ok" }]);
    modelLibraryMock.models = [
      { providerId: "p1", modelId: "gpt-x", name: "GPT X", reasoning: false, vision: false, contextWindow: 8000, maxTokens: 4096 },
    ];

    const res = await request("PUT", "/p1", { apiKey: "sk-nouvelle-cle" });
    expect(res.status).toBe(200);

    // 1) le fichier que LIT le SDK contient bien la nouvelle clé
    const written = modelsJson();
    expect(written?.providers?.p1?.apiKey).toBe("sk-nouvelle-cle");
    // 2) le registre a été rechargé APRÈS l'écriture du fichier (ordre)
    expect(reloadModelRegistryMock).toHaveBeenCalledTimes(1);
    expect(fileAtReload).toContain("sk-nouvelle-cle");
  });

  it("PUT d'un champ sans impact (maxConcurrentCalls) : models.json est régénéré quand même", async () => {
    seed([{ ...seedProvider, connectionStatus: "ok" }]);
    modelLibraryMock.models = [
      { providerId: "p1", modelId: "gpt-x", name: "GPT X", reasoning: false, vision: false, contextWindow: 8000, maxTokens: 4096 },
    ];

    await request("PUT", "/p1", { maxConcurrentCalls: 4 });

    expect(modelsJson()?.providers?.p1?.baseUrl).toBe("https://api.example.com/v1");
    expect(reloadModelRegistryMock).toHaveBeenCalledTimes(1);
  });

  it("POST d'un provider : models.json est régénéré et le registre rechargé", async () => {
    const res = await request("POST", "/", {
      name: "Local",
      type: "ollama",
      baseUrl: "http://localhost:11434/v1",
      apiKey: "ollama",
    });
    expect(res.status).toBe(200);
    const newId = res.body.id;

    const written = modelsJson();
    expect(written?.providers?.[newId]?.baseUrl).toBe("http://localhost:11434/v1");
    expect(reloadModelRegistryMock).toHaveBeenCalledTimes(1);
    expect(fileAtReload).toContain(newId);
  });
});

// ── Défaut ③ : le badge « ✓ CONNECTÉ » ne doit plus mentir ──

describe("PUT /api/providers/:id — invalidation du badge de connexion", () => {
  const connected: ProviderConfig = {
    ...seedProvider,
    connectionStatus: "ok",
    connectionError: undefined,
    lastTestedAt: "2025-01-01T00:00:00.000Z",
    discoveredModels: [{ id: "gpt-x", name: "GPT X" }],
  };

  it("changer l'apiKey ⇒ connectionStatus = untested", async () => {
    seed([connected]);
    const res = await request("PUT", "/p1", { apiKey: "sk-autre" });
    expect(res.status).toBe(200);
    expect(res.body.connectionStatus).toBe("untested");
    expect(res.body.discoveredModels).toHaveLength(1); // la liste reste valable
  });

  it("changer la baseUrl ⇒ connectionStatus = untested + discoveredModels vidés", async () => {
    seed([connected]);
    const res = await request("PUT", "/p1", { baseUrl: "https://autre.example.com/v1" });
    expect(res.status).toBe(200);
    expect(res.body.connectionStatus).toBe("untested");
    expect(res.body.discoveredModels).toEqual([]);
  });

  it("effacer connectionError / lastTestedAt lors de l'invalidation", async () => {
    seed([{ ...connected, connectionStatus: "error", connectionError: "ECONNREFUSED" }]);
    const res = await request("PUT", "/p1", { apiKey: "sk-autre" });
    expect(res.body.connectionStatus).toBe("untested");
    expect(res.body.connectionError).toBeUndefined();
    expect(res.body.lastTestedAt).toBeUndefined();
  });

  it("ne PAS invalider pour maxConcurrentCalls ni pour un renvoi de la même clé", async () => {
    seed([connected]);
    const res = await request("PUT", "/p1", { maxConcurrentCalls: 8 });
    expect(res.body.connectionStatus).toBe("ok");
    expect(res.body.discoveredModels).toHaveLength(1);

    const res2 = await request("PUT", "/p1", { apiKey: "sk-secret-xyz" });
    expect(res2.body.connectionStatus).toBe("ok");
  });
});

// ── POST /api/providers/:id/test — anti-SSRF (allowLocal) + découverte ──

describe("POST /api/providers/:id/test — autorisation des IP privées (SSRF)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("testAllowsLocalNetwork : types auto-hébergés oui, SaaS publics non", () => {
    expect(testAllowsLocalNetwork("ollama")).toBe(true);
    expect(testAllowsLocalNetwork("openai-compatible")).toBe(true);
    // Le nouveau type vise typiquement un gateway LAN (Switchy en API Responses).
    expect(testAllowsLocalNetwork("openai-responses")).toBe(true);
    expect(testAllowsLocalNetwork("anthropic")).toBe(false);
    expect(testAllowsLocalNetwork("google")).toBe(false);
  });

  it("provider openai-responses sur IP privée : test ACCEPTÉ et modèles découverts", async () => {
    seed([{ ...seedProvider, type: "openai-responses", baseUrl: "http://10.10.0.5:3008/v1" }]);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: "gpt-6-astra" }] }) });

    const res = await request("POST", "/p1/test", {});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.models.map((m: any) => m.id)).toEqual(["gpt-6-astra"]);
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://10.10.0.5:3008/v1/models");
  });

  it("provider anthropic sur IP privée : test REFUSÉ (anti-SSRF inchangé)", async () => {
    seed([{ ...seedProvider, type: "anthropic", baseUrl: "http://10.10.0.5:3008/v1" }]);

    const res = await request("POST", "/p1/test", {});

    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/Blocked private address/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
