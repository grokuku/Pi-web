/**
 * Tests de la config du générateur d'images (backend/src/images/config.ts).
 *
 * - `fs` mocké en mémoire : AUCUN fichier réel (`.data/images-config.json`)
 *   n'est touché sur le disque.
 * - Aucun appel réseau : la validation d'URL ne résout que des IP littérales.
 *
 * Objectifs : résolution `env ?? fichier ?? défaut`, relecture à chaud, clé
 * jamais exposée en clair, validation d'URL (http/https, privé+loopback
 * autorisés, lien-local bloqué), délai et sous-dossier bornés.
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

import {
  DEFAULT_IMAGES_OUTPUT_DIR,
  DEFAULT_IMAGES_TIMEOUT_MS,
  MAX_IMAGES_TIMEOUT_MS,
  MIN_IMAGES_TIMEOUT_MS,
  ImagesConfigError,
  getImagesConfig,
  setImagesConfig,
  toPublicImagesConfig,
  validateImagesOutputDir,
  validateImagesTimeoutMs,
  validateImagesUrl,
} from "./config.js";

const ENV_KEYS = [
  "IMAGES_URL",
  "IMAGES_API_KEY",
  "IMAGES_TIMEOUT_MS",
  "IMAGES_OUTPUT_DIR",
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  fsState.files = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

// ── Résolution de la config ──

describe("getImagesConfig — priorité env ?? fichier ?? défaut", () => {
  it("sans env ni fichier : url vide, clé vide, délai 15 min, dossier assets/images", () => {
    expect(getImagesConfig()).toEqual({
      url: "",
      apiKey: "",
      timeoutMs: DEFAULT_IMAGES_TIMEOUT_MS,
      outputDir: DEFAULT_IMAGES_OUTPUT_DIR,
    });
    expect(DEFAULT_IMAGES_TIMEOUT_MS).toBe(900_000);
    expect(DEFAULT_IMAGES_OUTPUT_DIR).toBe("assets/images");
  });

  it("le fichier prime le défaut", () => {
    setImagesConfig({
      url: "http://127.0.0.1:8188",
      apiKey: "comfy_file_key",
      timeoutMs: 600_000,
      outputDir: "assets/renders",
    });
    expect(getImagesConfig()).toEqual({
      url: "http://127.0.0.1:8188",
      apiKey: "comfy_file_key",
      timeoutMs: 600_000,
      outputDir: "assets/renders",
    });
  });

  it("l'env prime le fichier", () => {
    setImagesConfig({ url: "http://10.0.0.5:8188", apiKey: "comfy_file_key", timeoutMs: 600_000 });
    process.env.IMAGES_URL = "http://127.0.0.1:9999";
    process.env.IMAGES_API_KEY = "comfy_env_key";
    process.env.IMAGES_TIMEOUT_MS = "120000";
    process.env.IMAGES_OUTPUT_DIR = "media/img";
    const config = getImagesConfig();
    expect(config.url).toBe("http://127.0.0.1:9999");
    expect(config.apiKey).toBe("comfy_env_key");
    expect(config.timeoutMs).toBe(120_000);
    expect(config.outputDir).toBe("media/img");
  });

  it("une variable d'env VIDE est traitée comme absente (retombe sur le fichier)", () => {
    setImagesConfig({ url: "http://127.0.0.1:8188", timeoutMs: 600_000 });
    process.env.IMAGES_URL = "";
    process.env.IMAGES_TIMEOUT_MS = "";
    const config = getImagesConfig();
    expect(config.url).toBe("http://127.0.0.1:8188");
    expect(config.timeoutMs).toBe(600_000);
  });

  it("est relue à chaud (aucun cache) : une écriture est visible à l'appel suivant", () => {
    expect(getImagesConfig().url).toBe("");
    setImagesConfig({ url: "http://127.0.0.1:8188" });
    expect(getImagesConfig().url).toBe("http://127.0.0.1:8188");
    setImagesConfig({ url: "http://10.1.2.3:8188" });
    expect(getImagesConfig().url).toBe("http://10.1.2.3:8188");
  });

  it("un fichier corrompu retombe sur les défauts sans lever", () => {
    // Le chemin exact dépend de l'emplacement du module : on écrit via le
    // setter puis on casse le contenu du SEUL fichier écrit.
    setImagesConfig({ url: "http://127.0.0.1:8188", apiKey: "comfy_k" });
    const file = Object.keys(fsState.files).find((p) => p.endsWith("images-config.json"));
    expect(file).toBeTruthy();
    fsState.files[file!] = "{ pas du json";
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(getImagesConfig()).toEqual({
      url: "",
      apiKey: "",
      timeoutMs: DEFAULT_IMAGES_TIMEOUT_MS,
      outputDir: DEFAULT_IMAGES_OUTPUT_DIR,
    });
    spy.mockRestore();
  });
});

describe("setImagesConfig — keep-if-absent", () => {
  it("un champ absent/vide conserve la valeur courante", () => {
    setImagesConfig({
      url: "http://127.0.0.1:8188",
      apiKey: "comfy_keepme",
      timeoutMs: 300_000,
      outputDir: "assets/renders",
    });
    setImagesConfig({ url: "http://10.0.0.7:8188" });
    expect(getImagesConfig()).toEqual({
      url: "http://10.0.0.7:8188",
      apiKey: "comfy_keepme",
      timeoutMs: 300_000,
      outputDir: "assets/renders",
    });
    // Clé vide : conservée.
    setImagesConfig({ apiKey: "" });
    expect(getImagesConfig().apiKey).toBe("comfy_keepme");
  });

  it("retire le slash final de l'URL enregistrée", () => {
    setImagesConfig({ url: "http://127.0.0.1:8188/" });
    expect(getImagesConfig().url).toBe("http://127.0.0.1:8188");
  });
});

// ── Vue publique : la clé n'est jamais renvoyée en clair ──

describe("toPublicImagesConfig", () => {
  it("n'expose que hasApiKey + un aperçu, jamais la clé", () => {
    const view = toPublicImagesConfig({
      url: "http://127.0.0.1:8188",
      apiKey: "comfy_secret_abcd",
      timeoutMs: 600_000,
      outputDir: "assets/images",
    });
    expect(view).toEqual({
      url: "http://127.0.0.1:8188",
      hasApiKey: true,
      apiKeyPreview: "••••abcd",
      timeoutMs: 600_000,
      outputDir: "assets/images",
      urlFromEnv: false,
      apiKeyFromEnv: false,
      timeoutFromEnv: false,
      outputDirFromEnv: false,
    });
    expect(JSON.stringify(view)).not.toContain("comfy_secret_abcd");
  });

  it("clé vide : hasApiKey false, aperçu vide", () => {
    const view = toPublicImagesConfig({
      url: "",
      apiKey: "",
      timeoutMs: DEFAULT_IMAGES_TIMEOUT_MS,
      outputDir: DEFAULT_IMAGES_OUTPUT_DIR,
    });
    expect(view.hasApiKey).toBe(false);
    expect(view.apiKeyPreview).toBe("");
  });

  it("signale les valeurs pilotées par l'environnement (env NON VIDE uniquement)", () => {
    process.env.IMAGES_URL = "http://127.0.0.1:8188";
    process.env.IMAGES_API_KEY = "comfy_env_key";
    process.env.IMAGES_TIMEOUT_MS = "120000";
    process.env.IMAGES_OUTPUT_DIR = "media/img";
    const view = toPublicImagesConfig(getImagesConfig());
    expect(view.urlFromEnv).toBe(true);
    expect(view.apiKeyFromEnv).toBe(true);
    expect(view.timeoutFromEnv).toBe(true);
    expect(view.outputDirFromEnv).toBe(true);
    // La clé d'env n'est jamais exposée pour autant : aperçu masqué seulement.
    expect(JSON.stringify(view)).not.toContain("comfy_env_key");

    // Env vide = absente → pas « géré par l'environnement ».
    process.env.IMAGES_URL = "";
    process.env.IMAGES_API_KEY = "";
    process.env.IMAGES_TIMEOUT_MS = "";
    process.env.IMAGES_OUTPUT_DIR = "";
    const view2 = toPublicImagesConfig(getImagesConfig());
    expect(view2.urlFromEnv).toBe(false);
    expect(view2.apiKeyFromEnv).toBe(false);
    expect(view2.timeoutFromEnv).toBe(false);
    expect(view2.outputDirFromEnv).toBe(false);
  });
});

// ── Validation d'URL (anti-SSRF) ──

describe("validateImagesUrl — http/https, privé+loopback autorisés, lien-local bloqué", () => {
  it("accepte une IP loopback (ComfyUI local) et retire le slash final", async () => {
    expect(await validateImagesUrl("http://127.0.0.1:8188/")).toBe("http://127.0.0.1:8188");
    expect(await validateImagesUrl("http://localhost:8188")).toContain("http://localhost:8188");
  });

  it("accepte une IP privée (ComfyUI sur le réseau Docker/LAN)", async () => {
    expect(await validateImagesUrl("http://10.1.2.3:8188")).toBe("http://10.1.2.3:8188");
    expect(await validateImagesUrl("https://192.168.1.40:8188")).toBe("https://192.168.1.40:8188");
  });

  it("BLOQUE toujours le lien-local (169.254.169.254 — métadonnées cloud)", async () => {
    await expect(validateImagesUrl("http://169.254.169.254/latest/meta-data")).rejects.toMatchObject({
      name: "ImagesConfigError",
      code: "IMAGES_URL_BLOCKED",
    });
  });

  it("refuse un protocole non http/https", async () => {
    await expect(validateImagesUrl("ftp://127.0.0.1:8188")).rejects.toMatchObject({
      code: "IMAGES_URL_INVALID",
    });
  });

  it("refuse une URL illisible", async () => {
    await expect(validateImagesUrl("pas une url")).rejects.toMatchObject({
      code: "IMAGES_URL_INVALID",
    });
  });

  it("refuse une URL vide", async () => {
    await expect(validateImagesUrl("   ")).rejects.toBeInstanceOf(ImagesConfigError);
    await expect(validateImagesUrl("   ")).rejects.toMatchObject({ code: "IMAGES_URL_REQUIRED" });
  });
});

// ── Validation du délai et du sous-dossier ──

describe("validateImagesTimeoutMs", () => {
  it("accepte un entier dans les bornes (nombre ou chaîne)", () => {
    expect(validateImagesTimeoutMs(600_000)).toBe(600_000);
    expect(validateImagesTimeoutMs("120000")).toBe(120_000);
    expect(validateImagesTimeoutMs(MIN_IMAGES_TIMEOUT_MS)).toBe(MIN_IMAGES_TIMEOUT_MS);
    expect(validateImagesTimeoutMs(MAX_IMAGES_TIMEOUT_MS)).toBe(MAX_IMAGES_TIMEOUT_MS);
  });

  it("refuse hors bornes, non entier, ou vide", () => {
    for (const bad of [0, MIN_IMAGES_TIMEOUT_MS - 1, MAX_IMAGES_TIMEOUT_MS + 1, 1500.5, "abc", null, undefined]) {
      expect(() => validateImagesTimeoutMs(bad)).toThrow(ImagesConfigError);
    }
    expect(() => validateImagesTimeoutMs(1)).toThrowError(/timeoutMs must be an integer/);
  });
});

describe("validateImagesOutputDir", () => {
  it("accepte un sous-dossier relatif et normalise les séparateurs", () => {
    expect(validateImagesOutputDir("assets/images")).toBe("assets/images");
    expect(validateImagesOutputDir("  assets\\renders/ ")).toBe("assets/renders");
    expect(validateImagesOutputDir("./assets/images/")).toBe("assets/images");
  });

  it("refuse chemin absolu, remontée `..`, vide ou non-chaîne", () => {
    for (const bad of ["/etc/passwd", "../outside", "assets/../../etc", "", "   ", 42, null]) {
      expect(() => validateImagesOutputDir(bad)).toThrow(ImagesConfigError);
    }
    expect(() => validateImagesOutputDir("../x")).toThrowError(/relative folder path/);
  });
});
