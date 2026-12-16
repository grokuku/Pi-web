import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "..", "..", ".data");
const PROVIDERS_FILE = path.join(DATA_DIR, "providers.json");

// ── Types ────────────────────────────────────────────

export type ProviderType = "ollama" | "openai-compatible" | "openai-responses" | "anthropic" | "google";

export interface ProviderConfig {
  id: string;
  name: string;           // custom display name
  type: ProviderType;
  baseUrl: string;
  apiKey?: string;         // encrypted/stored, empty for ollama
  /**
   * Nombre max d'appels LLM menés en PARALLÈLE vers ce provider (source de
   * vérité du limiteur de concurrence ; défaut 3). Les appels en trop attendent
   * leur tour dans la file du provider.
   */
  maxConcurrentCalls?: number;
  /** Discovered models from last test/scan */
  discoveredModels?: DiscoveredModel[];
  /** Connection status from last test */
  connectionStatus?: "ok" | "error" | "untested";
  connectionError?: string;
  lastTestedAt?: string;
}

// ── Limite de concurrence LLM par provider ────────────
// Source de vérité : le champ `maxConcurrentCalls` porté par l'enregistrement
// du provider (un provider supprimé/renommé n'y laisse donc pas d'entrée
// orpheline, contrairement à une map séparée). Le moteur de concurrence consomme
// la map dérivée `concurrency.providerMaxLLMSlots` de model-library.json,
// resynchronisée depuis les providers au démarrage et après chaque
// création/mise à jour/suppression (voir syncConcurrencyProviderLimits).

export const DEFAULT_MAX_CONCURRENT_CALLS = 3;
/** Plafond haut (miroir de MAX_SLOTS côté route concurrency). */
export const MAX_CONCURRENT_CALLS = 100_000;

export interface DiscoveredModel {
  id: string;              // model ID on the provider (e.g., "glm-5.1:cloud")
  name: string;            // display name
  size?: number;            // file size in bytes (for Ollama)
  quantization?: string;   // e.g., "Q4_K_M"
  family?: string;         // model family (e.g., "llama", "gemma")
  /** Detected from provider API – takes precedence over heuristics */
  contextWindow?: number;  // real context window in tokens (from model_info)
  /** Plafond de tokens en sortie déclaré par le provider (`max_completion_tokens`…). */
  maxTokens?: number;
  reasoning?: boolean;     // real reasoning support
  vision?: boolean;        // real vision support
  /** Niveaux de réflexion supportés / défaut (Ollama /api/show → objet `thinking`). */
  reasoningLevels?: string[];
  reasoningDefault?: string;
}

/** Vue publique d'un provider : la clé API n'est jamais renvoyée. */
export type PublicProviderConfig = Omit<ProviderConfig, "apiKey"> & {
  hasApiKey: boolean;
};

/** Masque la clé API réelle en la remplaçant par un booléen hasApiKey. */
export function toPublicProvider(provider: ProviderConfig): PublicProviderConfig {
  const { apiKey, ...rest } = provider;
  return { ...rest, hasApiKey: !!apiKey };
}

// ── Provider type presets ────────────────────────────

export const PROVIDER_PRESETS: Record<ProviderType, {
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  apiType: string;
  description: string;
}> = {
  ollama: {
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresApiKey: false,
    apiType: "openai-completions",
    description: "Ollama (local or remote server)",
  },
  "openai-compatible": {
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    apiType: "openai-completions",
    description: "OpenAI-compatible API (DeepSeek, Groq, etc.)",
  },
  // API « Responses » (`POST {baseUrl}/responses`) : même hôte, autre contrat
  // HTTP. L'identifiant `openai-responses` est un `KnownApi` du SDK Pi
  // (pi-ai `api/openai-responses.js`), donc écrit tel quel dans models.json.
  "openai-responses": {
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    apiType: "openai-responses",
    description: "OpenAI Responses API (POST /responses, e.g. Switchy)",
  },
  anthropic: {
    defaultBaseUrl: "https://api.anthropic.com",
    requiresApiKey: true,
    // Identifiants d'API enregistrés par le SDK Pi (≥ 0.87) : "anthropic" et
    // "google" n'existent pas → « No API provider registered for api ».
    apiType: "anthropic-messages",
    description: "Anthropic Claude API",
  },
  google: {
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresApiKey: true,
    apiType: "google-generative-ai",
    description: "Google Gemini API",
  },
};

// ── Persistence ──────────────────────────────────────

