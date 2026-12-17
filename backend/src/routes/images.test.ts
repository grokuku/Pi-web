/**
 * Tests des routes /api/images (config du générateur d'images + test de
 * connexion ComfyUI).
 *
 * - `fs` mocké en mémoire : aucun fichier réel n'est touché.
 * - `fetch` mocké : AUCUN appel réseau réel vers ComfyUI.
 *
 * Contrat : la clé n'est jamais renvoyée en clair ; l'URL est validée par la
 * garde anti-SSRF (privé + loopback autorisés, lien-local 169.254.169.254
 * bloqué) ; « Tester » renvoie toujours une cause claire (jamais un blocage).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fsState } = vi.hoisted(() => ({
  fsState: { files: {} as Record<string, string> },
}));

vi.mock("fs", () => ({
  existsSync: vi.fn((p: string) => Object.prototype.hasOwnProperty.call(fsState.files, p)),
  mkdirSync: vi.fn(() => {}),
  readFileSync: vi.fn((p: string) => fsState.files[p]),
  writeFileSync: vi.fn((p: string, data: string) => {
    fsState.files[p] = data;
  }),
}));

vi.mock("../utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import imagesRouter from "./images.js";
import { getImagesConfig } from "../images/config.js";

const ENV_KEYS = ["IMAGES_URL", "IMAGES_API_KEY", "IMAGES_TIMEOUT_MS", "IMAGES_OUTPUT_DIR"] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  fsState.files = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

// ── Harnais : invocation directe du Router Express (pas de serveur HTTP) ──
function callRouter(method: string, url: string, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = {
      method,
      url,
      body,
      headers: {},
      query: {},
      params: {},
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
    (imagesRouter as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

function stubFetch(impl: (url: string, init: any) => Promise<any>) {
  const mock = vi.fn(impl);
  vi.stubGlobal("fetch", mock);
  return mock;
}

// ── GET / PUT /api/images/config ───────────────────────────────────────────

describe("GET /api/images/config", () => {
  it("renvoie les défauts (url vide, délai 15 min, dossier assets/images)", async () => {
    const res = await callRouter("GET", "/config");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      url: "",
      hasApiKey: false,
      apiKeyPreview: "",
      timeoutMs: 900_000,
      outputDir: "assets/images",
    });
  });

  it("la clé enregistrée n'est JAMAIS renvoyée en clair (aperçu masqué seul)", async () => {
    await callRouter("PUT", "/config", {
      url: "http://127.0.0.1:8188",
      apiKey: "comfy_secret_abcd",
    });
    const res = await callRouter("GET", "/config");
    expect(res.body.hasApiKey).toBe(true);
    expect(res.body.apiKeyPreview).toBe("••••abcd");
    expect(JSON.stringify(res.body)).not.toContain("comfy_secret_abcd");
  });
});

describe("PUT /api/images/config", () => {
  it("enregistre une URL loopback et la renvoie (sans slash final)", async () => {
    const res = await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188/" });
    expect(res.status).toBe(200);
    expect(res.body.url).toBe("http://127.0.0.1:8188");
    expect(getImagesConfig().url).toBe("http://127.0.0.1:8188");
  });

  it("accepte une URL privée (10.x) — un ComfyUI vit sur le réseau Docker/LAN", async () => {
    const res = await callRouter("PUT", "/config", { url: "http://10.1.2.3:8188" });
    expect(res.status).toBe(200);
    expect(res.body.url).toBe("http://10.1.2.3:8188");
  });

  it("refuse 169.254.169.254 (lien-local) et n'écrit RIEN", async () => {
    const res = await callRouter("PUT", "/config", { url: "http://169.254.169.254/" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_URL_BLOCKED");
    expect(String(res.body.error)).toMatch(/Blocked link-local address/);
    expect(getImagesConfig().url).toBe("");
  });

  it("refuse un protocole non http/https (texte anglais + code)", async () => {
    const res = await callRouter("PUT", "/config", { url: "ftp://127.0.0.1:8188" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_URL_INVALID");
    expect(String(res.body.error)).toMatch(/Only http\/https URLs are allowed/);
  });

  it("refuse un délai hors bornes", async () => {
    const res = await callRouter("PUT", "/config", { timeoutMs: 5 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_TIMEOUT_INVALID");
  });

  it("refuse un sous-dossier absolu ou remontant (..)", async () => {
    const abs = await callRouter("PUT", "/config", { outputDir: "/etc/passwd" });
    expect(abs.status).toBe(400);
    expect(abs.body.code).toBe("IMAGES_OUTPUT_DIR_INVALID");
    const up = await callRouter("PUT", "/config", { outputDir: "../outside" });
    expect(up.status).toBe(400);
    expect(up.body.code).toBe("IMAGES_OUTPUT_DIR_INVALID");
  });

  it("clé vide → la clé existante est conservée (keep-if-absent)", async () => {
    await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188", apiKey: "comfy_keepme" });
    const res = await callRouter("PUT", "/config", { url: "http://127.0.0.1:8189", apiKey: "" });
    expect(res.status).toBe(200);
    expect(getImagesConfig().apiKey).toBe("comfy_keepme");
    expect(res.body.apiKeyPreview).toBe("••••epme");
  });

  it("enregistre délai et sous-dossier valides", async () => {
    const res = await callRouter("PUT", "/config", { timeoutMs: 600_000, outputDir: "assets/renders" });
    expect(res.status).toBe(200);
    expect(res.body.timeoutMs).toBe(600_000);
    expect(res.body.outputDir).toBe("assets/renders");
  });
});

// ── POST /api/images/test ──────────────────────────────────────────────────

describe("POST /api/images/test", () => {
  it("sans URL configurée → 400 IMAGES_URL_REQUIRED, aucun appel réseau", async () => {
    const fetchMock = stubFetch(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const res = await callRouter("POST", "/test", {});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_URL_REQUIRED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("succès : GET /system_stats avec Bearer, version + devices extraits", async () => {
    await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188", apiKey: "comfy_k1" });
    const fetchMock = stubFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        system: { comfyui_version: "0.3.40" },
        devices: [{ name: "cuda:0 NVIDIA" }],
      }),
    }));

    const res = await callRouter("POST", "/test", {});
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.version).toBe("0.3.40");
    expect(res.body.devices).toEqual(["cuda:0 NVIDIA"]);
    expect(typeof res.body.durationMs).toBe("number");

    const [url, init] = fetchMock.mock.calls[0] as any[];
    expect(url).toBe("http://127.0.0.1:8188/system_stats");
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe("Bearer comfy_k1");
  });

  it("sans clé : aucun en-tête Authorization", async () => {
    await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188" });
    const fetchMock = stubFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ system: { comfyui_version: "0.3.40" }, devices: [] }),
    }));
    const res = await callRouter("POST", "/test", {});
    expect(res.body.ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0] as any[];
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("utilise l'URL saisie (non enregistrée) du corps de la requête", async () => {
    const fetchMock = stubFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ system: { comfyui_version: "0.3.40" }, devices: [] }),
    }));
    const res = await callRouter("POST", "/test", { url: "http://10.0.0.9:8188" });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect((fetchMock.mock.calls[0] as any[])[0]).toBe("http://10.0.0.9:8188/system_stats");
    // Rien n'a été enregistré.
    expect(getImagesConfig().url).toBe("");
  });

  it("URL lien-local dans le corps → 400 IMAGES_URL_BLOCKED, aucun appel réseau", async () => {
    const fetchMock = stubFetch(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const res = await callRouter("POST", "/test", { url: "http://169.254.169.254" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_URL_BLOCKED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("HTTP non-OK → ok:false avec code IMAGES_TEST_HTTP_ERROR", async () => {
    await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188" });
    stubFetch(async () => ({ ok: false, status: 502, json: async () => ({}) }));
    const res = await callRouter("POST", "/test", {});
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe("IMAGES_TEST_HTTP_ERROR");
    expect(String(res.body.error)).toMatch(/HTTP 502/);
  });

  it("serveur injoignable → ok:false avec code IMAGES_TEST_UNREACHABLE (clé absente du message)", async () => {
    await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188", apiKey: "comfy_secret_zzz" });
    stubFetch(async () => {
      throw new TypeError("fetch failed");
    });
    const res = await callRouter("POST", "/test", {});
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe("IMAGES_TEST_UNREACHABLE");
    expect(JSON.stringify(res.body)).not.toContain("comfy_secret_zzz");
  });

  it("délai dépassé (AbortError) → ok:false avec code IMAGES_TEST_TIMEOUT", async () => {
    await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188" });
    stubFetch(async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    });
    const res = await callRouter("POST", "/test", {});
    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe("IMAGES_TEST_TIMEOUT");
  });

  it("réponse illisible → ok:false avec code IMAGES_TEST_BAD_RESPONSE", async () => {
    await callRouter("PUT", "/config", { url: "http://127.0.0.1:8188" });
    stubFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("not json");
      },
    }));
    const res = await callRouter("POST", "/test", {});
    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe("IMAGES_TEST_BAD_RESPONSE");
  });
});
