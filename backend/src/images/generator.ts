/**
 * generator.ts — Pipeline complet de génération d'image dans Pi-Web (lot 4).
 *
 * Enchaînement (aucune interface, aucun outil ici — c'est le lot 5 qui expose) :
 *   1. lecture et validation des paramètres (prompt, négatif, dimensions/ratio,
 *      seed, modèle) ;
 *   2. SUBSTITUTION des étiquettes `PIWEB_*` dans le graphe du workflow
 *      (`applyWorkflowValues`), sur une COPIE — le graphe stocké n'est jamais
 *      modifié ;
 *   3. connexion au serveur ComfyUI : config RELUE à chaque génération
 *      (`getImagesConfig`) puis URL passée par la garde anti-SSRF
 *      (`resolveComfyConnection`) ;
 *   4. `POST /prompt` → `prompt_id` ;
 *   5. SUIVI : sondage borné de `GET /history/{id}` (délai court par requête)
 *      avec l'état du serveur (`GET /queue`) pour ne couper que ce qui est
 *      vraiment mort (disparition de la file + grâce) et un plafond de sécurité
 *      de génération = `config.timeoutMs` (15 min par défaut) ;
 *   6. `GET /view` sur la sortie du nœud `PIWEB_OUTPUT` (jamais un autre nœud) ;
 *   7. écriture du PNG DANS LE PROJET :
 *        `<racine du projet>/<outputDir>/<nom-nettoyé>-<AAAAMMJJ-HHMMSS>.png`
 *      (dossier créé si besoin, nom borné, collisions évitées, chemin vérifié
 *      réellement sous la racine du projet) — le chemin rendu est RELATIF au
 *      projet (séparateurs « / »).
 *
 * ⚠️ Erreurs : texte ANGLAIS + `code` stable par cas (doctrine
 * docs/api-errors.md). Les codes du protocole viennent de `comfy-client.ts`
 * (`ImagesComfyError`), les codes de paramètres/écriture de ce module
 * (`ImagesGeneratorError`).
 *
 * ⚠️ Aucune purge automatique : les images s'accumulent dans le dépôt du
 * projet (décision utilisateur). Aucune écriture hors du projet n'est possible.
 */

import { randomInt } from "node:crypto";
import { mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  getImagesConfig,
  validateImagesOutputDir,
  type ImagesConfig,
} from "./config.js";
import {
  ComfyHttpClient,
  DEFAULT_COMFY_JOB_GRACE_MS,
  DEFAULT_COMFY_POLL_INTERVAL_MS,
  ImagesComfyError,
  findImageRefForNode,
  parseHistoryEntry,
  resolveComfyConnection,
  type ComfyConnection,
  type ComfyJobState,
} from "./comfy-client.js";
import type { ImagesWorkflowEntry, PiwebNodeLabel, WorkflowLabels } from "./workflows.js";
import { logger } from "../utils/logger.js";

// ── Bornes ──────────────────────────────────────────────────────────────────

/** Dimensions par défaut quand aucune n'est fournie (comme Yuki). */
export const DEFAULT_IMAGE_WIDTH = 1024;
export const DEFAULT_IMAGE_HEIGHT = 1024;
/** Bornes d'un côté d'image (latents SD/Flux : multiple de 16, 64 … 4096). */
export const MIN_IMAGE_SIDE = 64;
export const MAX_IMAGE_SIDE = 4_096;
/** Alignement des côtés déduits d'un ratio (exigence des latents SD/Flux). */
const SIDE_MULTIPLE = 16;
/** Longueur maximale du prompt (REFUS au-delà, jamais de troncature silencieuse). */
export const MAX_IMAGES_PROMPT_CHARS = 4_000;
/** Longueur maximale du prompt négatif. */
export const MAX_IMAGES_NEGATIVE_CHARS = 2_000;
/** Longueur maximale d'un nom de modèle. */
export const MAX_IMAGES_MODEL_CHARS = 200;
/** Longueur maximale du nom de workflow nettoyé dans le nom de fichier. */
export const MAX_IMAGE_SLUG_CHARS = 48;
/** Nombre d'essais de nommage avant d'abandonner (collisions). */
const MAX_NAME_ATTEMPTS = 100;
/** Échecs CONSÉCUTIFS de surveillance tolérés avant d'abandonner. */
export const MAX_MONITOR_FAILURES = 3;

