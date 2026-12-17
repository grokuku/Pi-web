/**
 * config.ts — Configuration du générateur d'images (serveur ComfyUI) de Pi-Web.
 *
 * Persistance : `.data/images-config.json` — même famille que
 * `libry-config.json` / `webclaw-config.json` / `tavily-config.json`.
 * Résolution `env ?? fichier ?? défaut` et RELECTURE À CHAQUE APPEL (aucun
 * cache) : le serveur cible, la clé, le délai et le sous-dossier de sortie
 * sont modifiables à chaud, sans redémarrage.
 *
 * Variables d'environnement (une variable VIDE est traitée comme absente) :
 *   IMAGES_URL         URL du serveur ComfyUI (ex. http://127.0.0.1:8188)
 *   IMAGES_API_KEY     clé facultative (envoyée en `Authorization: Bearer …`)
 *   IMAGES_TIMEOUT_MS  délai max d'une génération (ms)
 *   IMAGES_OUTPUT_DIR  sous-dossier du projet où sont écrites les images
 *
 * ⚠️ La clé n'est JAMAIS renvoyée en clair par l'API : `toPublicImagesConfig`
 * n'expose que `hasApiKey` + un aperçu masqué (même contrat que Libry/Webclaw).
 *
 * ⚠️ Validation d'URL : http/https seulement, garde anti-SSRF de
 * `utils/ssrf.ts` avec **privé + loopback AUTORISÉS** (un ComfyUI vit en local
 * ou sur le réseau Docker), **lien-local TOUJOURS bloqué** (169.254.169.254…).
 */

import { writeFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { validateHttpUrl } from "../utils/ssrf.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Même convention que utils/logger.ts et libry/client.ts : <racine projet>/.data
// — 3 niveaux depuis backend/dist/images (prod node) comme backend/src/images (dev tsx).
const DATA_DIR = path.join(__dirname, "..", "..", "..", ".data");
const IMAGES_CONFIG_FILE = path.join(DATA_DIR, "images-config.json");

/** Délai max d'une génération, par défaut (15 min). */
export const DEFAULT_IMAGES_TIMEOUT_MS = 900_000;
export const MIN_IMAGES_TIMEOUT_MS = 10_000;
export const MAX_IMAGES_TIMEOUT_MS = 3_600_000;
/** Sous-dossier (relatif à la racine du projet) où sont écrites les images. */
export const DEFAULT_IMAGES_OUTPUT_DIR = "assets/images";

export interface ImagesConfig {
  /** URL du serveur ComfyUI. Vide = générateur non configuré. */
  url: string;
  /** Clé facultative (Bearer). Jamais exposée en clair. */
  apiKey: string;
  /** Délai max par défaut d'une génération (ms). */
  timeoutMs: number;
  /** Sous-dossier de sortie, relatif à la racine du projet. */
  outputDir: string;
}

// ── Erreurs typées (messages ANGLAIS + code stable — doctrine docs/api-errors.md) ──

export type ImagesConfigErrorCode =
  | "IMAGES_URL_INVALID"
  | "IMAGES_URL_BLOCKED"
  | "IMAGES_URL_UNRESOLVABLE"
  | "IMAGES_URL_REQUIRED"
  | "IMAGES_TIMEOUT_INVALID"
  | "IMAGES_OUTPUT_DIR_INVALID";

export class ImagesConfigError extends Error {
  readonly code: ImagesConfigErrorCode;

  constructor(message: string, code: ImagesConfigErrorCode) {
    super(message);
    this.name = "ImagesConfigError";
    this.code = code;
  }
}

// ── Persistance ──

function ensureDataDir(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

/** Normalise une URL de base (retire les slashes de fin). */
export function trimBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Entier positif dans [min, max], sinon null. */
function normalizeTimeoutMs(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n)) return null;
  if (n < MIN_IMAGES_TIMEOUT_MS || n > MAX_IMAGES_TIMEOUT_MS) return null;
  return n;
}

// ── Validation (appelée par les routes AVANT écriture) ──

/**
 * Valide une URL de serveur ComfyUI : http/https uniquement, privé et loopback
 * autorisés (serveur local / Docker), lien-local TOUJOURS bloqué.
 * Retourne l'URL normalisée (sans slash final). Lève `ImagesConfigError`.
 */
export async function validateImagesUrl(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new ImagesConfigError("ComfyUI URL is required.", "IMAGES_URL_REQUIRED");
  }
  let normalized: string;
  try {
    normalized = await validateHttpUrl(trimmed, { allowPrivate: true, allowLoopback: true });
  } catch (e: any) {
    const msg = String(e?.message ?? "Invalid URL");
    if (msg.startsWith("Blocked")) {
      throw new ImagesConfigError(
        `Blocked link-local address (${msg}). Use a local or private address instead.`,
        "IMAGES_URL_BLOCKED",
      );
    }
    if (msg.startsWith("DNS resolution failed")) {
      throw new ImagesConfigError(
        `ComfyUI host cannot be resolved (${msg}).`,
        "IMAGES_URL_UNRESOLVABLE",
      );
    }
    throw new ImagesConfigError(
      `Invalid ComfyUI URL (${msg}). Only http/https URLs with a valid hostname are allowed.`,
      "IMAGES_URL_INVALID",
    );
  }
  return trimBaseUrl(normalized);
}

