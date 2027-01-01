import { existsSync, mkdirSync, statSync } from "fs";
import { readStateJson, writeFileAtomicSync, StorageCorruptError } from "../utils/atomic-store.js";
import path from "path";
import { fileURLToPath } from "url";
import { inferReasoning, inferVision, inferContextWindow } from "./providers.js";
import { DEFAULT_ROUTING_CONFIG, DEFAULT_SYSTEM_ONE_CONFIDENCE_THRESHOLD, isClassifierType, isThinkingLevel, normalizeConfidenceThreshold, type CategoryConfig, type RoutingConfig } from "./routing-types.js";
import {
  DEFAULT_QUEUE_TIMEOUT_MS,
  LEGACY_DEFAULT_QUEUE_TIMEOUT_MS,
  MIN_QUEUE_TIMEOUT_MS,
  MAX_QUEUE_TIMEOUT_MS,
} from "./concurrency.js";
import {
  DEFAULT_AGENT_HARD_TIMEOUT_MS,
  DEFAULT_STREAM_SILENCE_TIMEOUT_MS,
  sanitizeAgentHardTimeoutMs,
  sanitizeStreamSilenceTimeoutMs,
} from "./stream-silence.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "..", "..", ".data");
const LIBRARY_FILE = path.join(DATA_DIR, "model-library.json");

// Re-export for convenience
export { inferReasoning } from "./providers.js";
export type { ProviderType, ProviderConfig } from "./providers.js";

// ── Types ────────────────────────────────────────────

export interface RegisteredModel {
  id: string;                  // unique internal ID
  providerId: string;          // references ProviderConfig.id
  modelId: string;             // the model's id on the provider
  name: string;                // display name
  isDefault: boolean;          // default model for modes without a specific model

  // Model capabilities (auto-detected from provider, not user-editable)
  reasoning: boolean;
  vision: boolean;             // supports image input
  audio?: boolean;             // supports audio input (optionnel — non inféré partout)
  contextWindow: number;       // tokens
  maxTokens: number;           // max output tokens

  // Thinking
  // Absent/undefined = « défaut » : le niveau de réflexion du mode s'applique.
  // Sinon : off, minimal, low, medium, high, xhigh, max (niveaux du SDK).
  thinkingLevel?: string;

  // Overrides manuels des capacités (UI Model Library)
  // "auto" = détection existante (provider + inférence) ; "yes"/"no" = forcé par l'utilisateur,
  // et PRIME sur toute détection (fiable quand l'inférence par nom échoue, ex. GLM5)
  visionOverride?: "auto" | "yes" | "no";
  audioOverride?: "auto" | "yes" | "no";
  reasoningOverride?: "auto" | "yes" | "no";

  // Niveaux de réflexion réellement supportés + défaut, découverts via l'API du
  // provider (Ollama POST /api/show → objet `thinking`). Optionnel : absent =
  // capacité inconnue (on retombe sur `reasoning`/l'heuristique).
  reasoningLevels?: string[];
  reasoningDefault?: string;
}

/**
 * Capacité RÉSOLUE d'un modèle.
 * Priorité de résolution (raisonnement) : override manuel > détection autoritaire
 * du provider / heuristique (portée par le champ `reasoning`) — cf. reasoningOverride.
 * Utilisé partout où on doit décider « ce modèle voit-il / entend-il / raisonne-t-il ? ».
 */
export function resolveModelCapability(
  m: RegisteredModel,
  cap: "vision" | "audio" | "reasoning",
): boolean {
  if (cap === "vision") {
    if (m.visionOverride === "yes") return true;
    if (m.visionOverride === "no") return false;
    return m.vision === true;
  }
  if (cap === "audio") {
    if (m.audioOverride === "yes") return true;
    if (m.audioOverride === "no") return false;
    return m.audio === true;
  }
  if (cap === "reasoning") {
    if (m.reasoningOverride === "yes") return true;
    if (m.reasoningOverride === "no") return false;
    // `reasoning` porte la détection AUTORITAIRE du provider quand elle existe,
    // sinon l'heuristique de nom (appliquée à l'ajout / à la migration).
    return m.reasoning === true;
  }
  return false;
}

export type AgentMode = "code" | "harness";

export interface ModeConfig {
  modelId: string | null;     // RegisteredModel.id to use for this mode (null = default)
}

export interface ProjectModeConfig {
  code: ModeConfig;
  harness: ModeConfig & { enabled: boolean; config: HarnessConfig; routing?: RoutingConfig };
  activeMode?: AgentMode;   // mode actif persisté ("code" | "harness"), défaut "code"
}

export interface HarnessAgentConfig {
  role: string;
  description: string;        // what this agent specializes in
  modelId: string | null;
  enabled: boolean;
  systemPrompt?: string;       // override default system prompt
  tools?: string[];            // override default tools
}

export interface HarnessConfig {
  agents: HarnessAgentConfig[];
  synthesize: boolean;         // whether to synthesize final output
  agentTimeout?: number;       // inactivity timeout in seconds (default: 600 = 10min without any event)
  agentMaxTimeout?: number;     // global max timeout in seconds (default: 1800 = 30min safety net)
  maxTasks?: number;           // safety limit on total tasks (default: 20)
}

