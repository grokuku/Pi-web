/**
 * Doctrine d'erreurs serveur (docs/api-errors.md) — garde-fous automatiques.
 *
 * 1. Le texte de référence d'une erreur est en ANGLAIS (aucun accent français
 *    résiduel dans les messages d'erreur du périmètre).
 * 2. Toute erreur AFFICHABLE porte un `code` stable EN PLUS du texte `error`
 *    (additif : un client qui ne lit que `error` continue de fonctionner).
 * 3. Les routes réellement appelées par l'interface renvoient bien ce `code`
 *    (fournisseurs, bibliothèque de modèles, mémoire partagée, agent, réglages).
 *
 * Le contrôle statique (AST) couvre les fichiers de route ; les tests HTTP
 * couvrent le comportement réel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import fs from "fs";
import path from "path";
import type { NextFunction, Request, Response } from "express";

// ── Mocks partagés (fs simulé pour providers, service mémoire pour shared-memory) ──
const { fsState, memoryMock } = vi.hoisted(() => ({
  fsState: { files: {} as Record<string, string> },
  memoryMock: {
    listMemories: vi.fn(),
    searchMemories: vi.fn(),
    upsertMemory: vi.fn(),
    deleteMemory: vi.fn(),
  },
}));

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    existsSync: vi.fn((p: string) => Object.prototype.hasOwnProperty.call(fsState.files, p)),
    mkdirSync: vi.fn(() => {}),
    readFileSync: vi.fn((p: string) => fsState.files[p] ?? actual.readFileSync(p, "utf-8")),
    writeFileSync: vi.fn((p: string, data: string) => {
      fsState.files[p] = data;
    }),
  };
});

vi.mock("../utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../pi/model-library.js", () => ({
  loadModelLibrary: vi.fn(() => ({ concurrency: { providerMaxLLMSlots: {} }, models: [] })),
  saveModelLibrary: vi.fn(),
  resolveModelCapability: vi.fn(() => false),
}));
vi.mock("../pi/concurrency.js", () => ({ concurrencyManager: { setConfig: vi.fn() } }));
vi.mock("../pi/session.js", () => ({ reloadModelRegistry: vi.fn(async () => {}) }));

// Mémoire partagée : service et auth remplacés (aucun I/O, aucun secret requis).
vi.mock("../pi/memory-service.js", () => ({
  searchMemories: memoryMock.searchMemories,
  listMemories: memoryMock.listMemories,
  upsertMemory: memoryMock.upsertMemory,
  deleteMemory: memoryMock.deleteMemory,
}));
vi.mock("./agent-keys.js", () => ({
  validateToken: vi.fn(() => null),
  isAgentEnabled: vi.fn(() => true),
}));
vi.mock("../pi/librarian-auth.js", () => ({
  validateKey: vi.fn(() => false),
  findKeyName: vi.fn(() => null),
}));
vi.mock("../pi/librarian-service.js", () => ({ sanitizeContent: vi.fn((s: string) => s) }));

import providersRouter from "./providers.js";
import sharedMemoryRouter from "./shared-memory.js";
import { agentAuth } from "../middleware/agent-auth.js";
import { saveProviders, type ProviderConfig } from "../pi/providers.js";

// ── Harnais : invocation directe d'un Router Express (pas de serveur HTTP) ──
function callRouter(
  router: unknown,
  method: string,
  url: string,
  body?: unknown,
  socket: { remoteAddress?: string } = { remoteAddress: "127.0.0.1" },
) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = {
      method,
      url,
      body,
      headers: {},
      query: {},
      socket,
      params: {},
      // Express pose `req.path` via un getter du prototype : hors serveur réel
      // il faut le fournir (le fallback de shared-memory lit `req.path`).
      get path() {
        return url.split("?")[0];
      },
    };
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
  memoryMock.listMemories.mockReset();
  memoryMock.searchMemories.mockReset();
  memoryMock.upsertMemory.mockReset();
  memoryMock.deleteMemory.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── 1. Contrôle statique : anglais + `code` sur le périmètre ───────────────

/** Fichiers du périmètre (erreurs réellement affichées par l'interface). */
const SCOPED_FILES = [
  "routes/providers.ts",
  "routes/model-library.ts",
  "routes/shared-memory.ts",
  "routes/settings.ts",
  "middleware/agent-auth.ts",
];