// ── Erreurs typées (texte ANGLAIS + code stable) ────────────────────────────

export type ImagesGeneratorErrorCode =
  | "IMAGES_PROMPT_REQUIRED"
  | "IMAGES_PROMPT_TOO_LONG"
  | "IMAGES_NEGATIVE_TOO_LONG"
  | "IMAGES_MODEL_INVALID"
  | "IMAGES_SIZE_INVALID"
  | "IMAGES_RATIO_INVALID"
  | "IMAGES_SEED_INVALID"
  | "IMAGES_WORKFLOW_LABEL_MISSING"
  | "IMAGES_WORKFLOW_NODE_MISSING"
  | "IMAGES_PROJECT_ROOT_INVALID"
  | "IMAGES_OUTPUT_DIR_INVALID"
  | "IMAGES_IMAGE_PATH_ESCAPE"
  | "IMAGES_IMAGE_WRITE_FAILED";

export class ImagesGeneratorError extends Error {
  override readonly name = "ImagesGeneratorError";
  readonly code: ImagesGeneratorErrorCode;

  constructor(code: ImagesGeneratorErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

// ── Aides pures ─────────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cutText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let cut = limit;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/**
 * Dimensions réelles d'un PNG (en-tête IHDR), `undefined` pour un autre format :
 * on n'INVENTE jamais une taille.
 */
export function pngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.byteLength < 24) return undefined;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width <= 0 || height <= 0) return undefined;
  return { width, height };
}

// ── Paramètres ──────────────────────────────────────────────────────────────

/** Prompt : obligatoire, borné (REFUS au-delà, jamais de coupe silencieuse). */
export function normalizeGeneratePrompt(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ImagesGeneratorError(
      "IMAGES_PROMPT_REQUIRED",
      "The prompt is required: describe what the image must show.",
    );
  }
  const prompt = raw.trim();
  if (prompt === "") {
    throw new ImagesGeneratorError(
      "IMAGES_PROMPT_REQUIRED",
      "The prompt is required: describe what the image must show.",
    );
  }
  if (prompt.length > MAX_IMAGES_PROMPT_CHARS) {
    throw new ImagesGeneratorError(
      "IMAGES_PROMPT_TOO_LONG",
      `The prompt is ${prompt.length} characters: the limit is ${MAX_IMAGES_PROMPT_CHARS}. Shorten it and try again (nothing is truncated silently).`,
    );
  }
  return prompt;
}

/** Prompt négatif (facultatif) : borné. `undefined` si absent ou vide. */
export function normalizeGenerateNegative(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new ImagesGeneratorError(
      "IMAGES_NEGATIVE_TOO_LONG",
      "The negative prompt must be text.",
    );
  }
  const negative = raw.trim();
  if (negative === "") return undefined;
  if (negative.length > MAX_IMAGES_NEGATIVE_CHARS) {
    throw new ImagesGeneratorError(
      "IMAGES_NEGATIVE_TOO_LONG",
      `The negative prompt is ${negative.length} characters: the limit is ${MAX_IMAGES_NEGATIVE_CHARS}. Shorten it and try again.`,
    );
  }
  return negative;
}

/** Modèle / checkpoint (facultatif) : borné. `undefined` si absent ou vide. */
export function normalizeGenerateModel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new ImagesGeneratorError(
      "IMAGES_MODEL_INVALID",
      "The model name must be text (the checkpoint name expected by the workflow).",
    );
  }
  const model = raw.trim();
  if (model === "") return undefined;
  if (model.length > MAX_IMAGES_MODEL_CHARS) {
    throw new ImagesGeneratorError(
      "IMAGES_MODEL_INVALID",
      `The model name is too long (${model.length} characters, maximum ${MAX_IMAGES_MODEL_CHARS}).`,
    );
  }
  return model;
}

/** Côté d'image fourni : entier dans [MIN, MAX], sinon refus explicite. */
function sideOrThrow(raw: unknown, field: string, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new ImagesGeneratorError(
      "IMAGES_SIZE_INVALID",
      `${field} must be an integer between ${MIN_IMAGE_SIDE} and ${MAX_IMAGE_SIDE}.`,
    );
  }
  if (value < MIN_IMAGE_SIDE || value > MAX_IMAGE_SIDE) {
    throw new ImagesGeneratorError(
      "IMAGES_SIZE_INVALID",
      `${field} must be between ${MIN_IMAGE_SIDE} and ${MAX_IMAGE_SIDE} pixels (got ${value}).`,
    );
  }
  return value;
}

