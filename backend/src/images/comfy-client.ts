/**
 * comfy-client.ts — Couche HTTP du serveur ComfyUI pour Pi-Web (lot 4).
 *
 * PROTOCOLE (repris de `Yuki/src/comfy/client.ts`, vérifié dans le code de
 * ComfyUI `server.py` — mêmes routes, mêmes formes de réponse) :
 *
 *  1. `POST /prompt`          corps `{ prompt: <graphe API>, client_id }`
 *                             → `{ prompt_id, number, node_errors }`
 *                             (HTTP 400 + `node_errors` si le graphe est refusé) ;
 *  2. `GET  /history/{id}`    → `{}` tant que le prompt n'est pas terminé, puis
 *                             `{ [id]: { outputs, status } }` ;
 *  3. `GET  /queue`           → `{ queue_running: [...], queue_pending: [...] }`
 *                             (l'élément de file porte le `prompt_id` — deux
 *                              formes connues, voir `promptIdsOfQueue`) ;
 *  4. `GET  /view?filename=…&subfolder=…&type=…` → les OCTETS de l'image.
 *
 * ⚠️ AUTHENTIFICATION — `Authorization: Bearer <apiKey>`, et SEULEMENT si une
 * clé est configurée. C'est ce que fait déjà Yuki (`client.ts` : `endpoint()`),
 * ce que dit la config Pi-Web (`images/config.ts` : « clé facultative (envoyée
 * en `Authorization: Bearer …`) ») et ce que fait la sonde de connexion
 * (`routes/images.ts`). ComfyUI nu n'a pas d'authentification : l'en-tête ne
 * sert qu'au proxypass placé devant lui. La clé n'est JAMAIS journalisée ni
 * recopiée dans un message d'erreur.
 *
 * ⚠️ ANTI-SSRF — la seule façon d'obtenir une connexion est
 * `resolveComfyConnection()` : elle passe l'URL par la garde déjà en place
 * (`validateImagesUrl` → `utils/ssrf.ts`, privé + loopback autorisés,
 * lien-local TOUJOURS bloqué). Les méthodes du client n'acceptent QUE cette
 * connexion validée (marque de type) : aucun appel ne peut contourner la garde.
 *
 * ⚠️ DÉLAIS — chaque requête a son propre délai BORNÉ (`requestTimeoutMs`,
 * 20 s par défaut) : un sondage `/history` ne pend jamais. Le plafond d'une
 * génération complète est `config.timeoutMs` (relu à chaque génération) et
 * c'est le générateur qui l'applique (ligne du temps) — aucun délai infini.
 *
 * ⚠️ ERREURS — texte ANGLAIS + `code` stable par cas (doctrine
 * docs/api-errors.md) : serveur injoignable, HTTP non-OK, graphe refusé, délai
 * dépassé, réponse inexploitable, réponse qui n'est pas une image, image trop
 * volumineuse, annulation.
 */

import {
  getImagesConfig,
  validateImagesUrl,
  trimBaseUrl,
  ImagesConfigError,
  type ImagesConfig,
} from "./config.js";

/** Délai d'UNE requête HTTP vers ComfyUI (soumission, file, historique, image). */
export const DEFAULT_COMFY_REQUEST_TIMEOUT_MS = 20_000;
/** Intervalle entre deux lectures de l'état (sondage). */
export const DEFAULT_COMFY_POLL_INTERVAL_MS = 1_000;
/**
 * Grâce accordée après la DISPARITION du travail de la file, avant de conclure
 * qu'il est mort sans résultat (ms). ComfyUI retire l'entrée de file AVANT
 * d'écrire l'historique : cette course connue justifie la grâce.
 */
export const DEFAULT_COMFY_JOB_GRACE_MS = 30_000;
/** Plafond des octets récupérés pour une image générée (24 Mio, comme Yuki). */
export const MAX_COMFY_IMAGE_BYTES = 24 * 1024 * 1024;

// ── Erreurs typées (texte ANGLAIS + code stable) ────────────────────────────