/** Valide le délai max (entier, borné). Retourne la valeur ou lève. */
export function validateImagesTimeoutMs(value: unknown): number {
  const n = normalizeTimeoutMs(value);
  if (n === null) {
    throw new ImagesConfigError(
      `timeoutMs must be an integer between ${MIN_IMAGES_TIMEOUT_MS} and ${MAX_IMAGES_TIMEOUT_MS}.`,
      "IMAGES_TIMEOUT_INVALID",
    );
  }
  return n;
}

/**
 * Valide le sous-dossier de sortie : relatif, sans `..`, sans chemin absolu,
 * sans caractère de contrôle. Retourne la valeur normalisée (sans slash final).
 */
export function validateImagesOutputDir(value: unknown): string {
  if (typeof value !== "string") {
    throw new ImagesConfigError(
      "outputDir must be a non-empty relative folder path.",
      "IMAGES_OUTPUT_DIR_INVALID",
    );
  }
  const raw = value.trim().replace(/\\/g, "/");
  const segments = raw.split("/").filter((s) => s.length > 0 && s !== ".");
  const invalid =
    raw.length === 0 ||
    raw.startsWith("/") ||
    /^[a-zA-Z]:/.test(raw) ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f]/.test(raw) ||
    segments.length === 0 ||
    segments.some((s) => s === "..");
  if (invalid) {
    throw new ImagesConfigError(
      "outputDir must be a relative folder path inside the project, without '..'.",
      "IMAGES_OUTPUT_DIR_INVALID",
    );
  }
  return segments.join("/");
}

// ── Lecture / écriture ──

/**
 * Configuration du générateur d'images — priorité `env ?? fichier ?? défaut`.
 * Relit le fichier à CHAQUE appel (pas de cache) : modifiable à chaud.
 */
export function getImagesConfig(): ImagesConfig {
  let fileUrl = "";
  let fileKey = "";
  let fileTimeout: number | null = null;
  let fileOutputDir = "";

  try {
    ensureDataDir();
    if (existsSync(IMAGES_CONFIG_FILE)) {
      const data = JSON.parse(readFileSync(IMAGES_CONFIG_FILE, "utf-8"));
      fileUrl = typeof data.url === "string" ? data.url : "";
      fileKey = typeof data.apiKey === "string" ? data.apiKey : "";
      fileTimeout = normalizeTimeoutMs(data.timeoutMs);
      fileOutputDir = typeof data.outputDir === "string" ? data.outputDir : "";
    }
  } catch (e) {
    console.error("[images] Failed to load config:", e);
  }

  // env ?? fichier ?? défaut (une variable d'env VIDE est traitée comme absente).
  const envUrl = trimBaseUrl(process.env.IMAGES_URL || "");
  const envKey = process.env.IMAGES_API_KEY || "";
  const envTimeout = normalizeTimeoutMs(process.env.IMAGES_TIMEOUT_MS || undefined);
  const envOutputDir = (process.env.IMAGES_OUTPUT_DIR || "").trim().replace(/\/+$/, "");

  return {
    url: envUrl || trimBaseUrl(fileUrl),
    apiKey: envKey || fileKey,
    timeoutMs: envTimeout ?? fileTimeout ?? DEFAULT_IMAGES_TIMEOUT_MS,
    outputDir: envOutputDir || fileOutputDir || DEFAULT_IMAGES_OUTPUT_DIR,
  };
}

/**
 * Écrit la configuration (keep-if-absent : un champ absent ou vide conserve la
 * valeur courante — même contrat que setLibryConfig / setWebclawConfig).
 */
export function setImagesConfig(config: Partial<ImagesConfig>): ImagesConfig {
  ensureDataDir();
  const current = getImagesConfig();
  const next: ImagesConfig = {
    url: config.url ? trimBaseUrl(config.url) : current.url,
    apiKey: config.apiKey ? config.apiKey : current.apiKey,
    timeoutMs: normalizeTimeoutMs(config.timeoutMs) ?? current.timeoutMs,
    outputDir: config.outputDir ? config.outputDir : current.outputDir,
  };
  writeFileSync(IMAGES_CONFIG_FILE, JSON.stringify(next, null, 2));
  return next;
}

// ── Vue publique (API de réglages) — la clé n'est JAMAIS renvoyée en clair ──

export interface PublicImagesConfig {
  url: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  timeoutMs: number;
  outputDir: string;
  /** true = la valeur EFFECTIVE vient de l'environnement (env non vide prime). */
  urlFromEnv: boolean;
  apiKeyFromEnv: boolean;
  timeoutFromEnv: boolean;
  outputDirFromEnv: boolean;
}

export function toPublicImagesConfig(config: ImagesConfig): PublicImagesConfig {
  return {
    url: config.url,
    hasApiKey: !!config.apiKey,
    apiKeyPreview: config.apiKey ? `••••${config.apiKey.slice(-4)}` : "",
    timeoutMs: config.timeoutMs,
    outputDir: config.outputDir,
    // Même sémantique que getImagesConfig : une variable d'env VIDE est absente.
    urlFromEnv: !!(process.env.IMAGES_URL || ""),
    apiKeyFromEnv: !!(process.env.IMAGES_API_KEY || ""),
    timeoutFromEnv: normalizeTimeoutMs(process.env.IMAGES_TIMEOUT_MS || undefined) !== null,
    outputDirFromEnv: !!(process.env.IMAGES_OUTPUT_DIR || "").trim(),
  };
}