/** Arrondit au multiple de 16 le plus proche, dans les bornes. */
function snapSide(value: number): number {
  const snapped = Math.round(value / SIDE_MULTIPLE) * SIDE_MULTIPLE;
  return Math.max(MIN_IMAGE_SIDE, Math.min(MAX_IMAGE_SIDE, snapped));
}

/** Ratio demandé (« 16:9 », « 9:16 », « 4:3 »…) ou `undefined` s'il est vide. */
export function parseRatio(raw: unknown): { width: number; height: number } | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new ImagesGeneratorError(
      "IMAGES_RATIO_INVALID",
      'The ratio must be text in the form "16:9".',
    );
  }
  const text = raw.trim();
  if (text === "") return undefined;
  const match = /^(\d{1,4})\s*[:/xX]\s*(\d{1,4})$/.exec(text);
  if (!match) {
    throw new ImagesGeneratorError(
      "IMAGES_RATIO_INVALID",
      `Invalid ratio "${cutText(text, 20)}": expected "width:height" (for example 16:9).`,
    );
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new ImagesGeneratorError(
      "IMAGES_RATIO_INVALID",
      `Invalid ratio "${cutText(text, 20)}": both sides must be positive integers.`,
    );
  }
  const aspect = width / height;
  if (aspect < 0.1 || aspect > 10) {
    throw new ImagesGeneratorError(
      "IMAGES_RATIO_INVALID",
      `Invalid ratio "${cutText(text, 20)}": the shape is too extreme for an image.`,
    );
  }
  return { width, height };
}

/**
 * Dimensions retenues : un RATIO demandé prime sur le couple fixe et conserve
 * le budget de pixels (comme Yuki) ; sans ratio, valeurs fournies sinon
 * 1024×1024. Un ratio ou une dimension illisible est REFUSÉ, jamais remplacé
 * en silence par un carré.
 */
export function resolveImageSize(input: {
  width?: unknown;
  height?: unknown;
  ratio?: unknown;
}): { width: number; height: number } {
  const base = {
    width: sideOrThrow(input.width, "width", DEFAULT_IMAGE_WIDTH),
    height: sideOrThrow(input.height, "height", DEFAULT_IMAGE_HEIGHT),
  };
  const ratio = parseRatio(input.ratio);
  if (!ratio) return base;
  const area = Math.max(1, base.width * base.height);
  const aspect = ratio.width / ratio.height;
  const width = snapSide(Math.sqrt(area * aspect));
  const height = snapSide(Math.sqrt(area / aspect));
  return { width, height };
}

/** Graine fournie : entier positif sûr, sinon refus explicite. */
function seedOrThrow(raw: unknown, randomSeed: () => number): number {
  if (raw === undefined || raw === null) return randomSeed();
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new ImagesGeneratorError(
      "IMAGES_SEED_INVALID",
      "seed must be a non-negative integer.",
    );
  }
  return value;
}

// ── Substitution des étiquettes ─────────────────────────────────────────────

export interface WorkflowInjectionValues {
  prompt: string;
  negative?: string;
  width?: number;
  height?: number;
  seed?: number;
  model?: string;
}

/** Une valeur réellement écrite dans le graphe (preuve vérifiable). */
export interface WorkflowInjection {
  label: PiwebNodeLabel;
  nodeId: string;
  field: string;
  value: string | number;
}

/**
 * Écrit les valeurs dans une COPIE du graphe, selon les étiquettes `PIWEB_*`.
 *
 * ⚠️ La valeur atterrit dans `inputs[field]` du nœud étiqueté — `field` est le
 * champ d'accueil résolu à l'import par `workflows.ts` (`text`/`prompt` pour le
 * prompt, `width`, `height`, `seed`/`noise_seed`, `ckpt_name`/`model`…), exactement
 * comme `applyYukiValues` chez Yuki. Une étiquette ABSENTE n'écrit rien (la
 * valeur est ignorée) ; une étiquette qui désigne un nœud absent du graphe ou
 * un nœud sans champ prévu est un REFUS explicite.
 */