export interface ModelLibrary {
  models: RegisteredModel[];
  defaultModelId: string | null;
  commitModelId: string | null;           // model for AI commit messages (null = use default)
  visionModelId: string | null;           // model for image/file analysis (null = use default or fallback)
  audioModelId: string | null;            // model for audio transcription (null = not configured)
  librarianModelId: string | null;        // model for librarian doc synthesis (null = use default)
  projectModes: Record<string, ProjectModeConfig>;  // projectId → mode config
  /**
   * Marge de sécurité retirée de la fenêtre de contexte avant de plafonner la
   * SORTIE d'un modèle (tokens). Absente = calcul automatique
   * `clamp(1 % de la fenêtre, 1 024, 4 096)` — voir `output-cap.ts`.
   */
  sortieMarge?: number;
  concurrency: {                          // Concurrency Manager config
    maxLLMSlots: number;                  // limite LLM par DÉFAUT (globale)
    providerMaxLLMSlots: Record<string, number>;  // override de limite LLM par providerId
    queueTimeoutMs: number;               // délai max d'attente en file (ms)
    streamSilenceTimeoutMs?: number;      // détecteur de silence de flux (ms ; 0 = illimité)
    agentHardTimeoutMs?: number;          // garde-fou de dernier recours (ms ; 0 = désactivé)
  };
}

// ── Defaults ─────────────────────────────────────────

const DEFAULT_THINKING: Record<string, string> = { code: "medium" };

/** Clone la config de routage par défaut pour éviter tout partage de référence. */
function createDefaultRoutingConfig(): RoutingConfig {
  return {
    enabled: DEFAULT_ROUTING_CONFIG.enabled,
    trivial: { ...DEFAULT_ROUTING_CONFIG.trivial },
    standard: { ...DEFAULT_ROUTING_CONFIG.standard },
    complex: { ...DEFAULT_ROUTING_CONFIG.complex },
    review: { ...DEFAULT_ROUTING_CONFIG.review },
    reviewRiskThreshold: DEFAULT_ROUTING_CONFIG.reviewRiskThreshold,
    confidenceThreshold: DEFAULT_ROUTING_CONFIG.confidenceThreshold,
    systemOneConfidenceThreshold: DEFAULT_SYSTEM_ONE_CONFIDENCE_THRESHOLD,
    classifierModelId: DEFAULT_ROUTING_CONFIG.classifierModelId,
    classifierType: DEFAULT_ROUTING_CONFIG.classifierType,
    systemOneModelId: DEFAULT_ROUTING_CONFIG.systemOneModelId,
  };
}

/**
 * Normalise une catégorie de routage issue du disque : `modelId` conservé tel
 * quel, `thinkingLevel` conservé SEULEMENT s'il est valide (sinon omis → niveau
 * du mode). Rétro-compatible : une config historique sans `thinkingLevel` reste
 * valide et signifie « défaut du mode ».
 */
function normalizeCategoryConfig(raw: any, fallback: CategoryConfig): CategoryConfig {
  const cfg: CategoryConfig = { modelId: raw?.modelId ?? fallback.modelId };
  if (isThinkingLevel(raw?.thinkingLevel)) cfg.thinkingLevel = raw.thinkingLevel;
  return cfg;
}

/**
 * Normalise une config de routage issue du disque (migration/rétro-compatibilité).
 * Garantit que `enabled` vaut `true` si l'ancienne config ne le renseignait pas.
 */
function normalizeRoutingConfig(routing: any): RoutingConfig {
  const d = createDefaultRoutingConfig();
  if (!routing || typeof routing !== "object") return d;
  return {
    enabled: routing.enabled ?? d.enabled,
    trivial: normalizeCategoryConfig(routing.trivial, d.trivial),
    standard: normalizeCategoryConfig(routing.standard, d.standard),
    complex: normalizeCategoryConfig(routing.complex, d.complex),
    review: normalizeCategoryConfig(routing.review, d.review),
    reviewRiskThreshold: routing.reviewRiskThreshold ?? d.reviewRiskThreshold,
    confidenceThreshold: routing.confidenceThreshold ?? d.confidenceThreshold,
    // Seuil PROPRE au classifieur System One (défaut 0.35). Migration douce :
    // une config enregistrée avant ce champ récupère le défaut. Une valeur
    // illisible (fichier édité à la main) est ramenée au défaut — jamais d'exception.
    systemOneConfidenceThreshold: normalizeConfidenceThreshold(
      routing.systemOneConfidenceThreshold,
      DEFAULT_SYSTEM_ONE_CONFIDENCE_THRESHOLD,
    ),
    classifierModelId: routing.classifierModelId ?? d.classifierModelId,
    // Type de classifieur : une valeur inconnue (fichier édité à la main) est
    // RAMENÉE au défaut documenté `chat` — jamais un troisième comportement
    // implicite. Une config antérieure (sans le champ) reste donc `chat`.
    classifierType: isClassifierType(routing.classifierType) ? routing.classifierType : d.classifierType,
    systemOneModelId: routing.systemOneModelId ?? d.systemOneModelId,
  };
}

function createDefaultProjectMode(): ProjectModeConfig {
  return {
    code: { modelId: null },
    harness: { modelId: null, enabled: false,
      config: { agents: [], synthesize: true, agentTimeout: 600, agentMaxTimeout: 1800, maxTasks: 20 },
      routing: createDefaultRoutingConfig() },
    activeMode: "code",
  };
}

// Défauts du bloc concurrency (factored pour getConcurrencyConfig/setConcurrencyConfig)
const DEFAULT_CONCURRENCY: ModelLibrary["concurrency"] = {
  maxLLMSlots: 3,
  providerMaxLLMSlots: {},
  queueTimeoutMs: DEFAULT_QUEUE_TIMEOUT_MS,
  streamSilenceTimeoutMs: DEFAULT_STREAM_SILENCE_TIMEOUT_MS,
  agentHardTimeoutMs: DEFAULT_AGENT_HARD_TIMEOUT_MS,
};