function ensureDataDir(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

export function loadProviders(): ProviderConfig[] {
  try {
    ensureDataDir();
    if (existsSync(PROVIDERS_FILE)) {
      const data = JSON.parse(readFileSync(PROVIDERS_FILE, "utf-8"));
      return (data.providers || []).map(migrateProvider);
    }
  } catch (e) {
    console.error("[providers] Failed to load:", e);
  }
  return [];
}

export function saveProviders(providers: ProviderConfig[]): void {
  ensureDataDir();
  writeFileSync(PROVIDERS_FILE, JSON.stringify({ providers }, null, 2));
}

function migrateProvider(p: any): ProviderConfig {
  return {
    id: p.id || "",
    name: p.name || p.id || "",
    type: p.type || "ollama",
    baseUrl: p.baseUrl || "",
    apiKey: p.apiKey,
    discoveredModels: p.discoveredModels || [],
    connectionStatus: p.connectionStatus || "untested",
    connectionError: p.connectionError,
    lastTestedAt: p.lastTestedAt,
    // Conservée telle quelle : l'absence de valeur = héritage du défaut (3),
    // appliqué par getProviderMaxConcurrentCalls / la synchronisation.
    maxConcurrentCalls: p.maxConcurrentCalls,
  };
}

/** Entier sûr dans [1, MAX_CONCURRENT_CALLS], sinon undefined (absent/invalide). */
export function normalizeMaxConcurrentCalls(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return undefined;
  if (value < 1 || value > MAX_CONCURRENT_CALLS) return undefined;
  return value;
}

/** Limite LLM effective d'un provider : champ dédié sinon défaut (3). */
export function getProviderMaxConcurrentCalls(provider: ProviderConfig): number {
  return normalizeMaxConcurrentCalls(provider.maxConcurrentCalls) ?? DEFAULT_MAX_CONCURRENT_CALLS;
}

/**
 * Synchronise la map moteur `concurrency.providerMaxLLMSlots` (model-library)
 * depuis les enregistrements de providers (SOURCE DE VÉRITÉ).
 *
 * Migration / rétro-compatibilité : un provider sans `maxConcurrentCalls`
 * reprend l'override historique `providerMaxLLMSlots[p.id]` s'il existe, sinon
 * le défaut 3 ; cette valeur est alors persistée sur le provider. Les entrées
 * de providers ABSENTS de la liste (provider d'extension, sentinelle
 * "__default__") sont conservées telles quelles. Le moteur (getEffectiveLLMLimit)
 * reste inchangé : il lit toujours `providerMaxLLMSlots[providerId] ?? défaut`.
 *
 * Idempotente : appelée au démarrage et après chaque mutation de provider.
 */
export async function syncConcurrencyProviderLimits(): Promise<void> {
  try {
    const providers = loadProviders();
    const { loadModelLibrary, saveModelLibrary } = await import("../pi/model-library.js");
    const library = loadModelLibrary();
    // Garanti par migrateLibrary, mais on reste défensif.
    if (!library.concurrency) return;
    const existing = library.concurrency.providerMaxLLMSlots ?? {};

    // 1) Migration : doter chaque provider d'une valeur explicite (reprise de
    //    l'override existant sinon défaut 3).
    let migrated = false;
    const withLimit = providers.map((p) => {
      if (normalizeMaxConcurrentCalls(p.maxConcurrentCalls) !== undefined) return p;
      const inherited = normalizeMaxConcurrentCalls(existing[p.id]);
      migrated = true;
      return { ...p, maxConcurrentCalls: inherited ?? DEFAULT_MAX_CONCURRENT_CALLS };
    });
    if (migrated) saveProviders(withLimit);

    // 2) Map moteur = entrées existantes (providers inconnus préservés) écrasées
    //    par la valeur de chaque provider connu.
    const nextMap: Record<string, number> = { ...existing };
    for (const p of withLimit) {
      nextMap[p.id] = getProviderMaxConcurrentCalls(p);
    }
    library.concurrency.providerMaxLLMSlots = nextMap;
    saveModelLibrary(library);

    // 3) Appliquer au moteur runtime.
    const { concurrencyManager } = await import("./concurrency.js");
    concurrencyManager.setConfig(library.concurrency);
  } catch (e: any) {
    console.warn("[providers] Failed to sync concurrency limits:", e?.message || e);
  }
}

// ── CRUD ──────────────────────────────────────────────

export function addProvider(config: Omit<ProviderConfig, "id" | "discoveredModels" | "connectionStatus">): ProviderConfig {
  const providers = loadProviders();
  const id = `provider_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const provider: ProviderConfig = {
    ...config,
    // Valeur par défaut explicite (3) : le champ est la source de vérité.
    maxConcurrentCalls:
      normalizeMaxConcurrentCalls(config.maxConcurrentCalls) ?? DEFAULT_MAX_CONCURRENT_CALLS,
    id,
    discoveredModels: [],
    connectionStatus: "untested",
  };
  providers.push(provider);
  saveProviders(providers);
  return provider;
}

export function updateProvider(id: string, updates: Partial<Omit<ProviderConfig, "id">>): ProviderConfig {
  const providers = loadProviders();
  const idx = providers.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error(`Provider not found: ${id}`);
  providers[idx] = { ...providers[idx], ...updates };
  saveProviders(providers);
  return providers[idx];
}

export async function deleteProvider(id: string): Promise<void> {
  const providers = loadProviders();
  const filtered = providers.filter((p) => p.id !== id);
  if (filtered.length === providers.length) throw new Error(`Provider not found: ${id}`);
  saveProviders(filtered);

  // Clean up models belonging to this provider from model library
  try {
    const { loadModelLibrary, saveModelLibrary } = await import("../pi/model-library.js");
    const library = loadModelLibrary();
    const before = library.models.length;
    library.models = library.models.filter((m: any) => m.providerId !== id);
    // Also clear default/commit if they referenced removed models
    if (library.defaultModelId && !library.models.find((m: any) => m.id === library.defaultModelId)) {
      library.defaultModelId = null;
    }
    if (library.commitModelId && !library.models.find((m: any) => m.id === library.commitModelId)) {
      library.commitModelId = null;
    }
    // Also clear vision/audio if they referenced removed models (BUG-33 fix)
    if (library.visionModelId && !library.models.find((m: any) => m.id === library.visionModelId)) {
      library.visionModelId = null;
    }
    if (library.audioModelId && !library.models.find((m: any) => m.id === library.audioModelId)) {
      library.audioModelId = null;
    }

    // Clean project mode configs (tous les modes, BUG-07 fix)
    if (library.projectModes) {
      for (const [projectId, modes] of Object.entries(library.projectModes)) {
        const m = modes as any;
        for (const mode of ["code", "review", "harness"]) {
          if (m[mode]?.modelId) {
            const stillExists = library.models.some((mod: any) => mod.id === m[mode].modelId);
            if (!stillExists) m[mode].modelId = null;
          }
        }
      }
    }
    // Limite de concurrence : le provider disparaît → retirer son entrée de la
    // map moteur (évite une entrée orpheline que la synchro ne recréera pas).
    if (library.concurrency?.providerMaxLLMSlots) {
      delete library.concurrency.providerMaxLLMSlots[id];
    }
    saveModelLibrary(library);
    console.log(`[providers] Cleaned up ${before - library.models.length} models from deleted provider ${id}`);
  } catch (e) {
    console.warn("[providers] Failed to clean up models for deleted provider:", e);
  }
}

export function getProvider(id: string): ProviderConfig | undefined {
  return loadProviders().find((p) => p.id === id);
}

/**
 * Nom LISIBLE d'un provider à partir de son id technique, pour l'AFFICHAGE
 * (carte d'erreur fournisseur) : `provider_1779417542317_igjvu` →
 * `Ollama-Cloud`. `undefined` si l'id est vide, inconnu ou si la config n'a
 * pas de nom — l'appelant n'affiche alors AUCUN nom plutôt que l'id brut.
 */
export function getProviderDisplayName(id?: string | null): string | undefined {
  if (typeof id !== "string" || !id.trim()) return undefined;
  const name = getProvider(id)?.name?.trim();
  return name || undefined;
}

export function inferReasoning(modelId: string, family?: string): boolean {
  const name = (family || modelId).toLowerCase();
  // ⚠️ HEURISTIQUE DE NOM : simple DÉFAUT, à mettre à jour au fil des sorties de modèles.
  // Ce n'est PAS la source de vérité : l'override manuel (`reasoningOverride` dans la
  // Model Library) et la détection AUTORITAIRE du provider (Ollama `POST /api/show`,
  // objet `thinking`) PRIMENT sur cette liste. Ajouts récents (doc Ollama/DeepSeek) :
  // DeepSeek v3/v3.1/v4 (mais PAS `deepseek-chat`, non-raisonneur), Qwen 3, GPT-OSS,
  // GLM 4/5 — en plus des motifs historiques (R1, QwQ, o1/o3/o4, Claude 3.5+/4,
  // Gemini 2.5, Kimi, Llama-4 Maverick, Phi-4 reasoning…).
  return /deepseek.*(?:r1|v[34])|qwq|qwen.*think|qwen-?3|openthinker|deepscaler|marco-o1|glm[-_]?[45]|glm.*think|gpt[-_]?oss|o1(?=[-_]|$)|o3(?=[-_]|$)|o4(?=[-_]|mini|$)|claude.*3[._-]?5.*sonnet|claude.*4|gemini.*2[._-]?5|gemini.*think|kimi|reason|llama-?4.*maverick|phi-?4.*reason/i.test(name);
}

/**
 * Valeur EXACTE de `reasoning_effort` qui DÉSACTIVE la réflexion côté Ollama.
 *
 * Mesuré sur Ollama Cloud (`deepseek-v4.1-flash`, `/v1/chat/completions`) : seule
 * la chaîne exacte "none" (minuscule, sans espace) coupe la réflexion. "NONE",
 * "none ", "disabled", "false"… sont acceptés SANS erreur mais laissent la
 * réflexion ACTIVE en silence (« contrôle fantôme »). Toute normalisation doit
 * donc converger sur cette valeur unique, centralisée ici.
 */
export const OLLAMA_DISABLE_REASONING_VALUE = "none";

/** Synonymes (et valeurs non-string) considérés comme « extinction » (repli sûr). */
const REASONING_OFF_ALIASES = new Set(["none", "off", "disabled", "disable", "false", "no", "0"]);

/**
 * Normalise une valeur destinée à `reasoning_effort` AVANT transmission :
 * trim + minuscules, et repli sur la valeur canonique d'extinction
 * (`OLLAMA_DISABLE_REASONING_VALUE`) pour toute valeur « équivalente à off »
 * ou NON-STRING (un nombre/booléen ferait rejeter la requête : HTTP 400).
 * Garantit qu'AUCUNE variante (casse/espaces/synonyme) ne parte telle quelle.
 */
export function normalizeReasoningEffortValue(raw: unknown): string {
  if (typeof raw !== "string") return OLLAMA_DISABLE_REASONING_VALUE;
  const v = raw.trim().toLowerCase();
  if (v === "" || REASONING_OFF_ALIASES.has(v)) return OLLAMA_DISABLE_REASONING_VALUE;
  return v;
}

/**
 * Correspondance niveau SDK → `reasoning_effort` RÉELLE d'Ollama.
 *
 * Mesuré sur Ollama Cloud (`deepseek-v4.1-flash`, POST /api/show) :
 *   thinking = { values: [false, "low", "high", "max"], default: "high" }.
 * Le provider ne déclare QUE low/high/max (+ extinction via `false`) ; "minimal",
 * "medium" et "xhigh" NE SONT PAS déclarés. On les replie donc, pour Ollama
 * UNIQUEMENT, sur le niveau déclaré le plus proche (plutôt que d'envoyer une
 * valeur non déclarée au sens arbitraire) et on coupe via la chaîne exacte "none".
 */
export const OLLAMA_THINKING_LEVEL_MAP: Record<string, string> = {
  off: OLLAMA_DISABLE_REASONING_VALUE, // "none" — seule chaîne qui coupe réellement
  minimal: "low", // non déclaré → replié sur low
  low: "low",
  medium: "high", // non déclaré → replié sur high
  high: "high",
  xhigh: "high", // non déclaré → replié sur high
  max: "max",
};

/**
 * Construit une table de niveaux NORMALISÉE : chaque valeur est la chaîne exacte
 * attendue par le provider. Mutualise la normalisation pour éviter toute
 * divergence entre les chemins d'écriture (models.json / re-register session).
 */
export function buildOllamaThinkingLevelMap(
  source: Record<string, unknown> = OLLAMA_THINKING_LEVEL_MAP,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [level, raw] of Object.entries(source)) {
    out[level] = normalizeReasoningEffortValue(raw);
  }
  return out;
}

/**
 * Options de modèle à injecter pour les providers Ollama (endpoint
 * OpenAI-compatible `/v1/chat/completions`, celui que Pi-Web utilise).
 *
 * Constat SDK (pi-ai `api/openai-completions.js`) : quand le niveau de réflexion
 * vaut "off", le SDK ne pose `reasoning_effort` QUE si `model.thinkingLevelMap.off`
 * est une chaîne (branche finale « openai »). Sans cette table, RIEN n'est envoyé —
 * or Ollama **active le thinking de lui-même** quand `reasoning_effort` est absent.
 * Le contrôle « off » est donc un contrôle FANTÔME pour Ollama. La table couvre
 * TOUS les niveaux SDK avec les valeurs RÉELLES du provider (voir
 * OLLAMA_THINKING_LEVEL_MAP) pour ne jamais envoyer de niveau « inventé ».
 * (Contournement côté Pi-Web, sans modifier le SDK.)
 */
export function ollamaReasoningModelOptions(provider: { type?: string; baseUrl?: string }): {
  thinkingLevelMap?: Record<string, string>;
} {
  return isOllamaProvider(provider) ? { thinkingLevelMap: buildOllamaThinkingLevelMap() } : {};
}

/**
 * Vocabulaire SDK des niveaux de réflexion (miroir de `THINKING_LEVELS` côté
 * frontend, `types.ts`) — sert de référence commune pour la lecture des niveaux
 * DÉCLARÉS par les providers compatibles OpenAI.
 */
const SDK_THINKING_LEVELS: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Ordre d'INTENSITÉ (croissant) utilisé pour replier un niveau non déclaré. */
const THINKING_INTENSITY_ORDER: readonly string[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * Normalise une valeur brute du provider en niveau SDK exploitable, sinon `null`.
 * Les synonymes d'extinction (`none`, `off`, `disabled`, `false`, `0`…) sont
 * ramenés à `"off"` — jamais une valeur arbitraire.
 */
export function normalizeOpenAiReasoningLevel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "") return null;
  if (REASONING_OFF_ALIASES.has(v)) return "off";
  return SDK_THINKING_LEVELS.includes(v) ? v : null;
}

/**
 * Lit `effort.supported_levels` exposé par `GET {baseUrl}/models` des providers
 * compatibles OpenAI (ex. DeepSeek → `["low","medium","high"]`). Accepte aussi
 * un tableau direct ou un objet `{ supported_levels | supportedLevels | levels }`.
 * Renvoie `null` si le provider n'expose rien : on n'INVENTE jamais de niveau.
 */
export function parseEffortLevels(effort: unknown): string[] | null {
  let supported: unknown;
  if (Array.isArray(effort)) supported = effort;
  else if (effort && typeof effort === "object") {
    const obj = effort as Record<string, unknown>;
    supported = obj.supported_levels ?? obj.supportedLevels ?? obj.levels;
  }
  if (!Array.isArray(supported)) return null;
  const levels: string[] = [];
  for (const raw of supported) {
    const level = normalizeOpenAiReasoningLevel(raw);
    if (level && !levels.includes(level)) levels.push(level);
  }
  return levels.length > 0 ? levels : null;
}

/**
 * Lit `supported_parameters` d'OpenRouter : ce provider publie les paramètres
 * ACCEPTÉS (dont `reasoning`) sans exposer les niveaux. On en déduit seulement
 * que la réflexion est supportée — jamais des niveaux inventés.
 */
export function parseSupportedParameters(params: unknown): { reasoning?: boolean } | null {
  if (!Array.isArray(params)) return null;
  const names = params.filter((p): p is string => typeof p === "string").map((p) => p.toLowerCase());
  const reasoning = names.some((n) => n === "reasoning" || n === "include_reasoning" || n === "reasoning_effort");
  return reasoning ? { reasoning: true } : null;
}

/** Vrai si une liste de modalités d'entrée mentionne l'image. */
function inputModalitiesIncludeImage(value: unknown): boolean {
  return Array.isArray(value) && value.some((v) => typeof v === "string" && /image|vision/i.test(v));
}

/**
 * Lit la capacité VISION **déclarée** par une entrée de `GET {baseUrl}/models`
 * (ou par le corps de `POST /api/show` pour Ollama). Trois formes rencontrées :
 *
 *  - `capabilities: { vision: true }` — **Switchy**, MESURÉ sur
 *    `GET /v1/models` (chaque service porte `capabilities.vision`) ;
 *  - `capabilities: ["completion", "tools", "thinking", "vision"]` — API native
 *    Ollama `/api/show` ;
 *  - `input_modalities: ["text", "image"]` — OpenAI / DeepSeek ;
 *  - `supports_vision: boolean` — indices de certains agrégateurs.
 *
 * Renvoie `undefined` quand le provider ne déclare RIEN : on n'invente jamais de
 * capacité, l'heuristique de nom (`inferVision`) reste alors le seul défaut.
 * L'override manuel (`visionOverride`) prime de toute façon à la résolution
 * (`resolveModelCapability`).
 */
export function parseDeclaredVision(entry: Record<string, unknown>): boolean | undefined {
  const caps = entry.capabilities;
  if (Array.isArray(caps)) {
    const names = caps
      .filter((c): c is string => typeof c === "string")
      .map((c) => c.trim().toLowerCase());
    if (names.length > 0) return names.includes("vision");
  } else if (caps && typeof caps === "object") {
    const raw = (caps as Record<string, unknown>).vision;
    if (typeof raw === "boolean") return raw;
  }
  if (typeof entry.supports_vision === "boolean") return entry.supports_vision;
  if (inputModalitiesIncludeImage(entry.input_modalities)) return true;
  return undefined;
}

/**
 * Reporte sur un `DiscoveredModel` les capacités DÉCLARÉES par une entrée
 * `GET {baseUrl}/models` d'un provider compatible OpenAI. Ne remplit un champ
 * que si le provider l'expose réellement (`effort`, `supported_parameters`,
 * `context_window`, `capabilities`, `input_modalities`) — sinon le modèle reste
 * INCHANGÉ.
 */
export function applyOpenAiCapabilities(model: DiscoveredModel, entry: Record<string, unknown>): void {
  const levels = parseEffortLevels(entry.effort);
  if (levels) {
    model.reasoning = true;
    model.reasoningLevels = levels;
    const def = normalizeOpenAiReasoningLevel((entry.effort as Record<string, unknown> | undefined)?.default);
    if (def) model.reasoningDefault = def;
  }
  if (parseSupportedParameters(entry.supported_parameters)?.reasoning) model.reasoning = true;
  // Forme objet `capabilities: { reasoning: true }` (gateways d'entreprise type
  // AiGateway / LiteLLM) : capacité déclarée explicitement.
  const caps = entry.capabilities;
  if (caps && typeof caps === "object" && !Array.isArray(caps)) {
    const rawReasoning = (caps as Record<string, unknown>).reasoning;
    if (typeof rawReasoning === "boolean") model.reasoning = rawReasoning;
  }
  if (!model.contextWindow) {
    const cw = entry.context_window ?? entry.context_length ?? entry.max_context_length;
    if (typeof cw === "number" && cw > 0) model.contextWindow = cw;
  }
  if (!model.maxTokens) {
    const mt = entry.max_completion_tokens ?? entry.max_output_tokens;
    if (typeof mt === "number" && mt > 0) model.maxTokens = mt;
  }
  // Capacité de vision AUTORITAIRE : `capabilities.vision` (Switchy, Ollama…) ou
  // `input_modalities`. Elle remplace l'heuristique de nom, qui rate les noms
  // opaques (« Clef », « Deepseek-Fast », « Beam »…).
  const declaredVision = parseDeclaredVision(entry);
  if (declaredVision !== undefined) model.vision = declaredVision;
}

/**
 * Table de traduction niveau SDK → `reasoning_effort` pour un provider
 * **compatible OpenAI** (`effort.supported_levels`, cf. `parseEffortLevels`).
 * Pendant générique de `buildOllamaThinkingLevelMap`.
 *
 *  - « off » → `"none"` (`OLLAMA_DISABLE_REASONING_VALUE`) TOUJOURS : mesuré sur
 *    Ollama Cloud `/v1/chat/completions` ET DeepSeek, `reasoning_effort: "none"`
 *    coupe réellement la réflexion, même quand le provider NE DÉCLARE aucun
 *    moyen d'éteindre (aucun 400). Sans cette clé, le SDK n'envoie RIEN quand
 *    l'utilisateur choisit « désactivée » et le provider garde son défaut
 *    (Ollama : `high`) → « contrôle fantôme » : l'utilisateur croit avoir coupé
 *    la réflexion, elle continue.
 *  - niveau DÉCLARÉ → envoyé tel quel (identité) ;
 *  - niveau NON déclaré → replié sur le niveau déclaré le plus proche en intensité ;
 *  - AUCUN niveau déclaré → identité pour tous les niveaux SDK (on préserve le
 *    comportement historique du SDK et on n'ajoute QUE l'extinction).
 */
export function buildOpenAiThinkingLevelMap(declaredLevels: string[]): Record<string, string> {
  const declared = new Set(declaredLevels);
  const map: Record<string, string> = { off: OLLAMA_DISABLE_REASONING_VALUE };
  if (declared.size === 0) {
    // Information inconnue : identité pour tous les niveaux. Ce sont exactement
    // les valeurs que le SDK enverrait SANS table — on n'invente rien, on ne fait
    // que rendre l'extinction (« none ») réelle.
    for (const level of THINKING_INTENSITY_ORDER) map[level] = level;
    return map;
  }
  const intensity = THINKING_INTENSITY_ORDER.filter((l) => declared.has(l));
  for (const level of THINKING_INTENSITY_ORDER) {
    if (declared.has(level)) {
      map[level] = level;
      continue;
    }
    const nearest = nearestDeclaredLevel(level, intensity);
    if (nearest) map[level] = nearest;
  }
  return map;
}

/** Niveau déclaré le plus proche en intensité d'un niveau arbitraire. */
function nearestDeclaredLevel(level: string, declaredIntensity: readonly string[]): string | undefined {
  if (declaredIntensity.length === 0) return undefined;
  const idx = THINKING_INTENSITY_ORDER.indexOf(level);
  let best = declaredIntensity[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of declaredIntensity) {
    const dist = Math.abs(THINKING_INTENSITY_ORDER.indexOf(candidate) - idx);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

/**
 * `thinkingLevelMap` à poser sur un modèle donné :
 *  - Ollama → table historique (`buildOllamaThinkingLevelMap`), INCHANGÉE ;
 *  - provider compatible OpenAI → table dérivée (`buildOpenAiThinkingLevelMap`),
 *    qui expose TOUJOURS l'extinction « off → none » (mesurée fiable) : sans
 *    elle, choisir « désactivée » n'émet AUCUN champ et la réflexion reste
 *    active (défaut du provider). Les niveaux non déclarés sont repliés au plus
 *    proche, information inconnue → identité (aucune valeur inventée).
 */
export function reasoningLevelMapForModel(
  provider: { type?: string; baseUrl?: string },
  model: { reasoningLevels?: string[] },
): Record<string, string> | undefined {
  if (isOllamaProvider(provider)) return buildOllamaThinkingLevelMap();
  const declared = [...new Set(
    (model.reasoningLevels || [])
      .map((l) => normalizeOpenAiReasoningLevel(l))
      .filter((l): l is string => l !== null),
  )];
  return buildOpenAiThinkingLevelMap(declared);
}

/**
 * Compat à poser pour les providers Ollama (local ET Cloud) : Ollama ne
 * connaît PAS le rôle `developer` que le SDK émet pour les modèles `reasoning`
 * (`instructionRole = model.reasoning && compat.supportsDeveloperRole
 * ? "developer" : "system"`, pi-ai `api/openai-completions.js`). Sans ce champ,
 * le prompt système part en `role: "developer"` et Ollama répond 400 :
 * « body.messages.0: Input tag 'developer' found using 'role' does not match
 * any of the expected tags: system, user, assistant, tool ».
 *
 * C'est le piège documenté par le README de pi-ai : « Some OpenAI-compatible
 * servers do not understand the `developer` role used for reasoning-capable
 * models. For those providers, set `compat.supportsDeveloperRole` to `false` …
 * This commonly applies to Ollama, vLLM, SGLang ». Le SDK ne classe PAS
 * ollama.com dans ses providers « non-standard » (detectCompat) → le défaut
 * reste `true` et c'est à Pi-Web de déclarer l'exception.
 *
 * ⚠️ Ne touche PAS à `supportsReasoningEffort` : le thinking Ollama Cloud
 * fonctionne tel quel, seule la conversion du rôle système est corrigée.
 */
export function ollamaCompatOptions(provider: { type?: string; baseUrl?: string }): {
  compat?: { supportsDeveloperRole: false };
} {
  return isOllamaProvider(provider) ? { compat: { supportsDeveloperRole: false } } : {};
}

export function inferVision(modelId: string, family?: string): boolean {
  const name = (family || modelId).toLowerCase();
  // Known vision families (Ollama / model architecture)
  const visionFamilies = /^(gemma3|gemma4|gemma-4|llama4|llama-4|pixtral|llava|minicpm|moondream|bakllava|qwen2[._-]?vl|qwen2[._-]?5.*vl|phi-4|phi4)/i;
  if (visionFamilies.test(name)) return true;
  return /llava|bakllava|moondream|minicpm-v|minicpm|gemma.*vl|qwen.*vl|qwen.*v|vision|multimodal|omni|multi.*mod|pixtral|kimi|gpt-4o|gpt-4.*vision|claude.*sonnet|claude.*opus|claude.*haiku|command-r.*plus|phi-?4.*vision|gemini.*2[._-]?5.*(pro|flash)|gemini.*1[._-]?5.*(pro|flash)|llama-?4|gemma-?4/i.test(name);
}

export function inferContextWindow(modelId: string, family?: string): number {
  const key = (family || modelId).toLowerCase().replace(/[:_]/g, "-");
  const overrides: Record<string, number> = {
    // Google
    "gemma4": 262144,
    "gemma-4": 262144,
    "gemma3": 128000,
    "gemma2": 128000,
    // Meta
    "llama4": 1048576,
    "llama-4": 1048576,
    "llama4-scout": 10485760,
    "llama-4-scout": 10485760,
    "llama3.3": 128000,
    "llama3.2": 128000,
    "llama3.1": 128000,
    "llama3": 128000,
    // Anthropic
    "claude-sonnet-4": 200000,
    "claude-sonnet-4-20250514": 200000,
    "claude-opus-4-5": 200000,
    "claude-opus-4": 200000,
    "claude-3-5-sonnet": 200000,
    "claude-3-5-haiku": 200000,
    "claude-3-opus": 200000,
    // OpenAI
    "gpt-4o": 128000,
    "gpt-4o-mini": 128000,
    "gpt-4-turbo": 128000,
    "gpt-4": 8192,
    "o1": 200000,
    "o1-mini": 128000,
    "o3": 200000,
    "o3-mini": 200000,
    "o4-mini": 200000,
    // DeepSeek
    "deepseek-r1": 128000,
    "deepseek-v3": 128000,
    "deepseek-v4": 1048576,
    "deepseek-chat": 128000,
    // Qwen
    "qwq": 128000,
    "qwq-32b": 128000,
    "qwen3.5": 128000,
    "qwen3": 128000,
    "qwen2.5": 128000,
    "qwen2": 128000,
    // Mistral
    "mistral": 128000,
    "mixtral": 64000,
    "pixtral": 128000,
    "codestral": 32000,
    // Others
    "command-r": 128000,
    "aya": 256000,
    "phi3": 128000,
    "phi4": 128000,
    "granite3": 128000,
    "nemotron": 128000,
    "kimi-k2.6": 256000,
    "kimi-k2.5": 256000,
    "kimi-k2.0": 200000,
    "kimi-k1.5": 256000,
    "llava": 4096,
    "bakllava": 4096,
    "moondream": 8192,
  };
  if (overrides[key] !== undefined) return overrides[key];
  for (const [prefix, ctx] of Object.entries(overrides)) {
    if (key.startsWith(prefix + "-")) return ctx;
  }
  if (key.includes("kimi")) return 256000;
  if (key.includes("deepseek-v4")) return 1048576;
  if (key.includes("deepseek-r1")) return 128000;
  if (key.includes("deepseek-v3")) return 128000;
  if (key.includes("qwq")) return 128000;
  if (key.includes("qwen3")) return 128000;
  if (key.includes("qwen2.5")) return 128000;
  if (key.includes("qwen2")) return 128000;
  if (key.includes("llama3")) return 128000;
  if (key.includes("mistral")) return 128000;
  if (key.includes("mixtral")) return 64000;
  if (key.includes("gemma4") || key.includes("gemma-4")) return 262144;
  if (key.includes("gemma3")) return 128000;
  if (key.includes("gemma2")) return 128000;
  if (key.includes("gemma")) return 8192;
  if (key.includes("llama4") || key.includes("llama-4")) return 1048576;
  if (key.includes("llama3")) return 128000;
  if (key.includes("llama2")) return 4096;
  if (key.includes("claude")) return 200000;
  if (key.includes("gpt-4o")) return 128000;
  if (key.includes("gpt-4")) return 8192;
  if (key.includes("o1") || key.includes("o3") || key.includes("o4")) return 200000;
  if (key.includes("deepseek-v4")) return 1048576;
  if (key.includes("deepseek-r1")) return 128000;
  if (key.includes("deepseek-v3")) return 128000;
  if (key.includes("deepseek-chat")) return 128000;
  if (key.includes("deepseek")) return 64000;
  if (key.includes("qwq")) return 128000;
  if (key.includes("qwen3")) return 128000;
  if (key.includes("qwen2.5")) return 128000;
  if (key.includes("qwen2")) return 128000;
  if (key.includes("qwen")) return 32000;
  if (key.includes("kimi")) return 256000;
  if (key.includes("mistral")) return 128000;
  if (key.includes("mixtral")) return 64000;
  if (key.includes("pixtral")) return 128000;
  if (key.includes("command-r")) return 128000;
  if (key.includes("aya")) return 256000;
  if (key.includes("phi4") || key.includes("phi-4")) return 128000;
  if (key.includes("phi3") || key.includes("phi-3")) return 128000;
  if (key.includes("granite")) return 128000;
  if (key.includes("codestral")) return 32000;
  if (key.includes("codellama")) return 16384;
  if (key.includes("nemotron")) return 128000;
  if (key.includes("llava")) return 4096;
  if (key.includes("bakllava")) return 4096;
  if (key.includes("moondream")) return 8192;
  if (key.includes("minicpm")) return 128000;
  if (key.includes("embed")) return 8192;
  if (key.includes("gemini")) return 1048576;
  return 128000;
}

// ── Ollama native API enrichment ────────────────────

/**
 * Analyse l'objet `thinking` renvoyé par `POST /api/show` d'Ollama.
 *  - absent / malformé  → `null` (capacité INCONNUE : repli sur l'heuristique) ;
 *  - `values: [false]`  → `{ enabled: false }` (thinking non supporté) ;
 *  - `values` non vide  → `{ enabled: true, levels, default }` (modèle raisonneur).
 */
export function parseOllamaThinking(
  thinking: unknown,
): { enabled: boolean; levels: string[]; default?: string } | null {
  if (!thinking || typeof thinking !== "object" || !Array.isArray((thinking as any).values)) {
    return null;
  }
  const values: unknown[] = (thinking as any).values;
  const levels = values.filter((v): v is string => typeof v === "string" && v.length > 0);
  const enabled = levels.length > 0 || values.some((v) => v === true);
  // `false` dans `values` = extinction supportée par le provider : on l'expose
  // comme niveau SDK "off" pour que le sélecteur frontend ne propose "off" QUE
  // si le provider le déclare réellement (voir thinkingLevelsForModel).
  const offSupported = values.some((v) => v === false);
  const exposed = offSupported ? ["off", ...levels.filter((l) => l !== "off")] : levels;
  return {
    enabled,
    levels: exposed,
    default: typeof (thinking as any).default === "string" ? (thinking as any).default : undefined,
  };
}

/**
 * Critère UNIQUE « provider Ollama ».
 *
 * Un provider est Ollama soit par son TYPE natif (`type: "ollama"`), soit par son
 * URL : Ollama Cloud (`ollama.com`) ou une instance locale (`:11434`). Le provider
 * de l'utilisateur est typiquement `openai-compatible` + `https://ollama.com/v1` :
 * il DOIT être reconnu, sinon la découverte `/api/show` et le backfill sont sautés.
 *
 * Mutualisé volontairement : le `thinkingLevelMap` (voir
 * `ollamaReasoningModelOptions`) et la découverte/backfill des niveaux de
 * réflexion partagent ainsi EXACTEMENT le même critère — jamais deux définitions
 * divergentes.
 */
export function isOllamaProvider(provider: { type?: string; baseUrl?: string }): boolean {
  return provider.type === "ollama" || /ollama\.com|:11434/i.test(provider.baseUrl || "");
}

/**
 * Types dont la DÉCOUVERTE de modèles passe par `GET {baseUrl}/models` au format
 * OpenAI : `openai-compatible` (chat completions) ET `openai-responses` (API
 * Responses). Le listing des modèles est le même endpoint (`/v1/models`) quel
 * que soit le contrat de génération : sans ce critère partagé, un provider
 * `openai-responses` ne découvrirait AUCUN modèle et ne lirait aucune capacité
 * déclarée (`effort.supported_levels`).
 *
 * Mutualisé volontairement : la découverte (liste) et l'enrichissement des
 * capacités partagent EXACTEMENT le même critère.
 */
export function isOpenAiModelListType(type: string): boolean {
  return type === "openai-compatible" || type === "openai-responses";
}

/** Derive the native Ollama API base URL from the OpenAI-compatible base URL. */
function deriveNativeOllamaUrl(baseUrl: string): string {
  // Remove trailing /v1 or /v1/
  let url = baseUrl.replace(/\/v1\/?$/, "");
  // Ensure no trailing slash
  url = url.replace(/\/+$/, "");
  return url;
}

/**
 * Enrichit les modèles d'un provider **compatible OpenAI non-Ollama** avec les
 * capacités DÉCLARÉES par `GET {baseUrl}/models`. Pendant non-Ollama de
 * `enrichWithOllamaCapabilities` : il n'appelle JAMAIS `/api/show` (endpoint
 * NATIF Ollama, voué à l'échec sur tout autre hôte — c'était le bug).
 *
 * `preFetchedEntries` : la liste déjà récupérée par l'appelant (évite un second
 * GET /models lors d'un `testProviderConnection`).
 *
 * Best-effort : timeout court, toute erreur réseau est journalisée et laisse les
 * capacités INCHANGÉES (jamais de blocage du scan, jamais de secret persisté).
 */
export async function enrichWithOpenAiCapabilities(
  provider: ProviderConfig,
  models: DiscoveredModel[],
  preFetchedEntries?: unknown[],
): Promise<void> {
  let entries = preFetchedEntries;
  if (!Array.isArray(entries)) {
    try {
      const baseUrl = (provider.baseUrl || "").replace(/\/+$/, "");
      const headers: Record<string, string> = {};
      if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
      const resp = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(10000) });
      if (!resp.ok) return;
      const data: { data?: unknown; models?: unknown } = await resp.json();
      entries = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    } catch (e: any) {
      // Provider injoignable : capacités de réflexion INCONNUES → on ne change rien.
      console.warn(
        `[providers] /models indisponible pour ${provider.name || provider.id} — capacités de réflexion laissées inchangées (${e?.message || e})`,
      );
      return;
    }
  }

  const byId = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = rec.id ?? rec.model ?? rec.name ?? rec.digest;
    if (typeof id === "string" && id && !byId.has(id)) byId.set(id, rec);
  }
  for (const model of models) {
    const entry = byId.get(model.id);
    if (entry) applyOpenAiCapabilities(model, entry);
  }
}