export function applyWorkflowValues(
  workflow: Record<string, unknown>,
  labels: WorkflowLabels,
  values: WorkflowInjectionValues,
): { workflow: Record<string, unknown>; injected: WorkflowInjection[] } {
  const clone = JSON.parse(JSON.stringify(workflow)) as Record<string, unknown>;
  const injected: WorkflowInjection[] = [];

  const write = (label: PiwebNodeLabel, value: string | number | undefined): void => {
    if (value === undefined) return;
    const ref = labels[label];
    if (!ref) return;
    const field = ref.field;
    if (field === undefined) {
      throw new ImagesGeneratorError(
        "IMAGES_WORKFLOW_NODE_MISSING",
        `The label "${label}" (node ${ref.nodeId}) designates no writable field.`,
      );
    }
    const node = clone[ref.nodeId];
    if (!isPlainObject(node) || !isPlainObject(node.inputs)) {
      throw new ImagesGeneratorError(
        "IMAGES_WORKFLOW_NODE_MISSING",
        `The node for label "${label}" (id ${ref.nodeId}) is missing from the workflow graph.`,
      );
    }
    node.inputs[field] = value;
    injected.push({ label, nodeId: ref.nodeId, field, value });
  };

  write("PIWEB_PROMPT", values.prompt);
  write("PIWEB_NEGATIVE", values.negative);
  write("PIWEB_WIDTH", values.width);
  write("PIWEB_HEIGHT", values.height);
  write("PIWEB_SEED", values.seed);
  write("PIWEB_MODEL", values.model);
  return { workflow: clone, injected };
}

// ── Nommage du fichier ──────────────────────────────────────────────────────

/**
 * Nom de workflow NETTOYÉ pour un nom de fichier : accents retirés, minuscules,
 * tout caractère hors `[a-z0-9]` remplacé par « - », tirets réduits et coupés,
 * longueur bornée. Jamais de « .. », de séparateur ni de caractère de contrôle ;
 * « image » si le résultat est vide.
 */