export type ImagesComfyErrorCode =
  /** Aucun serveur ComfyUI configuré. */
  | "IMAGES_COMFY_NOT_CONFIGURED"
  /** URL de serveur inexploitable (schéma, hôte). */
  | "IMAGES_COMFY_URL_INVALID"
  /** Adresse refusée par la garde anti-SSRF (lien-local, etc.). */
  | "IMAGES_COMFY_URL_BLOCKED"
  /** Serveur éteint / injoignable (connexion refusée, DNS, réseau). */
  | "IMAGES_COMFY_UNREACHABLE"
  /** Le serveur a répondu un statut HTTP non-OK. */
  | "IMAGES_COMFY_HTTP_ERROR"
  /** `POST /prompt` : le graphe a été REFUSÉ (HTTP 400, `node_errors`). */
  | "IMAGES_COMFY_PROMPT_REJECTED"
  /** Une requête n'a pas reçu de réponse dans son délai borné. */
  | "IMAGES_COMFY_TIMEOUT"
  /** Réponse inexploitable (JSON attendu, `prompt_id` absent…). */
  | "IMAGES_COMFY_BAD_RESPONSE"
  /** `GET /view` a renvoyé autre chose qu'une image (ou un corps vide). */
  | "IMAGES_COMFY_NOT_IMAGE"
  /** Image au-delà du plafond d'octets : elle n'est pas conservée. */
  | "IMAGES_COMFY_IMAGE_TOO_LARGE"
  /** Le nœud `PIWEB_OUTPUT` n'a produit AUCUNE image (aucun repli sur un autre nœud). */
  | "IMAGES_COMFY_NO_IMAGE"
  /** L'exécution du graphe a échoué côté ComfyUI (`status_str = "error"`). */
  | "IMAGES_COMFY_EXECUTION_FAILED"
  /** Le travail a disparu de la file sans laisser de résultat (après la grâce). */
  | "IMAGES_COMFY_JOB_LOST"
  /** Plafond d'une génération complète atteint (`config.timeoutMs`). */
  | "IMAGES_COMFY_GENERATION_TIMEOUT"
  /** Requête annulée par l'appelant (AbortSignal). */
  | "IMAGES_COMFY_CANCELLED";

export class ImagesComfyError extends Error {
  override readonly name = "ImagesComfyError";
  readonly code: ImagesComfyErrorCode;
  /** Statut HTTP observé, quand l'erreur vient d'une réponse du serveur. */
  readonly status?: number;

  constructor(
    code: ImagesComfyErrorCode,
    message: string,
    opts: { status?: number; cause?: unknown } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.code = code;
    if (opts.status !== undefined) this.status = opts.status;
  }
}

// ── Connexion validée (anti-SSRF) ───────────────────────────────────────────

/** Marque de type : seule `resolveComfyConnection()` peut produire une connexion. */
declare const COMFY_CONNECTION_BRAND: unique symbol;

/**
 * Connexion au serveur ComfyUI, DÉJÀ validée par la garde anti-SSRF.
 * Ne s'instancie pas à la main : passer par `resolveComfyConnection()`.
 */
export interface ComfyConnection {
  /** URL de base validée, sans slash final. */
  readonly baseUrl: string;
  /** Clé facultative (Bearer). Jamais journalisée. */
  readonly apiKey: string;
  /** Plafond d'une génération complète (ms) — `config.timeoutMs`. */
  readonly generationTimeoutMs: number;
  readonly [COMFY_CONNECTION_BRAND]: true;
}

/**
 * Valide l'URL du serveur configuré (garde anti-SSRF de `utils/ssrf.ts`, via
 * `validateImagesUrl` : privé + loopback autorisés, lien-local bloqué) et
 * renvoie la connexion utilisable par le client.
 *
 * ⚠️ Refus explicite (texte anglais + code) si rien n'est configuré ou si
 * l'URL est refusée — jamais un appel réseau sur une URL non validée.
 */