/** Caractères français : un message d'erreur de référence ne doit pas en contenir. */
const FRENCH_CHARS = /[àâäçéèêëîïôöùûüÿœ]/i;

interface ErrorLiteral {
  file: string;
  line: number;
  text: string;
  hasCode: boolean;
}

/**
 * Relève tous les `xxx.json({ error: "…" })` à `error` LITTÉRAL (chaîne ou
 * template sans expression dynamique) et indique s'ils portent un `code`.
 * Les messages DYNAMIQUES (`e.message`, `error.message`, …) sont hors sujet :
 * ce sont des erreurs internes, leur texte vient d'ailleurs.
 */
function scanErrorLiterals(absPath: string, relPath: string): ErrorLiteral[] {
  const source = fs.readFileSync(absPath, "utf-8");
  const sf = ts.createSourceFile(absPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: ErrorLiteral[] = [];

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "json" &&
      node.arguments.length > 0 &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      const props = node.arguments[0].properties;
      const errProp = props.find(
        (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "error",
      ) as ts.PropertyAssignment | undefined;
      if (errProp) {
        const init = errProp.initializer;
        const isDynamic = init.getText(sf).includes("e.message") || init.getText(sf).includes("error.message");
        if (!isDynamic) {
          const hasCode = props.some(
            (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "code",
          );
          found.push({
            file: relPath,
            line: sf.getLineAndCharacterOfPosition(errProp.getStart(sf)).line + 1,
            text: init.getText(sf),
            hasCode,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const SRC_DIR = path.resolve(import.meta.dirname, "..");

describe("doctrine d'erreurs — contrôle statique du périmètre", () => {
  const literals = SCOPED_FILES.flatMap((rel) => scanErrorLiterals(path.join(SRC_DIR, rel), rel));

  it("le scan a bien lu les fichiers (garde-fou : sinon le test ne prouverait rien)", () => {
    expect(literals.length).toBeGreaterThan(20);
    for (const rel of SCOPED_FILES) {
      expect(literals.some((l) => l.file === rel), `aucune erreur littérale trouvée dans ${rel}`).toBe(true);
    }
  });

  it("aucun message d'erreur en français (texte de référence = anglais)", () => {
    const french = literals.filter((l) => FRENCH_CHARS.test(l.text));
    expect(
      french.map((l) => `${l.file}:${l.line} → ${l.text}`),
      "messages d'erreur contenant des caractères français",
    ).toEqual([]);
  });

  it("tout message d'erreur littéral porte un `code` (additif, le texte reste)", () => {
    const missing = literals.filter((l) => !l.hasCode);
    expect(
      missing.map((l) => `${l.file}:${l.line} → ${l.text}`),
      "erreurs littérales sans `code`",
    ).toEqual([]);
  });

  it("les codes sont en MAJUSCULES_TIRETS_BAS, préfixés par leur zone", () => {
    const codes = new Set<string>();
    for (const rel of SCOPED_FILES) {
      const source = fs.readFileSync(path.join(SRC_DIR, rel), "utf-8");
      for (const m of source.matchAll(/code:\s*"([^"]+)"/g)) codes.add(m[1]);
    }
    expect(codes.size).toBeGreaterThan(20);
    const bad = [...codes].filter((c) => !/^[A-Z][A-Z0-9_]*$/.test(c));
    expect(bad, "codes mal formés").toEqual([]);
  });
});

// ── 2. Routes fournisseurs : code + texte anglais ──────────────────────────

describe("routes/providers — code d'erreur (additif)", () => {
  it("POST sans type → 400 PROVIDER_TYPE_REQUIRED", async () => {
    const res = await callRouter(providersRouter, "POST", "/", {});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "type required", code: "PROVIDER_TYPE_REQUIRED" });
  });

  it("POST type inconnu → 400 PROVIDER_TYPE_INVALID", async () => {
    const res = await callRouter(providersRouter, "POST", "/", { type: "nope" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PROVIDER_TYPE_INVALID");
    expect(res.body.error).toMatch(/^Unknown type: nope\./);
  });

  it("POST maxConcurrentCalls invalide → 400 PROVIDER_MAX_CONCURRENT_INVALID", async () => {
    const res = await callRouter(providersRouter, "POST", "/", { type: "ollama", maxConcurrentCalls: 0 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PROVIDER_MAX_CONCURRENT_INVALID");
  });

  it("PUT provider inconnu → 404 PROVIDER_NOT_FOUND", async () => {
    saveProviders([seedProvider]);
    const res = await callRouter(providersRouter, "PUT", "/unknown", { maxConcurrentCalls: 5 });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: "Provider not found", code: "PROVIDER_NOT_FOUND" });
  });

  it("PUT changement de type → 400 PROVIDER_TYPE_IMMUTABLE", async () => {
    saveProviders([seedProvider]);
    const res = await callRouter(providersRouter, "PUT", "/p1", { type: "anthropic" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "type cannot be changed", code: "PROVIDER_TYPE_IMMUTABLE" });
  });

  it("test sur provider inconnu → 404 PROVIDER_NOT_FOUND", async () => {
    saveProviders([seedProvider]);
    const res = await callRouter(providersRouter, "POST", "/unknown/test", {});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("PROVIDER_NOT_FOUND");
  });

  it("test bloqué par l'anti-SSRF → 400 PROVIDER_TEST_BLOCKED_PRIVATE", async () => {
    saveProviders([{ ...seedProvider, type: "anthropic", baseUrl: "http://10.10.0.5:3008/v1" }]);
    const res = await callRouter(providersRouter, "POST", "/p1/test", {});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PROVIDER_TEST_BLOCKED_PRIVATE");
    expect(String(res.body.error)).toMatch(/Blocked private address/);
  });

  it("test URL invalide → 400 PROVIDER_URL_INVALID", async () => {
    saveProviders([{ ...seedProvider, baseUrl: "ftp://example.com" }]);
    const res = await callRouter(providersRouter, "POST", "/p1/test", {});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PROVIDER_URL_INVALID");
    expect(String(res.body.error)).toMatch(/Only http\/https URLs are allowed/);
  });

  it("test HTTP non-OK → résultat ok:false avec code PROVIDER_TEST_HTTP_ERROR", async () => {
    saveProviders([{ ...seedProvider, baseUrl: "http://10.0.0.2:11434/v1" }]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 502, text: async () => "bad gateway" })),
    );
    const res = await callRouter(providersRouter, "POST", "/p1/test", {});
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe("PROVIDER_TEST_HTTP_ERROR");
    expect(String(res.body.error)).toMatch(/^HTTP 502/);
  });

  it("test google sans clé → résultat ok:false avec code PROVIDER_KEY_MISSING", async () => {
    // Appel direct de `testProviderConnection` (la route, elle, valide l'URL en
    // anti-SSRF : hors sujet ici). Le code clé manquante sort AVANT tout fetch.
    const { testProviderConnection } = await import("../pi/providers.js");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await testProviderConnection(
      {
        ...seedProvider,
        id: "g1",
        type: "google",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        apiKey: undefined,
      },
      { persist: false },
    );

    expect(result.ok).toBe(false);
    expect(result.code).toBe("PROVIDER_KEY_MISSING");
    expect(result.error).toBe("API key required for Google Gemini");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("test google HTTP non-OK → code PROVIDER_TEST_HTTP_ERROR", async () => {
    const { testProviderConnection } = await import("../pi/providers.js");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) })),
    );

    const result = await testProviderConnection(
      { ...seedProvider, id: "g2", type: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "k" },
      { persist: false },
    );

    expect(result.ok).toBe(false);
    expect(result.code).toBe("PROVIDER_TEST_HTTP_ERROR");
    expect(result.error).toBe("HTTP 429");
  });

  it("échec réseau du test → code PROVIDER_TEST_FAILED", async () => {
    const { testProviderConnection } = await import("../pi/providers.js");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("fetch failed");
      }),
    );

    const result = await testProviderConnection(
      { ...seedProvider, id: "o1", type: "ollama", baseUrl: "http://127.0.0.1:11434/v1" },
      { persist: false },
    );

    expect(result.ok).toBe(false);
    expect(result.code).toBe("PROVIDER_TEST_FAILED");
    expect(result.error).toBe("fetch failed");
  });
});