export function imageFileSlug(workflowName: string): string {
  const folded = String(workflowName ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const slug = folded.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const bounded = cutText(slug, MAX_IMAGE_SLUG_CHARS).replace(/-+$/g, "");
  return bounded === "" ? "image" : bounded;
}

/** Horodatage `AAAAMMJJ-HHMMSS` (heure locale du serveur). */
export function imageFileTimestamp(atMs: number): string {
  const date = new Date(atMs);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/** Vrai si `candidate` est `root` lui-même ou se trouve strictement dessous. */
function isInsideRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/** Racine réelle du projet (doit exister et être un dossier). */
function projectRootReal(projectRoot: string): string {
  let real: string;
  try {
    real = realpathSync(path.resolve(projectRoot));
    if (!statSync(real).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new ImagesGeneratorError(
      "IMAGES_PROJECT_ROOT_INVALID",
      `The project folder "${projectRoot}" does not exist or is not a readable directory: the image cannot be saved.`,
    );
  }
  return real;
}

export interface SavedImageFile {
  /** Chemin RELATIF à la racine du projet, séparateurs « / ». */
  relativePath: string;
  /** Nom du fichier (base + extension). */
  name: string;
  /** Chemin absolu RÉEL (sous la racine du projet). */
  absolutePath: string;
}

/**
 * Écrit l'image SOUS la racine du projet :
 * `<racine>/<outputDir>/<baseName>.png` (dossier créé si besoin, suffixe `-2`,
 * `-3`… en cas de collision, jamais d'écrasement).
 *
 * ⚠️ Le chemin est vérifié LEXICALEMENT puis RÉELLEMENT (`realpathSync`, donc
 * liens symboliques résolus) : une sortie qui pointerait hors du projet est
 * refusée (`IMAGES_IMAGE_PATH_ESCAPE`), jamais écrite.
 */
export function saveImageIntoProject(
  projectRoot: string,
  outputDir: string,
  baseName: string,
  bytes: Uint8Array,
): SavedImageFile {
  const rootReal = projectRootReal(projectRoot);

  let safeDir: string;
  try {
    safeDir = validateImagesOutputDir(outputDir);
  } catch (error) {
    // Message déjà en anglais dans config.ts (« outputDir must be … »).
    throw new ImagesGeneratorError("IMAGES_OUTPUT_DIR_INVALID", messageOf(error));
  }

  const targetDir = path.resolve(rootReal, safeDir);
  if (!isInsideRoot(rootReal, targetDir)) {
    throw new ImagesGeneratorError(
      "IMAGES_IMAGE_PATH_ESCAPE",
      `The output folder "${outputDir}" resolves outside the project folder: refusing to write.`,
    );
  }
  try {
    mkdirSync(targetDir, { recursive: true });
  } catch (error) {
    throw new ImagesGeneratorError(
      "IMAGES_IMAGE_WRITE_FAILED",
      `Could not create the output folder "${outputDir}" (${messageOf(error)}).`,
    );
  }

  // ⚠️ Vérification RÉELLE : un lien symbolique dans le projet peut pointer ailleurs.
  let dirReal: string;
  try {
    dirReal = realpathSync(targetDir);
  } catch (error) {
    throw new ImagesGeneratorError(
      "IMAGES_IMAGE_WRITE_FAILED",
      `Could not resolve the output folder "${outputDir}" (${messageOf(error)}).`,
    );
  }
  if (!isInsideRoot(rootReal, dirReal)) {
    throw new ImagesGeneratorError(
      "IMAGES_IMAGE_PATH_ESCAPE",
      `The output folder "${outputDir}" points outside the project folder through a symbolic link: refusing to write.`,
    );
  }

  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    const name = `${baseName}${attempt === 1 ? "" : `-${attempt}`}.png`;
    const absolutePath = path.join(dirReal, name);
    if (!isInsideRoot(dirReal, absolutePath)) {
      throw new ImagesGeneratorError(
        "IMAGES_IMAGE_PATH_ESCAPE",
        `The image file name "${name}" resolves outside the project folder: refusing to write.`,
      );
    }
    try {
      // `wx` : échec si le fichier existe déjà (jamais d'écrasement).
      writeFileSync(absolutePath, bytes, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") continue;
      throw new ImagesGeneratorError(
        "IMAGES_IMAGE_WRITE_FAILED",
        `Could not write the image file "${name}" (${messageOf(error)}).`,
      );
    }
    const relativePath = path.relative(rootReal, absolutePath).split(path.sep).join("/");
    return { relativePath, name, absolutePath };
  }
  throw new ImagesGeneratorError(
    "IMAGES_IMAGE_WRITE_FAILED",
    `Could not find a free file name for "${baseName}.png" after ${MAX_NAME_ATTEMPTS} attempts.`,
  );
}

// ── Attente bornée ──────────────────────────────────────────────────────────

/** Pause annulable (jamais un `setTimeout` orphelin). */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ImagesComfyError("IMAGES_COMFY_CANCELLED", "Image request was cancelled."));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ImagesComfyError("IMAGES_COMFY_CANCELLED", "Image request was cancelled."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Durée lisible (jamais « 900000 ms » dans un message). */
function durationText(ms: number): string {
  const value = Math.max(0, Math.round(ms));
  if (value < 1_000) return `${value} ms`;
  if (value < 60_000) return `${Math.round(value / 1_000)} s`;
  return `${Math.round((value / 60_000) * 10) / 10} min`;
}

/**
 * Un échec de SURVEILLANCE est-il passager ?
 * Une erreur passagère (serveur injoignable, requête expirée) est retentée
 * `maxMonitorFailures` fois CONSÉCUTIVES ; au-delà, l'erreur RÉELLE est
 * remontée. Une annulation n'est JAMAIS retentée.
 */
function tolerateMonitorFailure(
  error: unknown,
  failures: number,
  max: number,
  promptId: string,
): number {
  if (error instanceof ImagesComfyError && error.code === "IMAGES_COMFY_CANCELLED") throw error;
  const transient =
    !(error instanceof ImagesComfyError) ||
    error.code === "IMAGES_COMFY_UNREACHABLE" ||
    error.code === "IMAGES_COMFY_TIMEOUT";
  const next = failures + 1;
  if (!transient || next >= max) throw error;
  logger.warn("images-generator", "échec de surveillance toléré", {
    promptId,
    failures: next,
    max,
    error: messageOf(error),
  });
  return next;
}

// ── Pipeline ────────────────────────────────────────────────────────────────

export interface GenerateImageInput {
  /** Projet cible (identifiant logique). */
  projectId: string;
  /**
   * Racine (cwd) du projet : l'image est écrite SOUS ce dossier, jamais ailleurs.
   * L'appelant la résout depuis le registre des projets (`getProject(id).cwd`).
   */
  projectRoot: string;
  /** Workflow du projet (graphe + étiquettes résolues). */
  workflow: ImagesWorkflowEntry;
  /** Texte du prompt (scène). */
  prompt: string;
  /** Prompt négatif (ignoré si le workflow n'a pas d'étiquette `PIWEB_NEGATIVE`). */
  negativePrompt?: string;
  /** Largeur (défaut 1024 ; ignorée si le workflow n'a pas `PIWEB_WIDTH`). */
  width?: number;
  /** Hauteur (défaut 1024 ; ignorée si le workflow n'a pas `PIWEB_HEIGHT`). */
  height?: number;
  /** Ratio demandé (« 16:9 »…) : prime sur width/height, à budget de pixels constant. */
  ratio?: string;
  /** Graine ; aléatoire si non fournie (seulement si le workflow a `PIWEB_SEED`). */
  seed?: number;
  /** Modèle / checkpoint (si le workflow a `PIWEB_MODEL`). */
  model?: string;
  signal?: AbortSignal;
  onProgress?: (progress: ImagesGenerationProgress) => void;
}

export interface ImagesGenerationProgress {
  phase: "submitting" | "waiting" | "downloading" | "saving";
  elapsedMs: number;
  promptId?: string;
  /** Ce que le SERVEUR dit du travail (absent hors attente). */
  state?: ComfyJobState;
}

export interface GeneratedImage {
  /** Chemin RELATIF à la racine du projet (séparateurs « / »). */
  path: string;
  /** Dimensions RÉELLES (en-tête PNG), absentes si non lisibles. */
  width?: number;
  height?: number;
  /** Taille du fichier écrit (octets). */
  bytes: number;
  mimeType: string;
  workflowId: string;
  workflowName: string;
  /** Durée totale du pipeline (soumission → fichier écrit). */
  durationMs: number;
  /** Identifiant du prompt ComfyUI (diagnostic). */
  promptId: string;
  /** Graine RÉELLEMENT écrite dans le graphe (absente si pas d'étiquette `PIWEB_SEED`). */
  seed?: number;
  /** Étiquettes réellement écrites dans le graphe. */
  labels: PiwebNodeLabel[];
}

export interface ImagesGeneratorOptions {
  /** Client HTTP (doublé dans les tests). Défaut : `new ComfyHttpClient()`. */
  client?: ComfyHttpClient;
  /** Lecture de la config (relue à CHAQUE génération). Défaut : `getImagesConfig`. */
  config?: () => ImagesConfig;
  /** Résolution de la connexion validée (anti-SSRF). Défaut : `resolveComfyConnection`. */
  resolveConnection?: (config: ImagesConfig) => Promise<ComfyConnection>;
  pollIntervalMs?: number;
  jobGraceMs?: number;
  maxMonitorFailures?: number;
  /** Horloge injectable (tests). Défaut : `Date.now`. */
  now?: () => number;
  /** Graine aléatoire injectable (tests). Défaut : `randomInt(1, 2^48)`. */
  seed?: () => number;
}

/** Graine sûre : entier positif sur 48 bits (accepté par ComfyUI). */
function defaultSeed(): number {
  return randomInt(1, 2 ** 48);
}

/**
 * Génère une image et l'écrit DANS le projet.
 *
 * Lève `ImagesGeneratorError` (paramètres, workflow, écriture) ou
 * `ImagesComfyError` (réseau, serveur, exécution) — toutes deux portent un
 * `code` stable et un texte anglais.
 */
export async function generateImage(
  input: GenerateImageInput,
  options: ImagesGeneratorOptions = {},
): Promise<GeneratedImage> {
  const now = options.now ?? Date.now;
  const randomSeed = options.seed ?? defaultSeed;
  const client = options.client ?? new ComfyHttpClient();
  const readConfig = options.config ?? getImagesConfig;
  const connect = options.resolveConnection ?? resolveComfyConnection;
  const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? DEFAULT_COMFY_POLL_INTERVAL_MS);
  const jobGraceMs = Math.max(0, options.jobGraceMs ?? DEFAULT_COMFY_JOB_GRACE_MS);
  const maxMonitorFailures = Math.max(1, options.maxMonitorFailures ?? MAX_MONITOR_FAILURES);

  // ① Paramètres (tout est validé avant le moindre appel réseau).
  const prompt = normalizeGeneratePrompt(input.prompt);
  const negative = normalizeGenerateNegative(input.negativePrompt);
  const model = normalizeGenerateModel(input.model);
  const size = resolveImageSize({ width: input.width, height: input.height, ratio: input.ratio });
  const seed = seedOrThrow(input.seed, randomSeed);

  const labels = input.workflow.labels;
  const outputRef = labels.PIWEB_OUTPUT;
  if (!outputRef) {
    throw new ImagesGeneratorError(
      "IMAGES_WORKFLOW_LABEL_MISSING",
      `The workflow "${input.workflow.name}" has no "PIWEB_OUTPUT" label: the output node is unknown.`,
    );
  }

  // ② Substitution des étiquettes dans une COPIE du graphe.
  const { workflow: graph, injected } = applyWorkflowValues(input.workflow.workflow, labels, {
    prompt,
    ...(negative !== undefined ? { negative } : {}),
    width: size.width,
    height: size.height,
    seed,
    ...(model !== undefined ? { model } : {}),
  });
  const injectedSeed = injected.find((item) => item.label === "PIWEB_SEED")?.value;

  // ③ Connexion : config relue + URL validée par la garde anti-SSRF.
  const config = readConfig();
  const connection = await connect(config);
  const ceilingMs = Math.max(1_000, Math.trunc(connection.generationTimeoutMs));
  const startedAt = now();

  logger.info("images-generator", "génération d'image demandée", {
    projectId: input.projectId,
    workflowId: input.workflow.id,
    workflowName: input.workflow.name,
    promptChars: prompt.length,
    width: size.width,
    height: size.height,
    seed: injectedSeed,
    labels: injected.map((item) => item.label),
  });

  // ④ Soumission.
  input.onProgress?.({ phase: "submitting", elapsedMs: 0 });
  const promptId = await client.submitPrompt(connection, graph, input.signal);

  // ⑤ Suivi : sondage borné de /history, état du serveur via /queue.
  let entry: unknown | null = null;
  let missingSince: number | undefined;
  let queueUnavailable = false;
  let failures = 0;
  let lastState: ComfyJobState = "unknown";

  for (;;) {
    if (input.signal?.aborted) {
      throw new ImagesComfyError("IMAGES_COMFY_CANCELLED", "Image request was cancelled.");
    }

    // Le RÉSULTAT : seule preuve d'une fin, ComfyUI a écrit l'historique.
    try {
      entry = await client.getHistory(connection, promptId, input.signal);
      failures = 0;
    } catch (error) {
      failures = tolerateMonitorFailure(error, failures, maxMonitorFailures, promptId);
      entry = null;
    }
    if (entry !== null) break;

    // L'ÉTAT : le serveur travaille-t-il encore sur ce prompt ?
    if (!queueUnavailable) {
      try {
        const queue = await client.getQueue(connection, input.signal);
        lastState = queue.running.includes(promptId)
          ? "running"
          : queue.pending.includes(promptId)
            ? "pending"
            : "absent";
        // ⚠️ NE remet PAS `failures` à zéro : sinon des échecs /history
        // répétés seraient masqués par une file lisible, et le sondage
        // boucherait jusqu'au plafond de génération. Seul un /history réussi
        // remet le compteur à zéro.
      } catch (error) {
        if (error instanceof ImagesComfyError && error.code === "IMAGES_COMFY_CANCELLED") throw error;
        const unsupported =
          error instanceof ImagesComfyError &&
          (error.code === "IMAGES_COMFY_HTTP_ERROR" || error.code === "IMAGES_COMFY_BAD_RESPONSE");
        if (unsupported) {
          // Repli DOCUMENTÉ : /history seul, borné par le plafond de sécurité.
          queueUnavailable = true;
          logger.warn("images-generator", "GET /queue inexploitable : repli sur /history", {
            promptId,
            error: messageOf(error),
          });
        } else {
          failures = tolerateMonitorFailure(error, failures, maxMonitorFailures, promptId);
        }
        lastState = "unknown";
      }
    }

    const at = now();
    if (lastState === "running" || lastState === "pending") {
      missingSince = undefined;
    } else if (lastState === "absent") {
      if (missingSince === undefined) {
        missingSince = at;
      } else if (at - missingSince >= jobGraceMs) {
        throw new ImagesComfyError(
          "IMAGES_COMFY_JOB_LOST",
          `The job (prompt ${promptId}) DISAPPEARED from the ComfyUI queue without producing a result: ` +
            `${durationText(jobGraceMs)} after it left the queue, the history still does not know it. ` +
            "The job was probably cancelled on the server, or the server restarted during the computation. Nothing was produced.",
        );
      }
    }

    // PLAFOND DE SÉCURITÉ (config.timeoutMs) : filet de dernier recours.
    const elapsed = at - startedAt;
    if (elapsed >= ceilingMs) {
      throw new ImagesComfyError(
        "IMAGES_COMFY_GENERATION_TIMEOUT",
        `Image generation did not complete within ${durationText(ceilingMs)} (prompt ${promptId}). ` +
          "It may still be queued on ComfyUI: check the server queue before retrying, or raise the timeout in the Images settings.",
      );
    }

    input.onProgress?.({ phase: "waiting", elapsedMs: elapsed, promptId, state: lastState });
    const untilGrace =
      missingSince === undefined ? Number.POSITIVE_INFINITY : missingSince + jobGraceMs - at;
    const wait = Math.max(1, Math.min(pollIntervalMs, ceilingMs - elapsed, untilGrace));
    await sleep(wait, input.signal);
  }

  // ⑥ Lecture du résultat : seule l'image du nœud PIWEB_OUTPUT est retenue.
  const parsed = parseHistoryEntry(entry);
  if (parsed.statusStr === "error") {
    const detail =
      parsed.statusMessages.length > 0
        ? ` Server messages: ${parsed.statusMessages.join(" | ")}.`
        : "";
    throw new ImagesComfyError(
      "IMAGES_COMFY_EXECUTION_FAILED",
      `ComfyUI failed to execute the workflow (prompt ${promptId}).${detail}`,
    );
  }
  const ref = findImageRefForNode(parsed.outputs, outputRef.nodeId);
  if (!ref) {
    const known = Object.keys(parsed.outputs).slice(0, 8);
    throw new ImagesComfyError(
      "IMAGES_COMFY_NO_IMAGE",
      `The node labelled "PIWEB_OUTPUT" (id ${outputRef.nodeId}) produced NO image: nothing is kept, ` +
        "and the image of another node is never taken in its place. Check that this node runs in the graph " +
        "and saves an image (SaveImage or PreviewImage)." +
        (known.length > 0
          ? ` Nodes that produced an output: ${known.join(", ")}.`
          : " No node produced any output."),
    );
  }

  input.onProgress?.({ phase: "downloading", elapsedMs: now() - startedAt, promptId });
  const image = await client.getImageView(connection, ref, input.signal);
  const dimensions = pngDimensions(image.bytes);

  // ⑦ Écriture DANS le projet : <racine>/<outputDir>/<nom-nettoyé>-<horodatage>.png
  input.onProgress?.({ phase: "saving", elapsedMs: now() - startedAt, promptId });
  const baseName = `${imageFileSlug(input.workflow.name)}-${imageFileTimestamp(now())}`;
  const saved = saveImageIntoProject(input.projectRoot, config.outputDir, baseName, image.bytes);

  const durationMs = now() - startedAt;
  logger.info("images-generator", "image générée", {
    projectId: input.projectId,
    workflowName: input.workflow.name,
    path: saved.relativePath,
    bytes: image.bytes.byteLength,
    width: dimensions?.width,
    height: dimensions?.height,
    durationMs,
    promptId,
  });

  return {
    path: saved.relativePath,
    ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
    bytes: image.bytes.byteLength,
    mimeType: image.mimeType,
    workflowId: input.workflow.id,
    workflowName: input.workflow.name,
    durationMs,
    promptId,
    ...(typeof injectedSeed === "number" ? { seed: injectedSeed } : {}),
    labels: injected.map((item) => item.label),
  };
}