export async function resolveComfyConnection(
  config: ImagesConfig = getImagesConfig(),
): Promise<ComfyConnection> {
  const raw = (config.url ?? "").trim();
  if (raw === "") {
    throw new ImagesComfyError(
      "IMAGES_COMFY_NOT_CONFIGURED",
      "No ComfyUI server is configured. Set the ComfyUI server URL in the Images settings.",
    );
  }
  let baseUrl: string;
  try {
    baseUrl = trimBaseUrl(await validateImagesUrl(raw));
  } catch (error) {
    if (error instanceof ImagesConfigError) {
      if (error.code === "IMAGES_URL_BLOCKED") {
        throw new ImagesComfyError("IMAGES_COMFY_URL_BLOCKED", error.message);
      }
      throw new ImagesComfyError("IMAGES_COMFY_URL_INVALID", error.message);
    }
    throw new ImagesComfyError(
      "IMAGES_COMFY_URL_INVALID",
      `Invalid ComfyUI URL (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  const connection: Omit<ComfyConnection, typeof COMFY_CONNECTION_BRAND> = {
    baseUrl,
    apiKey: config.apiKey ?? "",
    generationTimeoutMs: config.timeoutMs,
  };
  return connection as ComfyConnection;
}

// ── Formes du protocole ─────────────────────────────────────────────────────

/** Référence d'une image produite (`outputs[<nœud>].images[]`). */
export interface ComfyImageRef {
  /** Nœud qui a produit cette image. */
  nodeId: string;
  filename: string;
  subfolder: string;
  /** `output` (SaveImage) ou `temp` (PreviewImage). */
  type: string;
}

/** Entrée d'historique terminée, réduite à ce qui est lu. */
export interface ComfyHistoryEntry {
  outputs: Record<string, unknown>;
  /** `status.status_str` : `"success"` ou `"error"`. */
  statusStr?: string;
  /** Messages du serveur (bornés, 5 max). */
  statusMessages: string[];
}

/** Image téléchargée (`GET /view`). */
export interface ComfyImageBytes {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
  nodeId: string;
}

/** État du travail tel que le SERVEUR le décrit (`GET /queue`). */
export type ComfyJobState =
  | "running"
  | "pending"
  | "absent"
  /** `/queue` indisponible : l'état n'est pas observable (repli sur `/history`). */
  | "unknown";

// ── Aides pures (exportées pour les tests) ──────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Code système d'une erreur réseau (undici : `error.cause.code`). */
function networkCode(error: unknown): string | undefined {
  const withCode = error as { code?: unknown; cause?: { code?: unknown } } | undefined;
  if (typeof withCode?.code === "string") return withCode.code;
  if (typeof withCode?.cause?.code === "string") return withCode.cause.code;
  return undefined;
}

/** Parse un corps JSON, ou `null` (jamais une exception). */
function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Identifiants de prompt d'une liste de `/queue` (`queue_running` /
 * `queue_pending`).
 *
 * ⚠️ DEUX FORMES CONNUES, aucune devinée : l'entrée de file est soit un
 * TABLEAU `[number, prompt_id, prompt, …]`, soit un OBJET `{ prompt_id }`.
 * Une entrée d'une autre forme est IGNORÉE (elle ne peut pas être notre
 * prompt) — jamais une exception.
 */
export function promptIdsOfQueue(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      if (item.trim() !== "") out.push(item.trim());
      continue;
    }
    if (Array.isArray(item)) {
      const second = item[1];
      if (typeof second === "string" && second.trim() !== "") out.push(second.trim());
      continue;
    }
    if (isPlainObject(item)) {
      const promptId = item.prompt_id;
      if (typeof promptId === "string" && promptId.trim() !== "") out.push(promptId.trim());
    }
  }
  return out;
}

/** Message lisible du corps d'erreur renvoyé par ComfyUI (`error` / `message`). */
export function serverErrorMessage(text: string): string | undefined {
  const bounded = text.slice(0, 2_000);
  const parsed = parseJsonOrNull(bounded);
  if (isPlainObject(parsed)) {
    const error = parsed.error;
    if (typeof error === "string") return error;
    if (isPlainObject(error)) {
      const type = typeof error.type === "string" ? error.type : undefined;
      const message = typeof error.message === "string" ? error.message : undefined;
      if (type || message) return [type, message].filter(Boolean).join(" - ");
    }
    if (typeof parsed.message === "string") return parsed.message;
    return undefined;
  }
  const trimmed = bounded.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Nœuds en erreur (`node_errors`) d'un refus de `POST /prompt`. */
export function describeNodeErrors(root: unknown): string[] {
  if (!isPlainObject(root)) return [];
  const nodeErrors = root.node_errors;
  if (!isPlainObject(nodeErrors)) return [];
  const out: string[] = [];
  for (const [nodeId, value] of Object.entries(nodeErrors)) {
    const classType = isPlainObject(value) ? value.class_type : undefined;
    out.push(`${nodeId}${typeof classType === "string" ? ` (${classType})` : ""}`);
  }
  return out.slice(0, 5);
}

/** Lecture défensive d'une entrée d'historique terminée. */
export function parseHistoryEntry(entry: unknown): ComfyHistoryEntry {
  if (!isPlainObject(entry)) return { outputs: {}, statusMessages: [] };
  const outputs = isPlainObject(entry.outputs) ? entry.outputs : {};
  const status = isPlainObject(entry.status) ? entry.status : {};
  const statusStr = typeof status.status_str === "string" ? status.status_str : undefined;
  const statusMessages: string[] = [];
  if (Array.isArray(status.messages)) {
    for (const raw of status.messages.slice(0, 5)) {
      // ComfyUI publie des paires `[type, données]` : on garde le texte utile.
      const text =
        Array.isArray(raw) && raw.length === 2
          ? `${String(raw[0])}: ${safeStringify(raw[1])}`
          : safeStringify(raw);
      if (text) statusMessages.push(text.slice(0, 300));
    }
  }
  return { outputs, ...(statusStr !== undefined ? { statusStr } : {}), statusMessages };
}

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value.slice(0, 300);
  if (value === undefined) return "";
  try {
    return JSON.stringify(value).slice(0, 300);
  } catch {
    return String(value).slice(0, 300);
  }
}

/** Images publiées par la sortie d'un nœud (`outputs[<nœud>].images[]`). */
function imagesOfNode(nodeId: string, output: unknown): ComfyImageRef[] {
  const found: ComfyImageRef[] = [];
  if (!isPlainObject(output)) return found;
  const images = output.images;
  if (!Array.isArray(images)) return found;
  for (const image of images) {
    if (!isPlainObject(image)) continue;
    const filename = image.filename;
    if (typeof filename !== "string" || filename.trim() === "") continue;
    found.push({
      nodeId,
      filename: filename.trim(),
      subfolder: typeof image.subfolder === "string" ? image.subfolder : "",
      type: typeof image.type === "string" && image.type !== "" ? image.type : "output",
    });
  }
  return found;
}

/**
 * Image du nœud étiqueté `PIWEB_OUTPUT` : `outputs[nodeId].images[]`.
 *
 * ⚠️ Aucune image pour CE nœud ⇒ `null` (l'appelant échoue explicitement) :
 * on ne prend JAMAIS l'image d'un autre nœud à sa place. À type égal, on
 * préfère `output` (SaveImage) à `temp` (PreviewImage).
 */
export function findImageRefForNode(
  outputs: Record<string, unknown>,
  nodeId: string,
): ComfyImageRef | null {
  const found = imagesOfNode(nodeId, outputs[nodeId]);
  return found.find((ref) => ref.type === "output") ?? found[0] ?? null;
}

// ── Délais et signaux ───────────────────────────────────────────────────────

/** Combine le signal externe (annulation) avec le délai borné de la requête. */
function combineSignals(
  external: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; timedOut: () => boolean; dispose: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onAbort);
    },
  };
}

/** Traduit un échec de connexion en erreur FIDÈLE au code observé. */
function networkFailure(error: unknown, url: string): ImagesComfyError {
  if (error instanceof ImagesComfyError) return error;
  const code = networkCode(error);
  const detail =
    code === "ECONNREFUSED"
      ? "connection refused (no service at this address/port)"
      : code === "ENOTFOUND"
        ? "hostname not found (DNS)"
        : code === "EAI_AGAIN"
          ? "DNS resolution temporarily unavailable"
          : code === "ECONNRESET"
            ? "connection reset by the server"
            : code === "ETIMEDOUT"
              ? "network timeout"
              : code === "EHOSTUNREACH" || code === "ENETUNREACH"
                ? "network unreachable"
                : messageOf(error);
  return new ImagesComfyError(
    "IMAGES_COMFY_UNREACHABLE",
    `ComfyUI server is unreachable at ${url}: ${detail}. Check the URL, the port and that the server is running.`,
    { cause: error },
  );
}

// ── Client ──────────────────────────────────────────────────────────────────

export interface ComfyHttpClientOptions {
  /** Injectable pour les tests. Défaut : `fetch` global. */
  fetchImpl?: typeof fetch;
  /** Délai d'UNE requête (sondage, soumission, image). Défaut : 20 s. */
  requestTimeoutMs?: number;
  /** Plafond d'octets d'une image téléchargée. Défaut : 24 Mio. */
  maxImageBytes?: number;
}

/**
 * Client HTTP du serveur ComfyUI : les QUATRE primitives du protocole.
 * Aucun état : la connexion validée est passée à chaque appel.
 */
export class ComfyHttpClient {
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly maxImageBytes: number;

  constructor(options: ComfyHttpClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = Math.max(100, options.requestTimeoutMs ?? DEFAULT_COMFY_REQUEST_TIMEOUT_MS);
    this.maxImageBytes = Math.max(1, options.maxImageBytes ?? MAX_COMFY_IMAGE_BYTES);
  }

  /** En-têtes d'une requête : `Authorization: Bearer` seulement si une clé existe. */
  private headers(connection: ComfyConnection, accept: string): Record<string, string> {
    const headers: Record<string, string> = { accept };
    // ⚠️ La clé n'est JAMAIS journalisée ni recopiée dans une erreur.
    const apiKey = connection.apiKey.trim();
    if (apiKey !== "") headers.authorization = `Bearer ${apiKey}`;
    return headers;
  }

  /** Requête HTTP bornée, avec traduction FIDÈLE des échecs. */
  private async request(
    url: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const combined = combineSignals(signal, this.requestTimeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: combined.signal });
    } catch (error) {
      if (combined.timedOut()) {
        throw new ImagesComfyError(
          "IMAGES_COMFY_TIMEOUT",
          `ComfyUI did not answer within ${Math.round(this.requestTimeoutMs / 1000)}s (${url}).`,
          { cause: error },
        );
      }
      if (signal?.aborted) {
        throw new ImagesComfyError("IMAGES_COMFY_CANCELLED", "Image request was cancelled.", {
          cause: error,
        });
      }
      throw networkFailure(error, url);
    } finally {
      combined.dispose();
    }
  }

  /** Corps d'erreur lu une fois (borné) pour composer un message honnête. */
  private async failure(
    response: Response,
    url: string,
    code: "IMAGES_COMFY_HTTP_ERROR" | "IMAGES_COMFY_PROMPT_REJECTED" = "IMAGES_COMFY_HTTP_ERROR",
  ): Promise<ImagesComfyError> {
    let text = "";
    try {
      text = await response.text();
    } catch {
      // Corps illisible : on garde au moins le statut.
    }
    const serverMessage = serverErrorMessage(text);
    const nodeErrors = describeNodeErrors(parseJsonOrNull(text.slice(0, 2_000)));
    const detail = serverMessage ? `: ${serverMessage}` : "";
    const nodes = nodeErrors.length > 0 ? ` Nodes in error: ${nodeErrors.join(", ")}.` : "";
    const prefix =
      code === "IMAGES_COMFY_PROMPT_REJECTED"
        ? "ComfyUI rejected the workflow"
        : "ComfyUI answered an error";
    return new ImagesComfyError(
      code,
      `${prefix} (HTTP ${response.status}) on ${url}${detail}.${nodes}`,
      { status: response.status },
    );
  }

  /**
   * `POST /prompt` — soumet le graphe (format API) et renvoie le `prompt_id`.
   * Un HTTP 400 est un REFUS du graphe (`IMAGES_COMFY_PROMPT_REJECTED`).
   */
  async submitPrompt(
    connection: ComfyConnection,
    workflow: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    const url = `${connection.baseUrl}/prompt`;
    const response = await this.request(
      url,
      {
        method: "POST",
        headers: { ...this.headers(connection, "application/json"), "content-type": "application/json" },
        // ⚠️ `prompt` = le graphe LUI-MÊME ; `client_id` n'identifie que le client.
        body: JSON.stringify({ prompt: workflow, client_id: "pi-web" }),
      },
      signal,
    );
    if (!response.ok) {
      throw await this.failure(
        response,
        url,
        response.status === 400 ? "IMAGES_COMFY_PROMPT_REJECTED" : "IMAGES_COMFY_HTTP_ERROR",
      );
    }
    const text = await response.text();
    const parsed = parseJsonOrNull(text);
    const promptId = isPlainObject(parsed) ? parsed.prompt_id : undefined;
    if (typeof promptId !== "string" || promptId.trim() === "") {
      throw new ImagesComfyError(
        "IMAGES_COMFY_BAD_RESPONSE",
        `ComfyUI did not return a prompt id (prompt_id) on /prompt: unexpected response ${text.slice(0, 120)}`,
        { status: response.status },
      );
    }
    return promptId.trim();
  }

  /**
   * `GET /history/{id}` — `null` tant que le prompt n'est pas terminé,
   * l'entrée d'historique dès qu'il l'est.
   */
  async getHistory(
    connection: ComfyConnection,
    promptId: string,
    signal?: AbortSignal,
  ): Promise<unknown | null> {
    const url = `${connection.baseUrl}/history/${encodeURIComponent(promptId)}`;
    const response = await this.request(
      url,
      { method: "GET", headers: this.headers(connection, "application/json") },
      signal,
    );
    if (!response.ok) throw await this.failure(response, url);
    const text = await response.text();
    const parsed = parseJsonOrNull(text);
    if (!isPlainObject(parsed)) {
      throw new ImagesComfyError(
        "IMAGES_COMFY_BAD_RESPONSE",
        `ComfyUI history is not a JSON object (${url}). Response: ${text.slice(0, 120)}`,
        { status: response.status },
      );
    }
    const entry = parsed[promptId];
    return entry === undefined ? null : entry;
  }

  /**
   * `GET /queue` — l'état de la file, réduit aux identifiants de prompt.
   * Forme : `{ queue_running: [...], queue_pending: [...] }` (deux listes).
   */
  async getQueue(
    connection: ComfyConnection,
    signal?: AbortSignal,
  ): Promise<{ running: string[]; pending: string[] }> {
    const url = `${connection.baseUrl}/queue`;
    const response = await this.request(
      url,
      { method: "GET", headers: this.headers(connection, "application/json") },
      signal,
    );
    if (!response.ok) throw await this.failure(response, url);
    const text = await response.text();
    const parsed = parseJsonOrNull(text);
    if (!isPlainObject(parsed)) {
      throw new ImagesComfyError(
        "IMAGES_COMFY_BAD_RESPONSE",
        `ComfyUI queue is not a JSON object (${url}). Response: ${text.slice(0, 120)}`,
        { status: response.status },
      );
    }
    return {
      running: promptIdsOfQueue(parsed.queue_running),
      pending: promptIdsOfQueue(parsed.queue_pending),
    };
  }

  /**
   * `GET /view` — les octets de l'image produite.
   * ⚠️ Refus explicite si la réponse n'est pas une image, si elle est vide ou
   * si elle dépasse le plafond d'octets : rien n'est écrit dans ce cas.
   */
  async getImageView(
    connection: ComfyConnection,
    ref: ComfyImageRef,
    signal?: AbortSignal,
  ): Promise<ComfyImageBytes> {
    const params = new URLSearchParams({
      filename: ref.filename,
      subfolder: ref.subfolder,
      type: ref.type,
    });
    const url = `${connection.baseUrl}/view?${params.toString()}`;
    const response = await this.request(
      url,
      { method: "GET", headers: this.headers(connection, "image/*") },
      signal,
    );
    if (!response.ok) throw await this.failure(response, url);

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.startsWith("image/")) {
      throw new ImagesComfyError(
        "IMAGES_COMFY_NOT_IMAGE",
        `ComfyUI returned something other than an image (${contentType || "unknown type"}) for ${ref.filename}.`,
        { status: response.status },
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0) {
      throw new ImagesComfyError(
        "IMAGES_COMFY_NOT_IMAGE",
        `ComfyUI returned an EMPTY image for ${ref.filename}.`,
        { status: response.status },
      );
    }
    if (bytes.byteLength > this.maxImageBytes) {
      throw new ImagesComfyError(
        "IMAGES_COMFY_IMAGE_TOO_LARGE",
        `The generated image exceeds the size limit (${bytes.byteLength} bytes, maximum ${this.maxImageBytes}): it is not kept.`,
      );
    }
    return {
      bytes,
      mimeType: contentType.split(";")[0]?.trim() || "image/png",
      filename: ref.filename,
      nodeId: ref.nodeId,
    };
  }
}