/**
 * Migration CONSERVATRICE du délai d'attente en file persisté : une valeur
 * égale à l'ancien défaut (600 000 ms = 10 min) est considérée comme « jamais
 * personnalisée » et alignée sur le nouveau défaut (1 h) ; toute autre valeur
 * (ex. 30 min, 90 min) est un choix explicite de l'utilisateur et reste
 * INCHANGÉE. Pure, sans exception, idempotente (après alignement la valeur
 * n'est plus l'ancien défaut).
 */
function migrateLegacyQueueTimeout(value: number): number {
  return value === LEGACY_DEFAULT_QUEUE_TIMEOUT_MS ? DEFAULT_QUEUE_TIMEOUT_MS : value;
}

/**
 * Normalise le bloc concurrency issu du disque (migration/rétro-compatibilité).
 * Garantit que `providerMaxLLMSlots` existe toujours ({} par défaut) et que
 * toutes les valeurs sont des entiers valides — une config legacy sans map,
 * ou avec des entrées corrompues, est réparée sans rejet.
 *
 * Migration « attente en file » : l'ancien défaut était 600 000 ms (10 min).
 * Une valeur stockée EXACTEMENT égale à cet ancien défaut est traitée comme
 * « non personnalisée » → alignée sur le nouveau défaut (1 h), sinon le choix
 * explicite de l'utilisateur est préservé. Idempotent : après alignement la
 * valeur n'est plus 600 000, donc les chargements suivants ne la retouchent pas.
 */
function normalizeConcurrency(c: any): ModelLibrary["concurrency"] {
  if (!c || typeof c !== "object") {
    return { ...DEFAULT_CONCURRENCY, providerMaxLLMSlots: {} };
  }
  const providerMaxLLMSlots: Record<string, number> = {};
  if (c.providerMaxLLMSlots && typeof c.providerMaxLLMSlots === "object" && !Array.isArray(c.providerMaxLLMSlots)) {
    for (const [key, value] of Object.entries(c.providerMaxLLMSlots)) {
      // Clés réservées JS : jamais acceptées (protection pollution de prototype).
      if (typeof key !== "string" || !key || key === "__proto__" || key === "constructor" || key === "prototype") continue;
      // Valeurs > 0 uniquement (entiers) : toute entrée invalide est ignorée.
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1) continue;
      providerMaxLLMSlots[key] = value;
    }
  }
  return {
    maxLLMSlots: typeof c.maxLLMSlots === "number" && c.maxLLMSlots > 0 ? c.maxLLMSlots : DEFAULT_CONCURRENCY.maxLLMSlots,
    // Délai de file : entier dans [5 s, 12 h], sinon repli sur le défaut ;
    // l'ancien défaut (10 min) est migré vers le nouveau (cf. commentaire ci-dessus).
    queueTimeoutMs:
      typeof c.queueTimeoutMs === "number" &&
      Number.isInteger(c.queueTimeoutMs) &&
      c.queueTimeoutMs >= MIN_QUEUE_TIMEOUT_MS &&
      c.queueTimeoutMs <= MAX_QUEUE_TIMEOUT_MS
        ? migrateLegacyQueueTimeout(c.queueTimeoutMs)
        : DEFAULT_CONCURRENCY.queueTimeoutMs,
    // Détecteur de silence de flux : délai valide (0 = illimité) sinon défaut.
    streamSilenceTimeoutMs: sanitizeStreamSilenceTimeoutMs(c.streamSilenceTimeoutMs),
    // Garde-fou de dernier recours : 0 = désactivé (défaut), sinon valide.
    agentHardTimeoutMs: sanitizeAgentHardTimeoutMs(c.agentHardTimeoutMs),
    providerMaxLLMSlots,
  };
}

function getDefaultLibrary(): ModelLibrary {
  return {
    models: [],
    defaultModelId: null,
    commitModelId: null,
    visionModelId: null,
    audioModelId: null,
    librarianModelId: null,
    projectModes: {},
    concurrency: {
      maxLLMSlots: 3,
      providerMaxLLMSlots: {},
      queueTimeoutMs: DEFAULT_QUEUE_TIMEOUT_MS,
      streamSilenceTimeoutMs: DEFAULT_STREAM_SILENCE_TIMEOUT_MS,
      agentHardTimeoutMs: DEFAULT_AGENT_HARD_TIMEOUT_MS,
    },
  };
}

// ── Persistence ──────────────────────────────────────