// ── 3. Middleware agent : code sur chaque refus ────────────────────────────

describe("middleware agent-auth — code d'erreur", () => {
  function makeRes() {
    const res: any = { statusCode: 200 };
    res.status = vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    });
    res.json = vi.fn((payload: any) => {
      res.payload = payload;
      return res;
    });
    return res as Response & { statusCode: number; payload?: any };
  }

  it("en-tête Authorization absent → 401 AGENT_AUTH_HEADER_MISSING", () => {
    const res = makeRes();
    const next = vi.fn();
    agentAuth({ headers: {} } as unknown as Request, res, next as unknown as NextFunction);
    expect(res.statusCode).toBe(401);
    expect(res.payload).toMatchObject({
      error: "Missing or invalid Authorization header. Use: Bearer <token>",
      code: "AGENT_AUTH_HEADER_MISSING",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("jeton invalide → 403 AGENT_TOKEN_INVALID", () => {
    const res = makeRes();
    const next = vi.fn();
    agentAuth(
      { headers: { authorization: "Bearer nope" } } as unknown as Request,
      res,
      next as unknown as NextFunction,
    );
    expect(res.statusCode).toBe(403);
    expect(res.payload).toMatchObject({ error: "Invalid agent token", code: "AGENT_TOKEN_INVALID" });
    expect(next).not.toHaveBeenCalled();
  });
});

// ── 4. Mémoire partagée : anglais + code ──────────────────────────────────

describe("routes/shared-memory — texte anglais + code", () => {
  it("mémoire inconnue → 404 SHARED_MEMORY_NOT_FOUND (texte anglais)", async () => {
    memoryMock.listMemories.mockResolvedValue([]);
    const res = await callRouter(sharedMemoryRouter, "GET", "/memories/inconnue");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: 'Memory "inconnue" not found.',
      code: "SHARED_MEMORY_NOT_FOUND",
    });
  });

  it("PUT sans content → 400 SHARED_MEMORY_CONTENT_REQUIRED", async () => {
    const res = await callRouter(sharedMemoryRouter, "PUT", "/memories/x", { content: "  " });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SHARED_MEMORY_CONTENT_REQUIRED");
    expect(res.body.error).toBe("'content' is required and must be a non-empty string.");
  });

  it("PUT type interdit → 400 SHARED_MEMORY_TYPE_INVALID", async () => {
    const res = await callRouter(sharedMemoryRouter, "PUT", "/memories/x", { content: "ok", type: "summary" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SHARED_MEMORY_TYPE_INVALID");
    expect(res.body.error).toMatch(/^'type' invalid/);
  });

  it("PUT tag réservé → 400 SHARED_MEMORY_TAG_RESERVED", async () => {
    const res = await callRouter(sharedMemoryRouter, "PUT", "/memories/x", {
      content: "ok",
      title: "Titre",
      tags: ["external:forged"],
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SHARED_MEMORY_TAG_RESERVED");
  });

  it("DELETE d'un checkpoint → 403 SHARED_MEMORY_SUMMARY_PROTECTED", async () => {
    memoryMock.deleteMemory.mockResolvedValue({ ok: false, reason: "summary_protected" });
    const res = await callRouter(sharedMemoryRouter, "DELETE", "/memories/ckpt");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("SHARED_MEMORY_SUMMARY_PROTECTED");
    expect(String(res.body.error)).toMatch(/^Deletion refused: "ckpt" is a compaction checkpoint/);
  });

  it("namespace inconnu → 501 SHARED_MEMORY_NAMESPACE_UNSUPPORTED", async () => {
    const res = await callRouter(sharedMemoryRouter, "GET", "/agent:1/memories");
    expect(res.status).toBe(501);
    expect(res.body.code).toBe("SHARED_MEMORY_NAMESPACE_UNSUPPORTED");
    expect(String(res.body.error)).toMatch(/is not implemented/);
  });

  it("sous-route inconnue → 404 SHARED_MEMORY_ROUTE_UNKNOWN", async () => {
    const res = await callRouter(sharedMemoryRouter, "GET", "/memories/a/b/c");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("SHARED_MEMORY_ROUTE_UNKNOWN");
  });
});