/**
 * Fetch real model capabilities from the Ollama native /api/show endpoint.
 * This populates contextWindow, vision, reasoning on DiscoveredModel.
 */
async function enrichWithOllamaCapabilities(
  provider: ProviderConfig,
  models: DiscoveredModel[]
): Promise<void> {
  const nativeUrl = deriveNativeOllamaUrl(provider.baseUrl);
  const apiKey = provider.apiKey || "ollama";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${apiKey}`,
  };

  // Query models in parallel with concurrency limit
  const concurrency = 5;
  for (let i = 0; i < models.length; i += concurrency) {
    const batch = models.slice(i, i + concurrency);
    await Promise.all(batch.map(async (model) => {
      try {
        const resp = await fetch(`${nativeUrl}/api/show`, {
          method: "POST",
          headers,
          body: JSON.stringify({ name: model.id }),
          signal: AbortSignal.timeout(15000),
        });
        if (!resp.ok) return;

        const data = await resp.json();
        const modelInfo: Record<string, any> = data.model_info || {};

        // Extract context window from model_info (pattern: <family>.context_length)
        for (const [key, value] of Object.entries(modelInfo)) {
          if (key.endsWith(".context_length") && typeof value === "number" && value > 0) {
            model.contextWindow = value;
            break;
          }
        }

        // Extract architecture for capability inference
        const arch = (modelInfo["general.architecture"] || "").toLowerCase();
        if (arch) {
          model.family = model.family || arch;
          // Vision detection from architecture
          if (/llava|bakllava|moondream|minicpm|pixtral|vision|multimodal|vl/i.test(arch)) {
            model.vision = true;
          }
          // Reasoning detection from architecture (repli historique)
          if (/reasoning|think|r1|o1|o3|o4/i.test(arch)) {
            model.reasoning = true;
          }
        }

        // ── Capacité de VISION AUTORITAIRE : `capabilities` (Ollama /api/show)
        // PRIME sur l'heuristique d'architecture ci-dessus, qui ne reconnaît que
        // les familles connues. Liste vide / absente = information inconnue →
        // aucun changement (`parseDeclaredVision` renvoie `undefined`).
        const declaredVision = parseDeclaredVision(data as Record<string, unknown>);
        if (declaredVision !== undefined) model.vision = declaredVision;

        // ── Capacité de raisonnement AUTORITAIRE : objet `thinking` ──
        // Ollama renvoie `{ thinking: { values: [...], default: "medium" } }`.
        const parsedThinking = parseOllamaThinking((data as any).thinking);
        if (parsedThinking) {
          model.reasoning = parsedThinking.enabled;
          if (parsedThinking.levels.length > 0) model.reasoningLevels = parsedThinking.levels;
          if (parsedThinking.default) model.reasoningDefault = parsedThinking.default;
        }

        // Also extract num_ctx from parameters as fallback
        if (!model.contextWindow) {
          const params = data.parameters || "";
          const m = params.match(/num_ctx\s+(\d+)/i);
          if (m) model.contextWindow = parseInt(m[1], 10);
        }
      } catch (e: any) {
        // API native indisponible pour CE modèle (provider injoignable, modèle
        // absent…) : capacité de réflexion INCONNUE → on ne change rien, on
        // journalise un avertissement et les heuristiques prennent le relais.
        console.warn(
          `[providers] /api/show indisponible pour ${model.id} — capacités de réflexion laissées inchangées (${e?.message || e})`,
        );
        // Native API not available for this model – heuristics will fill in.
      }
    }));
  }
}

/**
 * Rétro-renseignement (backfill) des niveaux de réflexion supportés sur les
 * modèles DÉJÀ ENREGISTRÉS d'un provider, à partir des capacités fraîchement
 * découvertes (Ollama : `enrichWithOllamaCapabilities` → objet `thinking` ;
 * compatible OpenAI : `enrichWithOpenAiCapabilities` → `effort.supported_levels`).
 *
 * DÉCLENCHEUR : à chaque découverte/scan RÉUSSI d'un provider (Ollama ou
 * compatible OpenAI — `testProviderConnection`, appelé par
 * `POST /api/providers/:id/test` → `handleScanAll`). Le coût réseau est donc
 * DÉJÀ payé par la fonction d'enrichissement ; ce backfill ne fait que persister
 * la donnée (lecture + écriture de model-library.json).
 *
 * RÈGLES :
 *  - jamais d'ÉCRASEMENT d'une valeur existante (`reasoningLevels` déjà présent) ;
 *  - provider injoignable / `thinking` absent → aucune capacité découverte → les
 *    modèles enregistrés restent INCHANGÉS (repli « tous les niveaux ») ;
 *  - best-effort : toute erreur est journalisée mais ne fait jamais échouer le scan.
 *
 * @returns nombre de modèles rétro-renseignés (0 = aucune écriture).
 */
export async function backfillRegisteredModelReasoningLevels(
  provider: ProviderConfig,
  models: DiscoveredModel[],
): Promise<number> {
  // Providers exposant des niveaux DÉCLARÉS : Ollama (objet `thinking`) ET
  // compatible OpenAI (`effort.supported_levels` via GET /models). Anthropic et
  // Google n'en exposent pas → no-op.
  if (provider.type === "anthropic" || provider.type === "google") return 0;
  try {
    const { loadModelLibrary, saveModelLibrary } = await import("./model-library.js");
    const library = loadModelLibrary();
    const candidates = library.models.filter((m) => m.providerId === provider.id);
    if (candidates.length === 0) return 0;

    // Index des capacités découvertes : seuls les modèles dont le provider
    // déclare EXPLICITEMENT des niveaux sont candidats au backfill.
    const discovered = new Map<string, DiscoveredModel>();
    for (const m of models) {
      if (Array.isArray(m.reasoningLevels) && m.reasoningLevels.length > 0) discovered.set(m.id, m);
    }
    if (discovered.size === 0) {
      console.warn(
        `[providers] Backfill réflexion (${provider.name || provider.id}) : aucune capacité « thinking » découverte — modèles enregistrés inchangés`,
      );
      return 0;
    }

    let changed = 0;
    for (const model of candidates) {
      // Ne JAMAIS écraser une valeur déjà présente.
      if (Array.isArray(model.reasoningLevels) && model.reasoningLevels.length > 0) continue;
      const dm = discovered.get(model.modelId);
      if (!dm?.reasoningLevels?.length) continue;
      model.reasoningLevels = [...dm.reasoningLevels];
      if (dm.reasoningDefault) model.reasoningDefault = dm.reasoningDefault;
      changed++;
    }
    if (changed > 0) saveModelLibrary(library);
    return changed;
  } catch (e: any) {
    // Best-effort : ne jamais faire échouer la découverte des modèles.
    console.warn("[providers] Backfill des niveaux de réflexion échoué :", e?.message || e);
    return 0;
  }
}

/**
 * Rétro-renseignement de la capacité de **VISION** des modèles DÉJÀ enregistrés
 * à partir de la détection AUTORITAIRE du provider (`capabilities.vision` de
 * Switchy / `capabilities` d'Ollama, portée par `DiscoveredModel.vision`).
 *
 * Pendant exact de `backfillRegisteredModelReasoningLevels`, et pour la même
 * raison : les modèles enregistrés AVANT que la détection autoritaire n'existe
 * portent la valeur de l'heuristique de nom, qui rate les noms opaques
 * (« Clef », « Deepseek-Fast », « Beam »…). Sans ce backfill, ils resteraient
 * invisibles dans le sélecteur « Vision Model » de Settings → Analysis Models.
 *
 * RÈGLES :
 *  - seul un provider qui DÉCLARE la capacité (booléen) est pris en compte ;
 *    sinon le modèle reste inchangé (aucune valeur inventée) ;
 *  - le champ `vision` n'est PAS un choix utilisateur (son choix vit dans
 *    `visionOverride`, qui prime à la résolution) → il est CORRIGÉ dans les deux
 *    sens quand le provider le déclare ;
 *  - best-effort : toute erreur est journalisée mais ne fait jamais échouer le scan.
 *
 * @returns nombre de modèles corrigés (0 = aucune écriture).
 */
export async function backfillRegisteredModelVision(
  provider: ProviderConfig,
  models: DiscoveredModel[],
): Promise<number> {
  // Anthropic / Google : pas de capacité déclarée par modèle via leur API de
  // liste → no-op (les presets + `visionOverride` restent la voie).
  if (provider.type === "anthropic" || provider.type === "google") return 0;
  try {
    const { loadModelLibrary, saveModelLibrary } = await import("./model-library.js");
    const library = loadModelLibrary();
    const candidates = library.models.filter((m) => m.providerId === provider.id);
    if (candidates.length === 0) return 0;

    const declared = new Map<string, boolean>();
    for (const m of models) {
      if (typeof m.vision === "boolean") declared.set(m.id, m.vision);
    }
    if (declared.size === 0) return 0;

    let changed = 0;
    for (const model of candidates) {
      const vision = declared.get(model.modelId);
      if (vision === undefined || model.vision === vision) continue;
      model.vision = vision;
      changed++;
    }
    if (changed > 0) saveModelLibrary(library);
    return changed;
  } catch (e: any) {
    // Best-effort : ne jamais faire échouer la découverte des modèles.
    console.warn("[providers] Backfill de la capacité vision échoué :", e?.message || e);
    return 0;
  }
}

// ── Backfill global (déclencheur sans geste manuel) ──

/**
 * Déclencheur SIMPLE du backfill, indépendant d'un geste manuel : parcourt les
 * providers CONNUS (fichier providers.json) et rétro-renseigne les niveaux de
 * réflexion des modèles DÉJÀ enregistrés à partir des capacités CACHÉES du
 * dernier scan (`provider.discoveredModels`).
 *
 * Aucun appel réseau : c'est la contrepartie « gratuite » du backfill déclenché
 * par un scan/test de provider. Elle couvre le cas d'un utilisateur qui a scanné
 * AVANT que le backfill n'existe (donc dont les modèles enregistrés n'ont jamais
 * reçu leurs niveaux) : un simple redémarrage du backend suffit alors, sans
 * rescanner ni passer par l'UI.
 *
 * ⚠️ Le nom historique dit « Ollama » mais couvre désormais TOUT provider
 * exposant des niveaux déclarés (Ollama `thinking`, compatible OpenAI
 * `effort.supported_levels`) ; Anthropic / Google sont ignorés.
 *
 * Best-effort et borné : jamais d'exception, jamais d'écrasement d'une valeur
 * existante (règles portées par `backfillRegisteredModelReasoningLevels`).
 *
 * @returns nombre total de modèles rétro-renseignés.
 */
export async function backfillAllOllamaProvidersReasoningLevels(): Promise<number> {
  let total = 0;
  try {
    for (const provider of loadProviders()) {
      // Providers exposant des niveaux DÉCLARÉS : Ollama (`thinking`) et
      // compatible OpenAI (`effort.supported_levels`). Anthropic / Google n'en
      // exposent pas → ignorés.
      if (provider.type === "anthropic" || provider.type === "google") continue;
      const cached = provider.discoveredModels || [];
      if (cached.length === 0) continue;
      try {
        total += await backfillRegisteredModelReasoningLevels(provider, cached);
      } catch (e: any) {
        // Backfill déjà best-effort : on isole chaque provider pour continuer.
        console.warn(
          `[providers] Backfill réflexion (${provider.name || provider.id}) échoué :`,
          e?.message || e,
        );
      }
      try {
        // Même déclencheur « gratuit » pour la VISION (capabilities.vision).
        total += await backfillRegisteredModelVision(provider, cached);
      } catch (e: any) {
        console.warn(
          `[providers] Backfill vision (${provider.name || provider.id}) échoué :`,
          e?.message || e,
        );
      }
    }
  } catch (e: any) {
    console.warn("[providers] Backfill global des niveaux de réflexion échoué :", e?.message || e);
  }
  return total;
}

// ── Test connection ───────────────────────────────────

export interface ProviderTestResult {
  ok: boolean;
  models: DiscoveredModel[];
  error?: string;
  /**
   * Code stable de l'échec (additif, le texte reste dans `error`) : l'interface
   * traduit par CODE si elle le connaît, sinon elle affiche `error` tel quel.
   * `PROVIDER_TEST_BLOCKED_PRIVATE` | `PROVIDER_TEST_HTTP_ERROR` |
   * `PROVIDER_KEY_MISSING` | `PROVIDER_TEST_FAILED`.
   */
  code?: string;
  /** Durée réelle du test (ms) — affichée par l'UI (« 1,2 s »). */
  durationMs: number;
}

/**
 * Teste la connexion d'un provider.
 *
 * `persist: false` : le résultat n'est PAS écrit dans providers.json. Utilisé
 * quand le test porte sur une config NON ENREGISTRÉE (clé/URL saisies dans le
 * panneau d'édition) : persister `connectionStatus: "ok"` ferait mentir le
 * badge sur la config réellement sauvegardée.
 */
export async function testProviderConnection(
  provider: ProviderConfig,
  options: { persist?: boolean } = {}
): Promise<ProviderTestResult> {
  const startedAt = Date.now();
  const result = await runConnectionTest(provider, options.persist !== false);
  return { ...result, durationMs: Date.now() - startedAt };
}

async function runConnectionTest(
  provider: ProviderConfig,
  persist: boolean
): Promise<{ ok: boolean; models: DiscoveredModel[]; error?: string; code?: string }> {
  const preset = PROVIDER_PRESETS[provider.type];
  const baseUrl = provider.baseUrl || preset.defaultBaseUrl;
  const apiKey = provider.apiKey || (provider.type === "ollama" ? "ollama" : undefined);

  try {
    let models: DiscoveredModel[] = [];
    // Liste BRUTE de GET /models (OpenAI-compatible) : réutilisée pour lire les
    // capacités déclarées (effort.supported_levels…) SANS second appel réseau.
    let openAiEntries: unknown[] | undefined;

    if (provider.type === "ollama" || isOpenAiModelListType(provider.type)) {
      // OpenAI-compatible /v1/models endpoint (aussi valable pour l'API Responses)
      const headers: Record<string, string> = {};
      if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

      const resp = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(10000) });
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        return {
          ok: false,
          models: [],
          error: `HTTP ${resp.status}: ${text.slice(0, 200)}`,
          code: "PROVIDER_TEST_HTTP_ERROR",
        };
      }

      const data = await resp.json();
      const rawModels = data.data || data.models || [];
      openAiEntries = rawModels;

      models = rawModels.map((m: any) => ({
        id: m.id || m.model || m.name || m.digest || "",
        // `display_name` : nom lisible exposé par certains gateways (AiGateway…).
        name: m.display_name || m.name || m.id || m.model || "",
        size: m.size || m.details?.size || undefined,
        quantization: m.details?.quantization_level || m.quantization || undefined,
        family: m.details?.family || m.family || undefined,
        // Some providers (OpenRouter, etc.) include context_length in /v1/models
        contextWindow: m.context_length || m.context_window || m.max_context_length || undefined,
        // Some providers include capability hints
        reasoning: m.supports_reasoning || undefined,
        vision: m.supports_vision || m.multimodal || undefined,
      })).filter((m: DiscoveredModel) => m.id);
    } else if (provider.type === "anthropic") {
      // Anthropic doesn't have a model list endpoint, return known models
      models = [
        { id: "claude-sonnet-4-20250514", name: "Claude Sonnet 4" },
        { id: "claude-opus-4-5-20251101", name: "Claude Opus 4.5" },
        { id: "claude-haiku-3-5-20241022", name: "Claude Haiku 3.5" },
      ];
    } else if (provider.type === "google") {
      // Google Gemini API
      if (!apiKey) {
        return {
          ok: false,
          models: [],
          error: "API key required for Google Gemini",
          code: "PROVIDER_KEY_MISSING",
        };
      }

      const resp = await fetch(`${baseUrl}/models?key=${apiKey}`, { signal: AbortSignal.timeout(10000) });
      if (!resp.ok) {
        return {
          ok: false,
          models: [],
          error: `HTTP ${resp.status}`,
          code: "PROVIDER_TEST_HTTP_ERROR",
        };
      }

      const data = await resp.json();
      const rawModels = data.models || [];
      models = rawModels.map((m: any) => ({
        id: m.name?.replace("models/", "") || m.name || "",
        name: m.displayName || m.name || "",
      })).filter((m: DiscoveredModel) => m.id);
    }

    // ── Enrich with real capabilities ──
    if (provider.type === "ollama" || isOpenAiModelListType(provider.type)) {
      if (isOllamaProvider(provider)) {
        // Ollama (local ET Cloud via URL) : API NATIVE /api/show (objet `thinking`).
        await enrichWithOllamaCapabilities(provider, models);
      } else {
        // Compatible OpenAI non-Ollama : capacités DÉCLARÉES par GET /models
        // (effort.supported_levels…). On n'envoie JAMAIS /api/show à un hôte
        // non-Ollama (endpoint natif, voué à l'échec).
        await enrichWithOpenAiCapabilities(provider, models, openAiEntries);
      }
    }

    // ── Backfill best-effort des niveaux de réflexion des modèles DÉJÀ
    // enregistrés (le coût /api/show est déjà payé ci-dessus). Ne bloque jamais
    // le scan : toute erreur est absorbée. Voir la fonction pour les règles. ──
    await backfillRegisteredModelReasoningLevels(provider, models);
    // Même principe pour la capacité de VISION (capabilities.vision) : sans ce
    // backfill, un modèle au nom opaque reste `vision: false` pour toujours.
    await backfillRegisteredModelVision(provider, models);

    // Update provider status (sauf test sur une config non enregistrée)
    if (persist) {
      updateProvider(provider.id, {
        discoveredModels: models,
        connectionStatus: "ok",
        connectionError: undefined,
        lastTestedAt: new Date().toISOString(),
      });
    }

    return { ok: true, models };
  } catch (e: any) {
    // Update provider status (sauf test sur une config non enregistrée)
    if (persist) {
      updateProvider(provider.id, {
        connectionStatus: "error",
        connectionError: e.message,
        lastTestedAt: new Date().toISOString(),
      });
    }

    return { ok: false, models: [], error: e.message, code: "PROVIDER_TEST_FAILED" };
  }
}