function ensureDataDir(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

// ── Cache de lecture ─────────────────────────────────
//
// `loadModelLibrary()` est appelé ~40 fois par tour de chat (session.ts,
// routes/agent.ts…). Sans cache, chaque appel relisait ET re-parsait le fichier
// puis rejouait `migrateLibrary()`.
//
// Patron (identique à `catalog-store.ts` de Switchy) : cache invalidé par
// `mtime` + `taille`. ⚠️ Intégrité PRÉSERVÉE : le cache n'est consulté qu'après
// une empreinte qui a CHANGÉ si le fichier a changé ; sur toute autre situation
// (empreinte indisponible, fichier absent) on repasse par `readStateJson`, qui
// lève `StorageCorruptError` sur un fichier illisible. Un fichier corrompu ne
// peut donc jamais être « masqué » par une valeur périmée.
let libraryCache: { mtimeMs: number; size: number; data: ModelLibrary } | null = null;

/**
 * Empreinte du fichier de bibliothèque, ou `null` si elle n'est pas
 * disponible (fichier absent, `fs` simulé sans `statSync`…). Dans ce cas
 * AUCUN cache n'est servi : la lecture reste stricte.
 */
function libraryFileSignature(): { mtimeMs: number; size: number } | null {
  try {
    const st = statSync(LIBRARY_FILE);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

/** Réinitialise le cache de lecture (outil de test). */
export function resetModelLibraryCache(): void {
  libraryCache = null;
}

export function loadModelLibrary(): ModelLibrary {
  ensureDataDir();
  const signature = libraryFileSignature();
  if (signature && libraryCache &&
      libraryCache.mtimeMs === signature.mtimeMs &&
      libraryCache.size === signature.size) {
    return libraryCache.data;
  }
  // ⚠️ `readStateJson` lève `StorageCorruptError` quand `model-library.json`
  // EXISTE mais est illisible. L'ancien « console.error + getDefaultLibrary() »
  // rendait une bibliothèque VIDE : le premier enregistrement suivant (ajout
  // d'un modèle, changement de modèle par défaut…) écrasait définitivement les
  // providers et les modèles de l'utilisateur. Fichier absent = premier
  // démarrage : là, et seulement là, le défaut est légitime.
  const data = readStateJson(LIBRARY_FILE);
  if (data === null) return getDefaultLibrary();
  const library = migrateLibrary(data);
  // Cache seulement si l'empreinte correspond AU fichier qu'on vient de lire.
  libraryCache = signature ? { ...signature, data: library } : null;
  return library;
}

export function saveModelLibrary(library: ModelLibrary): void {
  ensureDataDir();
  // Écriture atomique (tmp + rename) : un crash pendant l'écriture ne peut plus
  // laisser un fichier tronqué (= bibliothèque vide au démarrage suivant).
  writeFileAtomicSync(LIBRARY_FILE, JSON.stringify(library, null, 2));
  // Invalidation EXPLICITE : le `rename` a pu conserver une `mtime` à la
  // granularité de la milliseconde, identique à celle du cache.
  libraryCache = null;
}

// ── Concurrency config ─────────────────────────────

export function getConcurrencyConfig(): ModelLibrary["concurrency"] {
  const lib = loadModelLibrary();
  // migrateLibrary garantit un bloc normalisé ; fallback défensif inchangé.
  return lib.concurrency || { ...DEFAULT_CONCURRENCY, providerMaxLLMSlots: {} };
}

export async function setConcurrencyConfig(config: {
  maxLLMSlots?: number;
  providerMaxLLMSlots?: Record<string, number>;
  queueTimeoutMs?: number;
  streamSilenceTimeoutMs?: number;
  agentHardTimeoutMs?: number;
}) {
  const lib = loadModelLibrary();
  if (!lib.concurrency) lib.concurrency = { ...DEFAULT_CONCURRENCY, providerMaxLLMSlots: {} };
  if (config.maxLLMSlots !== undefined && config.maxLLMSlots > 0) lib.concurrency.maxLLMSlots = config.maxLLMSlots;
  // Délai de file : entier dans [5 s, 12 h], sinon repli sur le défaut.
  if (config.queueTimeoutMs !== undefined) {
    const valid =
      typeof config.queueTimeoutMs === "number" &&
      Number.isInteger(config.queueTimeoutMs) &&
      config.queueTimeoutMs >= MIN_QUEUE_TIMEOUT_MS &&
      config.queueTimeoutMs <= MAX_QUEUE_TIMEOUT_MS;
    lib.concurrency.queueTimeoutMs = valid ? config.queueTimeoutMs : DEFAULT_QUEUE_TIMEOUT_MS;
  }
  // Détecteur de silence de flux + garde-fou de dernier recours : normalisés
  // (valeur invalide = repli sur le défaut, jamais d'exception).
  if (config.streamSilenceTimeoutMs !== undefined) {
    lib.concurrency.streamSilenceTimeoutMs = sanitizeStreamSilenceTimeoutMs(config.streamSilenceTimeoutMs);
  }
  if (config.agentHardTimeoutMs !== undefined) {
    lib.concurrency.agentHardTimeoutMs = sanitizeAgentHardTimeoutMs(config.agentHardTimeoutMs);
  }
  // Map de limites par provider : remplacée ENTIÈREMENT quand fournie
  // (permet de supprimer un override), inchangée sinon (update partiel).
  if (config.providerMaxLLMSlots !== undefined) {
    const sanitized: Record<string, number> = {};
    for (const [key, value] of Object.entries(config.providerMaxLLMSlots || {})) {
      if (typeof key !== "string" || !key || key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1) continue;
      sanitized[key] = value;
    }
    lib.concurrency.providerMaxLLMSlots = sanitized;
  }
  saveModelLibrary(lib);
  // Sync with the runtime manager
  const { concurrencyManager } = await import("./concurrency.js");
  concurrencyManager.setConfig(lib.concurrency);
  return lib.concurrency;
}

// ── Migration ─────────────────────────────────────────

// Exporté pour les tests de migration (pure function, pas d'I/O).
export function migrateLibrary(data: any): ModelLibrary {
  // If it's the old format (has "modes" key), migrate
  if (data.modes && !data.models) {
    return migrateFromOldFormat(data);
  }

  const lib: ModelLibrary = {
    models: (data.models || []).map(migrateModel),
    defaultModelId: data.defaultModelId || null,
    commitModelId: data.commitModelId || null,
    visionModelId: data.visionModelId || null,
    audioModelId: data.audioModelId || null,
    librarianModelId: data.librarianModelId || null,
    projectModes: {},
    // Normalisation systématique : providerMaxLLMSlots existe toujours ({}).
    concurrency: normalizeConcurrency(data.concurrency),
  };

  // Réglage GLOBAL de la marge de sortie : conservé seulement s'il est valide
  // (entier ≥ 0). Absent ou invalide ⇒ clé omise = calcul automatique.
  if (typeof data.sortieMarge === "number" && Number.isFinite(data.sortieMarge) && data.sortieMarge >= 0) {
    lib.sortieMarge = Math.floor(data.sortieMarge);
  }

  // Migrate project modes
  if (data.projectModes) {
    for (const [projectId, pm] of Object.entries(data.projectModes)) {
      lib.projectModes[projectId] = migrateProjectMode(pm as any);
    }
  }

  return lib;
}

function migrateFromOldFormat(data: any): ModelLibrary {
  const lib: ModelLibrary = { models: [], defaultModelId: null, commitModelId: null, visionModelId: null, audioModelId: null, librarianModelId: null, projectModes: {}, concurrency: normalizeConcurrency(undefined) };

  // Collect all unique models from all modes
  const seenIds = new Set<string>();
  for (const modeConfig of Object.values(data.modes || {})) {
    const mc = modeConfig as any;
    for (const entry of (mc?.models || [])) {
      if (!seenIds.has(entry.id)) {
        seenIds.add(entry.id);
        lib.models.push(migrateModel({
          ...entry,
          // Old format stored provider as a string, need to figure out providerId
          providerId: entry.provider || "ollama",
        }));
      }
    }
  }

  // Set first model as default
  if (lib.models.length > 0) {
    lib.defaultModelId = lib.models[0].id;
  }

  return lib;
}

function migrateModel(m: any): RegisteredModel {
  const model: RegisteredModel = {
    id: m.id || makeModelId(m.providerId || m.provider || UNKNOWN_PROVIDER, m.modelId || ""),
    providerId: m.providerId || m.provider || UNKNOWN_PROVIDER,
    modelId: m.modelId || m.name || "",
    name: m.name || m.modelId || "",
    isDefault: m.isDefault || false,
    reasoning: m.reasoning ?? inferReasoning(m.modelId || m.name || "", m.family),
    vision: m.vision ?? inferVision(m.modelId || m.name || "", m.family),
    audio: m.audio ?? inferAudio(m.modelId || m.name || "", m.family),
    contextWindow: m.contextWindow || inferContextWindow(m.modelId || m.name || "", m.family),
    maxTokens: m.maxTokens || 16384,
    // Overrides manuels : "auto" par défaut pour rester sur l'inférence existante
    visionOverride: m.visionOverride || "auto",
    audioOverride: m.audioOverride || "auto",
    reasoningOverride: m.reasoningOverride || "auto",
  };
  // Niveaux de réflexion découverts via le provider (facultatif, best-effort)
  if (Array.isArray(m.reasoningLevels)) {
    const levels = m.reasoningLevels.filter((l: unknown): l is string => typeof l === "string" && l.length > 0);
    if (levels.length > 0) model.reasoningLevels = levels;
  }
  if (typeof m.reasoningDefault === "string") model.reasoningDefault = m.reasoningDefault;
  // `thinkingLevel` conservé SEULEMENT s'il est valide ; absent/invalide → clé
  // OMISE = « défaut » (le niveau de réflexion du MODE s'applique). Rétro-compatible :
  // une config historique sans thinkingLevel reste valide.
  if (isThinkingLevel(m.thinkingLevel)) model.thinkingLevel = m.thinkingLevel;
  return model;
}

/** Inférence « prudente » des modèles audio (la plupart des LLM n'ont pas d'entrée audio). */
export function inferAudio(modelId: string, family?: string): boolean {
  const name = (family || modelId).toLowerCase();
  return /whisper|tts|speech|audio|omni|gemini.*audio|qwen.*audio|qwen2[._-]?audio|qwen2[._-]?omni/i.test(name);
}

function migrateProjectMode(pm: any): ProjectModeConfig {
  const d = createDefaultProjectMode();
  // Le mode plan a été retiré du backend. Si un projet l'utilisait encore,
  // on le bascule vers le mode code (comportement par défaut).
  if (pm?.plan?.enabled === true) {
    console.warn("[model-library] Migration: le mode plan a été retiré. Le projet était configuré avec plan.enabled=true ; bascule vers le mode code.");
  }
  return {
    code: { modelId: pm?.code?.modelId ?? d.code.modelId },
    harness: {
      modelId: pm?.harness?.modelId ?? d.harness.modelId,
      enabled: pm?.harness?.enabled ?? d.harness.enabled,
      config: {
        agents: pm?.harness?.config?.agents ?? [],
        synthesize: pm?.harness?.config?.synthesize ?? true,
        agentTimeout: pm?.harness?.config?.agentTimeout ?? 600,
        agentMaxTimeout: pm?.harness?.config?.agentMaxTimeout ?? 1800,
        maxTasks: pm?.harness?.config?.maxTasks ?? 20,
      },
      routing: normalizeRoutingConfig(pm?.harness?.routing ?? migrateRoutingConfig(pm)),
    },
    // Rétro-compatibilité : les anciens fichiers n'ont pas le champ activeMode.
    // On dérive le défaut de harness.enabled : un projet existant avec le routing
    // activé (harness.enabled=true) migre vers "harness" pour préserver le routing.
    // Si le champ existe déjà, on le conserve (validé "harness" | "code", sinon fallback).
    activeMode:
      pm?.activeMode === "harness" || pm?.activeMode === "code"
        ? pm.activeMode
        : (pm?.harness?.enabled === true ? "harness" : "code"),
  };
}

/**
 * Migration best-effort de l'ancienne config `harness.config.agents` vers le
 * nouveau `RoutingConfig`. On ne supprime rien : la config legacy reste en place.
 * Mapping retenu : architect → complex, code-reviewer/security-reviewer → review.
 */
function migrateRoutingConfig(pm: any): RoutingConfig {
  const routing = createDefaultRoutingConfig();
  const agents = pm?.harness?.config?.agents;
  if (!Array.isArray(agents)) return routing;

  for (const agent of agents) {
    if (!agent?.modelId) continue;
    if (agent.role === "architect") {
      // Premier modèle d'architecte trouvé → catégorie complex.
      if (!routing.complex.modelId) routing.complex.modelId = agent.modelId;
    } else if (agent.role === "code-reviewer" || agent.role === "security-reviewer") {
      // Premier modèle de reviewer trouvé → catégorie review.
      if (!routing.review.modelId) routing.review.modelId = agent.modelId;
    }
  }

  return routing;
}

// ── Helpers ───────────────────────────────────────────

export function makeModelId(providerId: string, modelId: string): string {
  return `${providerId}__${modelId}`.replace(/[^a-zA-Z0-9_\-:]/g, "_");
}

export function getModel(library: ModelLibrary, modelId: string): RegisteredModel | undefined {
  return library.models.find((m) => m.id === modelId);
}

export function getDefaultModel(library: ModelLibrary): RegisteredModel | undefined {
  if (library.defaultModelId) {
    const m = library.models.find((m) => m.id === library.defaultModelId);
    if (m) return m;
  }
  // Fall back to first model
  return library.models[0];
}

export function getCommitModel(library: ModelLibrary): RegisteredModel | undefined {
  if (library.commitModelId) {
    const m = library.models.find((m) => m.id === library.commitModelId);
    if (m) return m;
  }
  return getDefaultModel(library);
}

/** Get the librarian model for doc synthesis (falls back to default) */
export function getLibrarianModel(library: ModelLibrary): RegisteredModel | undefined {
  if (library.librarianModelId) {
    const m = library.models.find((m) => m.id === library.librarianModelId);
    if (m) return m;
  }
  return getDefaultModel(library);
}

/** Set the librarian model id */
export function setLibrarianModelId(id: string | null): ModelLibrary {
  const library = loadModelLibrary();
  library.librarianModelId = id;
  saveModelLibrary(library);
  return library;
}

export function getModeModel(library: ModelLibrary, projectId: string, mode: AgentMode): RegisteredModel | undefined {
  const pm = library.projectModes[projectId] || createDefaultProjectMode();
  const modeConfig = pm[mode];
  const modelId = modeConfig?.modelId;
  if (modelId) {
    const m = library.models.find((m) => m.id === modelId);
    if (m) return m;
  }
  // Fall back to default model
  return getDefaultModel(library);
}

// ── Résolution du modèle de la SESSION (garde-fou « modèle fantôme ») ──

/**
 * Sentinelle « fournisseur inconnu » : MÊME valeur que le SDK Pi (le libellé
 * « No API key found for the selected model » n'apparaît QUE pour ce provider).
 * Utilisée par `migrateModel` quand une entrée n'a pas de `providerId`.
 */
export const UNKNOWN_PROVIDER = "unknown";

/** Forme minimale du modèle de session (celle que expose `getSessionInfo`). */
export interface SessionModelLike {
  provider?: string | null;
  id?: string | null;
  modelId?: string | null;
}

export interface SessionModelState {
  /** Le modèle de la session est-il réellement utilisable ? */
  modelResolved: boolean;
  /** Explication lisible quand `modelResolved === false` (absente sinon). */
  modelError?: string;
}

/**
 * Le modèle de la session est-il RÉSOLU ? (fonction PURE — testable sans SDK)
 *
 * Trois cas de « modèle fantôme », ceux qui mènent au « No API key found for the
 * selected model » du SDK :
 *   1. aucun modèle appliqué (`null` / `undefined`) ;
 *   2. fournisseur sentinelle `unknown` (entrée migrée sans `providerId`, ou
 *      repli du SDK) ;
 *   3. `provider/modelId` absent de la bibliothèque (lien projet↔modèle
 *      orphelin : fournisseur ou modèle supprimé, `modelId` invalide écrit
 *      avant la validation de `PUT /mode`).
 *
 * ⚠️ Bibliothèque VIDE : aucun référentiel pour juger l'appartenance — on ne
 * condamne alors que les cas 1 et 2 (pas de faux « introuvable » pour un modèle
 * venu d'un `models.json` non géré par Pi-Web).
 */
export function resolveSessionModelState(
  model: SessionModelLike | null | undefined,
  library: ModelLibrary | null | undefined,
): SessionModelState {
  const provider = typeof model?.provider === "string" ? model.provider : "";
  const rawId =
    typeof model?.id === "string" && model.id
      ? model.id
      : typeof model?.modelId === "string"
        ? model.modelId
        : "";

  if (!model || (!provider && !rawId)) {
    return {
      modelResolved: false,
      modelError: "Aucun modèle appliqué à la session — choisir un modèle dans la bibliothèque",
    };
  }
  if (!rawId) {
    return {
      modelResolved: false,
      modelError: `Modèle sans identifiant (fournisseur « ${provider} ») — choisir un modèle dans la bibliothèque`,
    };
  }
  if (provider === UNKNOWN_PROVIDER) {
    return {
      modelResolved: false,
      modelError: `Modèle « ${rawId} » sans fournisseur (inconnu) — choisir un modèle dans la bibliothèque`,
    };
  }

  const models = library?.models ?? [];
  if (models.length > 0) {
    const found = models.some(
      (m) => (m.modelId === rawId || m.id === rawId) && (!provider || m.providerId === provider),
    );
    if (!found) {
      return {
        modelResolved: false,
        modelError: `Modèle « ${provider ? `${provider}/` : ""}${rawId} » introuvable dans la bibliothèque — choisir un modèle`,
      };
    }
  }

  return { modelResolved: true };
}

export function getProjectModeConfig(library: ModelLibrary, projectId: string): ProjectModeConfig {
  return library.projectModes[projectId] || createDefaultProjectMode();
}

/** Récupère la config de routage d'un projet (fallback sur la config par défaut). */
export function getProjectRoutingConfig(library: ModelLibrary, projectId: string): RoutingConfig {
  const pm = getProjectModeConfig(library, projectId);
  if (pm.harness?.routing) return pm.harness.routing;
  return createDefaultRoutingConfig();
}

/** Remplace la config de routage d'un projet. */
export function setProjectRoutingConfig(projectId: string, routing: RoutingConfig): ModelLibrary {
  const library = loadModelLibrary();
  if (!library.projectModes[projectId]) {
    library.projectModes[projectId] = createDefaultProjectMode();
  }
  library.projectModes[projectId].harness.routing = routing;
  saveModelLibrary(library);
  return library;
}

/**
 * Copie PROFONDE d'une config de routage (aucun objet partagé entre projets).
 * Les 4 catégories sont des objets à part : les partager rendrait toute
 * modification d'un projet visible sur les autres.
 */
export function cloneRoutingConfig(routing: RoutingConfig): RoutingConfig {
  return {
    ...routing,
    trivial: { ...routing.trivial },
    standard: { ...routing.standard },
    complex: { ...routing.complex },
    review: { ...routing.review },
  };
}

/**
 * Écrit la MÊME config de routage sur PLUSIEURS projets, **en mémoire**.
 *
 * « Appliquer à d'autres routings » : la config du projet courant est recopiée
 * sur N projets. Sémantique volontairement limitée à `harness.routing` :
 * `code`, `harness.modelId`, `harness.enabled`, `harness.config` (agents) et
 * `activeMode` de chaque projet restent INTACTS — un routage n'a pas à écraser
 * le choix de mode ou l'équipe d'un autre projet.
 *
 * ⚠️ Aucune écriture disque ici, volontairement : l'appelant enchaîne
 * `loadModelLibrary()` → `applyRoutingToLibrary()` → `saveModelLibrary()`, soit
 * UNE seule écriture du fichier → écriture ATOMIQUE du point de vue applicatif
 * (soit tous les projets reçoivent la config, soit aucun : une exception avant
 * la sauvegarde laisse le fichier inchangé).
 *
 * Validation : le payload est normalisé comme au chargement
 * (`normalizeRoutingConfig` : `thinkingLevel`/`classifierType` invalides omis
 * ou ramenés au défaut) puis les trois seuils sont bornés à [0, 1] — valeur
 * non numérique ou hors bornes → défaut. La config écrite est donc TOUJOURS
 * valide, même si l'appelant envoie un corps malformé.
 *
 * Un `modelId` inconnu de la bibliothèque est CONSERVÉ tel quel : la résolution
 * retombe alors sur le modèle par défaut (`pickModel`, routing.ts:583-590), il
 * n'y a donc pas de config cassée — cf. `routingCopyWarnings` pour
 * l'avertissement affiché à l'utilisateur AVANT l'écriture.
 *
 * @param projectIds  projets cibles (ids inconnus/vides/doublons ignorés).
 * @param routing     config source (typiquement celle du projet courant).
 * @returns `applied` = ids réellement modifiés en mémoire.
 */
export function applyRoutingToLibrary(
  library: ModelLibrary,
  projectIds: readonly string[],
  routing: unknown,
): { applied: string[] } {
  const normalized = normalizeRoutingConfig(routing);
  // Les deux seuils historiques ne sont PAS bornés par normalizeRoutingConfig
  // (il ne fait que remplacer les valeurs absentes) : on les borne ici.
  normalized.reviewRiskThreshold = normalizeConfidenceThreshold(
    normalized.reviewRiskThreshold,
    DEFAULT_ROUTING_CONFIG.reviewRiskThreshold,
  );
  normalized.confidenceThreshold = normalizeConfidenceThreshold(
    normalized.confidenceThreshold,
    DEFAULT_ROUTING_CONFIG.confidenceThreshold,
  );

  const applied: string[] = [];
  const seen = new Set<string>();
  for (const id of projectIds) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    if (!library.projectModes[id]) library.projectModes[id] = createDefaultProjectMode();
    const pm = library.projectModes[id];
    if (!pm.harness) pm.harness = createDefaultProjectMode().harness;
    pm.harness.routing = cloneRoutingConfig(normalized);
    applied.push(id);
  }
  return { applied };
}

// ── CRUD ──────────────────────────────────────────────

export function addModel(entry: Omit<RegisteredModel, "id">): ModelLibrary {
  const library = loadModelLibrary();
  const id = makeModelId(entry.providerId, entry.modelId);
  const idx = library.models.findIndex((m) => m.id === id);
  const model: RegisteredModel = { ...entry, id };

  if (idx >= 0) {
    library.models[idx] = model;
  } else {
    library.models.push(model);
  }

  // If this is the first model or marked as default, set it as default
  if (model.isDefault || library.models.length === 1) {
    library.models.forEach((m) => (m.isDefault = m.id === id));
    library.defaultModelId = id;
  }

  saveModelLibrary(library);
  return library;
}

export function addModels(entries: Omit<RegisteredModel, "id">[]): ModelLibrary {
  let library = loadModelLibrary();
  for (const entry of entries) {
    const id = makeModelId(entry.providerId, entry.modelId);
    const idx = library.models.findIndex((m) => m.id === id);
    const model: RegisteredModel = { ...entry, id };
    if (idx >= 0) {
      library.models[idx] = model;
    } else {
      library.models.push(model);
    }
    if (model.isDefault || library.models.length === 1) {
      library.models.forEach((m) => (m.isDefault = m.id === id));
      library.defaultModelId = id;
    }
  }
  saveModelLibrary(library);
  return library;
}

export function updateModel(id: string, updates: Partial<RegisteredModel>): ModelLibrary {
  const library = loadModelLibrary();
  const idx = library.models.findIndex((m) => m.id === id);
  if (idx < 0) throw new Error(`Model not found: ${id}`);

  const next = { ...library.models[idx], ...updates } as RegisteredModel;
  // `thinkingLevel` : valeur invalide ou `null` (option « défaut » de l'UI) →
  // la clé est supprimée pour laisser le niveau de réflexion du MODE s'appliquer.
  if (!isThinkingLevel((next as any).thinkingLevel)) delete (next as any).thinkingLevel;
  // `reasoningOverride` : valeur invalide → repli sur "auto" (détection).
  if (next.reasoningOverride && !["auto", "yes", "no"].includes(next.reasoningOverride)) {
    next.reasoningOverride = "auto";
  }
  library.models[idx] = next;

  // If setting as default, unset others
  if (updates.isDefault) {
    library.models.forEach((m) => (m.isDefault = m.id === id));
    library.defaultModelId = id;
  }

  saveModelLibrary(library);
  return library;
}

export function removeModel(id: string): ModelLibrary {
  const library = loadModelLibrary();
  library.models = library.models.filter((m) => m.id !== id);

  // If we removed the default model, pick a new default
  if (library.defaultModelId === id) {
    library.defaultModelId = library.models[0]?.id || null;
    if (library.defaultModelId && library.models.length > 0) {
      library.models[0].isDefault = true;
    }
  }

  // Clean up project mode references (tous les modes)
  for (const projectId of Object.keys(library.projectModes)) {
    const pm = library.projectModes[projectId];
    if (pm.code.modelId === id) pm.code.modelId = null;
    if (pm.harness.modelId === id) pm.harness.modelId = null;

    // Nettoyage des références de routage par catégorie (ajout R1).
    const routing = pm.harness?.routing;
    if (routing) {
      for (const category of ["trivial", "standard", "complex", "review"] as const) {
        if (routing[category].modelId === id) routing[category].modelId = null;
      }
      if (routing.classifierModelId === id) routing.classifierModelId = null;
      // Le classifieur System One a son PROPRE modèle : il doit être nettoyé
      // comme les autres, sinon un modèle supprimé resterait référencé.
      if (routing.systemOneModelId === id) routing.systemOneModelId = null;
    }
  }

  // Clean up global model references (BUG-06 + BUG-32 fix)
  if (library.visionModelId === id) library.visionModelId = null;
  if (library.audioModelId === id) library.audioModelId = null;
  if (library.commitModelId === id) library.commitModelId = null;
  if (library.librarianModelId === id) library.librarianModelId = null;

  saveModelLibrary(library);
  return library;
}

export function setDefaultModel(id: string): ModelLibrary {
  const library = loadModelLibrary();
  if (!library.models.find((m) => m.id === id)) throw new Error(`Model not found: ${id}`);
  library.defaultModelId = id;
  library.models.forEach((m) => (m.isDefault = m.id === id));
  saveModelLibrary(library);
  return library;
}

export function setProjectModeModel(projectId: string, mode: AgentMode, modelId: string | null): ModelLibrary {
  const library = loadModelLibrary();
  if (!library.projectModes[projectId]) {
    library.projectModes[projectId] = createDefaultProjectMode();
  }
  (library.projectModes[projectId] as any)[mode].modelId = modelId;
  saveModelLibrary(library);
  return library;
}

/**
 * Persiste le mode actif d'un projet ("code" | "harness") sur disque.
 * Survit au redémarrage du backend et au reboot/upgrade du conteneur.
 */
export function setProjectActiveMode(projectId: string, mode: "code" | "harness"): ModelLibrary {
  const library = loadModelLibrary();
  if (!library.projectModes[projectId]) {
    library.projectModes[projectId] = createDefaultProjectMode();
  }
  library.projectModes[projectId].activeMode = mode;
  saveModelLibrary(library);
  return library;
}

export function setProjectModeEnabled(projectId: string, mode: "review" | "harness", enabled: boolean): ModelLibrary {
  const library = loadModelLibrary();
  if (!library.projectModes[projectId]) {
    library.projectModes[projectId] = createDefaultProjectMode();
  }
  (library.projectModes[projectId] as any)[mode].enabled = enabled;
  saveModelLibrary(library);
  return library;
}

export function setProjectModeHarnessConfig(
  projectId: string,
  config: {
    agents?: { role: string; description?: string; modelId: string | null; enabled: boolean; systemPrompt?: string; tools?: string[] }[];
    synthesize?: boolean;
    agentTimeout?: number;
    agentMaxTimeout?: number;
    maxTasks?: number;
  }
): ModelLibrary {
  const library = loadModelLibrary();
  if (!library.projectModes[projectId]) {
    library.projectModes[projectId] = createDefaultProjectMode();
  }
  const harness = (library.projectModes[projectId] as any).harness;
  if (!harness.config) harness.config = { agents: [], synthesize: true, agentTimeout: 600, agentMaxTimeout: 1800, maxTasks: 20 };
  if (config.agents !== undefined) harness.config.agents = config.agents;
  if (config.synthesize !== undefined) harness.config.synthesize = config.synthesize;
  if (config.agentTimeout !== undefined) harness.config.agentTimeout = config.agentTimeout;
  if (config.agentMaxTimeout !== undefined) harness.config.agentMaxTimeout = config.agentMaxTimeout;
  if (config.maxTasks !== undefined) harness.config.maxTasks = Math.max(1, Math.min(50, config.maxTasks));
  saveModelLibrary(library);
  return library;
}

/** Clean up project mode configs for deleted projects */
export function cleanupProjectModes(projectId: string): void {
  const library = loadModelLibrary();
  delete library.projectModes[projectId];
  saveModelLibrary(library);
}