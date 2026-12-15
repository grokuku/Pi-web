/**
 * Tests unitaires de providers.ts.
 *
 * - Les fonctions pures (capacités inférées, presets, vue publique) sont testées
 *   directement.
 * - La persistance touche `.data/providers.json` : le module `fs` est mocké avec
 *   un stockage en mémoire pour ne JAMAIS lire/écrire le vrai disque.
 * - `testProviderConnection` effectue des appels réseau : `fetch` est simulé
 *   (aucun appel HTTP réel).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "path";
import { fileURLToPath } from "url";

// ── Mock fs : stockage en mémoire PAR CHEMIN (providers.json et
// model-library.json ne doivent pas se marcher dessus) ──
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
  // `saveModelLibrary()`/`saveProviders()` écrivent en tmp + rename (atomique) :
  // sans ces deux fonctions, le mock ferait échouer l'écriture.
  renameSync: vi.fn((from: string, to: string) => {
    if (!(from in fsState.files)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    fsState.files[to] = fsState.files[from];
    delete fsState.files[from];
  }),
  rmSync: vi.fn((p: string) => {
    delete fsState.files[p];
  }),
}));

import {
  PROVIDER_PRESETS,
  addProvider,
  applyOpenAiCapabilities,
  backfillAllOllamaProvidersReasoningLevels,
  backfillRegisteredModelReasoningLevels,
  backfillRegisteredModelVision,
  buildOpenAiThinkingLevelMap,
  deleteProvider,
  enrichWithOpenAiCapabilities,
  getProvider,
  getProviderDisplayName,
  inferContextWindow,
  inferReasoning,
  inferVision,
  isOllamaProvider,
  loadProviders,
  OLLAMA_DISABLE_REASONING_VALUE,
  OLLAMA_THINKING_LEVEL_MAP,
  buildOllamaThinkingLevelMap,
  normalizeReasoningEffortValue,
  ollamaCompatOptions,
  ollamaReasoningModelOptions,
  parseEffortLevels,
  parseDeclaredVision,
  parseOllamaThinking,
  parseSupportedParameters,
  reasoningLevelMapForModel,
  saveProviders,
  testProviderConnection,
  toPublicProvider,
  updateProvider,
  type DiscoveredModel,
  type ProviderConfig,
} from "./providers.js";
import { loadModelLibrary, resolveModelCapability, saveModelLibrary } from "./model-library.js";

function makeProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: "p1",
    name: "Ollama local",
    type: "ollama",
    baseUrl: "http://localhost:11434/v1",
    apiKey: undefined,
    discoveredModels: [],
    connectionStatus: "untested",
    ...overrides,
  };
}

/** Reconstruit le chemin du fichier de données comme le fait le module testé. */
function dataFilePath(fileName: string): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".data", fileName);
}

/** Pré-remplit un fichier de données simulé (comme s'il existait sur disque). */
function seedFile(fileName: string, content: string): void {
  fsState.files[dataFilePath(fileName)] = content;
}

// ── toPublicProvider ─────────────────────────────────

describe("toPublicProvider (masquage de la clé API)", () => {
  it("remplace apiKey par hasApiKey=true et ne fuit jamais la clé", () => {
    const pub = toPublicProvider(makeProvider({ apiKey: "sk-secret-123" }));
    expect(pub.hasApiKey).toBe(true);
    expect(JSON.stringify(pub)).not.toContain("sk-secret-123");
    expect((pub as Record<string, unknown>).apiKey).toBeUndefined();
    expect(pub.id).toBe("p1"); // le reste de la config est préservé
  });

  it("hasApiKey=false pour un provider sans clé (ollama local)", () => {
    const pub = toPublicProvider(makeProvider({ apiKey: undefined }));
    expect(pub.hasApiKey).toBe(false);
  });
});

// ── PROVIDER_PRESETS ─────────────────────────────────

describe("PROVIDER_PRESETS (cohérence des presets)", () => {
  it("définit les 5 types de providers avec une URL par défaut", () => {
    expect(Object.keys(PROVIDER_PRESETS).sort()).toEqual(
      ["anthropic", "google", "ollama", "openai-compatible", "openai-responses"],
    );
    for (const preset of Object.values(PROVIDER_PRESETS)) {
      expect(preset.defaultBaseUrl).toMatch(/^https?:\/\//);
      expect(preset.apiType).toBeTruthy();
      expect(preset.description).toBeTruthy();
    }
  });

  it("utilise les identifiants d'API RÉELLEMENT enregistrés par le SDK Pi", () => {
    // Régression : "anthropic" / "google" n'existent pas dans le SDK (≥ 0.87)
    // → « No API provider registered for api: anthropic » à chaque requête.
    expect(PROVIDER_PRESETS.ollama.apiType).toBe("openai-completions");
    expect(PROVIDER_PRESETS["openai-compatible"].apiType).toBe("openai-completions");
    expect(PROVIDER_PRESETS["openai-responses"].apiType).toBe("openai-responses");
    expect(PROVIDER_PRESETS.anthropic.apiType).toBe("anthropic-messages");
    expect(PROVIDER_PRESETS.google.apiType).toBe("google-generative-ai");
  });

  it("openai-responses : même forme que openai-compatible, clé requise, URL par défaut plausible", () => {
    const responses = PROVIDER_PRESETS["openai-responses"];
    const compat = PROVIDER_PRESETS["openai-compatible"];
    // Même forme (clés du preset identiques) — pas de champ inventé ni manquant.
    expect(Object.keys(responses).sort()).toEqual(Object.keys(compat).sort());
    expect(responses.requiresApiKey).toBe(true);
    expect(responses.defaultBaseUrl).toBe("https://api.openai.com/v1");
    // Identifiant d'API distinct de celui des chat completions.
    expect(responses.apiType).not.toBe(compat.apiType);
  });

  it("seul ollama fonctionne sans clé API", () => {
    expect(PROVIDER_PRESETS.ollama.requiresApiKey).toBe(false);
    expect(PROVIDER_PRESETS["openai-compatible"].requiresApiKey).toBe(true);
    expect(PROVIDER_PRESETS["openai-responses"].requiresApiKey).toBe(true);
    expect(PROVIDER_PRESETS.anthropic.requiresApiKey).toBe(true);
    expect(PROVIDER_PRESETS.google.requiresApiKey).toBe(true);
  });
});

// ── Inférence de capacités (fonctions pures) ─────────

describe("inferReasoning", () => {
  it.each([
    ["deepseek-r1:32b", true],
    ["o3-mini", true],
    ["qwen3-32b", true],
    ["glm-4:cloud", true],
    ["o1", true],
    ["qwq:32b", true],
    // Familles récentes (doc Ollama/DeepSeek) : le motif exact qui ratait PEH.
    ["deepseek-v4.1-flash", true],
    ["deepseek-v3.1", true],
    ["deepseek-v3", true],
    ["qwen3:8b", true],
    ["gpt-oss:20b", true],
    ["glm-4.7", true],
    // Non-raisonneurs : `deepseek-chat` ne doit PAS être capté par les motifs v3/v4.
    ["deepseek-chat", false],
    ["llama3.1:8b", false],
    ["mistral-7b", false],
  ])("infère reasoning=%s → %s", (modelId, expected) => {
    expect(inferReasoning(modelId)).toBe(expected);
  });

  it("utilise la famille en priorité sur l'id du modèle", () => {
    // L'id est quelconque mais la famille trahit un modèle de raisonnement.
    expect(inferReasoning("custom-build", "Qwen3-8B")).toBe(true);
  });
});

// ── Détection autoritaire : objet `thinking` d'Ollama (/api/show) ─────────
describe("parseOllamaThinking", () => {
  it("values nommés → raisonneur + niveaux + défaut", () => {
    expect(parseOllamaThinking({ values: ["low", "medium", "high"], default: "medium" }))
      .toEqual({ enabled: true, levels: ["low", "medium", "high"], default: "medium" });
  });

  it("values: [false] → thinking NON supporté (off exposé comme niveau SDK)", () => {
    expect(parseOllamaThinking({ values: [false] })).toEqual({ enabled: false, levels: ["off"], default: undefined });
  });

  it("values: [false,'low','high','max'] → off + SEULS les niveaux déclarés", () => {
    expect(parseOllamaThinking({ values: [false, "low", "high", "max"], default: "high" }))
      .toEqual({ enabled: true, levels: ["off", "low", "high", "max"], default: "high" });
  });

  it("values nommés SANS false → aucun 'off' exposé", () => {
    expect(parseOllamaThinking({ values: ["low", "high"], default: "high" })?.levels).toEqual(["low", "high"]);
  });

  it("values booléens (true) → raisonneur", () => {
    expect(parseOllamaThinking({ values: [true, false] })?.enabled).toBe(true);
  });

  it("objet absent / malformé → null (capacité inconnue, repli heuristique)", () => {
    expect(parseOllamaThinking(undefined)).toBeNull();
    expect(parseOllamaThinking({})).toBeNull();
    expect(parseOllamaThinking({ values: "high" })).toBeNull();
  });
});

// ── Lecture des niveaux DÉCLARÉS par les providers compatibles OpenAI ──
describe("parseEffortLevels (effort.supported_levels, GET /models)", () => {
  it("objet { supported_levels } → niveaux normalisés (cas DeepSeek)", () => {
    expect(parseEffortLevels({ supported_levels: ["low", "medium", "high"] }))
      .toEqual(["low", "medium", "high"]);
  });

  it("accepte aussi un tableau direct et les alias supportedLevels / levels", () => {
    expect(parseEffortLevels(["low", "high"])).toEqual(["low", "high"]);
    expect(parseEffortLevels({ supportedLevels: ["low"] })).toEqual(["low"]);
    expect(parseEffortLevels({ levels: ["medium"] })).toEqual(["medium"]);
  });

  it("normalise les synonymes d'extinction vers 'off' et déduplique", () => {
    expect(parseEffortLevels({ supported_levels: ["none", "off", "low", "high"] }))
      .toEqual(["off", "low", "high"]);
  });

  it("fournisseur muet / formes inexploitables → null (jamais de niveau inventé)", () => {
    expect(parseEffortLevels(undefined)).toBeNull();
    expect(parseEffortLevels(null)).toBeNull();
    expect(parseEffortLevels({})).toBeNull();
    expect(parseEffortLevels({ supported_levels: "high" })).toBeNull();
    expect(parseEffortLevels({ supported_levels: [] })).toBeNull();
    expect(parseEffortLevels({ supported_levels: ["banana"] })).toBeNull();
  });
});

describe("parseSupportedParameters (OpenRouter)", () => {
  it("'reasoning' parmi les paramètres acceptés → réflexion supportée", () => {
    expect(parseSupportedParameters(["temperature", "reasoning", "tools"]))
      .toEqual({ reasoning: true });
  });
  it("aucun paramètre de réflexion / forme invalide → null", () => {
    expect(parseSupportedParameters(["temperature"])).toBeNull();
    expect(parseSupportedParameters(undefined)).toBeNull();
    expect(parseSupportedParameters("reasoning")).toBeNull();
  });
});

describe("applyOpenAiCapabilities", () => {
  it("entrée avec effort → reasoning + niveaux (+ défaut si exposé)", () => {
    const model: DiscoveredModel = { id: "deepseek-chat", name: "x" };
    applyOpenAiCapabilities(model, {
      id: "deepseek-chat",
      effort: { supported_levels: ["low", "medium", "high"], default: "medium" },
    });
    expect(model.reasoning).toBe(true);
    expect(model.reasoningLevels).toEqual(["low", "medium", "high"]);
    expect(model.reasoningDefault).toBe("medium");
  });
  it("entrée SANS effort ni paramètres → modèle INCHANGÉ (rien inventé)", () => {
    const model: DiscoveredModel = { id: "m", name: "x" };
    applyOpenAiCapabilities(model, { id: "m" });
    expect(model.reasoning).toBeUndefined();
    expect(model.reasoningLevels).toBeUndefined();
    expect(model.maxTokens).toBeUndefined();
  });
  it("entrée de gateway d'entreprise (forme AiGateway) → contexte, sortie max, reasoning, vision", () => {
    // Forme MESURÉE sur GET http://127.0.0.1:4000/v1/models (AiGateway 0.30).
    const model: DiscoveredModel = { id: "azr-gpt-6-luna", name: "x" };
    applyOpenAiCapabilities(model, {
      id: "azr-gpt-6-luna",
      display_name: "Azure GPT 6 Luna",
      context_length: 1050000,
      max_completion_tokens: 128000,
      input_modalities: ["text", "image"],
      capabilities: { tools: true, vision: true, reasoning: true },
    });
    expect(model.contextWindow).toBe(1050000);
    expect(model.maxTokens).toBe(128000);
    expect(model.reasoning).toBe(true);
    expect(model.vision).toBe(true);
  });
  it("capabilities.reasoning=false déclaré → reasoning false (pas d'heuristique)", () => {
    const model: DiscoveredModel = { id: "tnc-minimax-m3", name: "x" };
    applyOpenAiCapabilities(model, { id: "tnc-minimax-m3", capabilities: { reasoning: false } });
    expect(model.reasoning).toBe(false);
  });
  it("ne remplace pas un maxTokens déjà détecté", () => {
    const model: DiscoveredModel = { id: "m", name: "x", maxTokens: 8192 };
    applyOpenAiCapabilities(model, { id: "m", max_completion_tokens: 128000 });
    expect(model.maxTokens).toBe(8192);
  });
});

// ── Vision AUTORITAIRE : `capabilities.vision` ───────
// Preuve du bug : le sélecteur « Vision Model » de Settings → Analysis Models
// n'exposait que les modèles dont le champ `vision` valait déjà true. Or ce
// champ venait d'une heuristique de NOM (`inferVision`), qui rate les noms
// opaques de Switchy (« Clef », « Deepseek-Fast », « Beam »…), alors que
// l'endpoint `/v1/models` DÉCLARE `capabilities.vision` par service.
describe("parseDeclaredVision / applyOpenAiCapabilities (vision autoritaire)", () => {
  it("Switchy `capabilities: { vision: true }` → vision = true", () => {
    expect(parseDeclaredVision({ id: "Clef", capabilities: { vision: true } })).toBe(true);
    expect(parseDeclaredVision({ id: "Beam", capabilities: { vision: false } })).toBe(false);
  });

  it("Ollama `capabilities: ['completion','vision']` → true ; liste sans vision → false", () => {
    expect(parseDeclaredVision({ capabilities: ["completion", "tools", "thinking", "vision"] })).toBe(true);
    expect(parseDeclaredVision({ capabilities: ["completion"] })).toBe(false);
  });

  it("provider muet (aucune capacité déclarée) → undefined (on n'invente rien)", () => {
    expect(parseDeclaredVision({ id: "m" })).toBeUndefined();
    expect(parseDeclaredVision({ capabilities: [] })).toBeUndefined();
  });

  it("input_modalities: ['text','image'] → true (OpenAI / DeepSeek)", () => {
    expect(parseDeclaredVision({ input_modalities: ["text", "image"] })).toBe(true);
  });

  it("« Clef » : nom RATÉ par l'heuristique + vision déclarée par le provider → apparaît dans le sélecteur", () => {
    // Ce nom n'est reconnu par aucune branche de `inferVision` : c'est ce qui
    // produisait le symptôme (2 modèles proposés au lieu de 6).
    expect(inferVision("Clef")).toBe(false);

    const discovered: DiscoveredModel = { id: "Clef", name: "Clef" };
    applyOpenAiCapabilities(discovered, { id: "Clef", capabilities: { vision: true } });
    expect(discovered.vision).toBe(true);
    // Le sélecteur filtre sur la capacité RÉSOLUE → le modèle est proposé.
    expect(resolveModelCapability(discovered as any, "vision")).toBe(true);
  });

  it("l'override manuel prime toujours sur la détection autoritaire", () => {
    const m: any = { vision: true, visionOverride: "no" };
    expect(resolveModelCapability(m, "vision")).toBe(false);
    expect(resolveModelCapability({ vision: false, visionOverride: "yes" } as any, "vision")).toBe(true);
  });
});

describe("buildOpenAiThinkingLevelMap / reasoningLevelMapForModel (traduction)", () => {
  it("niveaux déclarés → identité ; non déclarés → repliés au plus proche ; off TOUJOURS émis en 'none'", () => {
    const map = buildOpenAiThinkingLevelMap(["low", "medium", "high"]);
    expect(map).toEqual({ off: "none", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" });
    // Mesuré (Ollama /v1 + DeepSeek) : « none » coupe la réflexion même non déclaré.
    expect(map.off).toBe("none");
  });

  it("'off' déclaré → émis en 'none' (valeur canonique d'extinction)", () => {
    expect(buildOpenAiThinkingLevelMap(["off", "low", "high"]).off).toBe("none");
  });

  it("aucun niveau déclaré → identité + extinction (jamais undefined : off réel)", () => {
    expect(buildOpenAiThinkingLevelMap([])).toEqual({
      off: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max",
    });
  });

  it("Ollama → table historique inchangée (non-régression)", () => {
    expect(reasoningLevelMapForModel({ type: "ollama" }, { reasoningLevels: ["low"] }))
      .toEqual(OLLAMA_THINKING_LEVEL_MAP);
    expect(reasoningLevelMapForModel({ baseUrl: "https://ollama.com/v1" }, {}))
      .toEqual(OLLAMA_THINKING_LEVEL_MAP);
  });

  it("compatible OpenAI non-Ollama : dérivée des niveaux déclarés, extinction TOUJOURS présente", () => {
    expect(reasoningLevelMapForModel(
      { type: "openai-compatible", baseUrl: "https://api.deepseek.com" },
      { reasoningLevels: ["low", "medium", "high"] },
    )).toEqual({ off: "none", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" });
    // Régression corrigée : DeepSeek déclare [low,high,max] SANS « off » ; on doit
    // quand même pouvoir éteindre la réflexion (mesuré : "none" est accepté).
    expect(reasoningLevelMapForModel(
      { type: "openai-compatible", baseUrl: "https://api.deepseek.com" },
      { reasoningLevels: ["low", "high", "max"] },
    )?.off).toBe("none");
    // Information inconnue → identité + extinction (plus jamais undefined).
    expect(reasoningLevelMapForModel(
      { type: "openai-compatible", baseUrl: "https://api.openai.com/v1" }, {},
    )).toEqual({ off: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
  });
});

// ── Contrôle « off » réel sur Ollama (thinkingLevelMap) ──────
describe("normalizeReasoningEffortValue", () => {
  it("toute variante d'extinction converge sur la chaîne EXACTE 'none'", () => {
    for (const raw of ["none", "NONE", "None", "none ", " none", "off", "OFF", "disabled", "false", "no", "0", ""]) {
      expect(normalizeReasoningEffortValue(raw)).toBe(OLLAMA_DISABLE_REASONING_VALUE);
    }
    expect(OLLAMA_DISABLE_REASONING_VALUE).toBe("none");
  });

  it("valeur NON-STRING → repli sûr sur 'none' (jamais transmise telle quelle : HTTP 400)", () => {
    expect(normalizeReasoningEffortValue(false)).toBe("none");
    expect(normalizeReasoningEffortValue(true)).toBe("none");
    expect(normalizeReasoningEffortValue(3)).toBe("none");
    expect(normalizeReasoningEffortValue(null)).toBe("none");
    expect(normalizeReasoningEffortValue(undefined)).toBe("none");
  });

  it("un niveau réel est trimé/minusculisé mais conservé", () => {
    expect(normalizeReasoningEffortValue(" High ")).toBe("high");
    expect(normalizeReasoningEffortValue("max")).toBe("max");
  });
});

describe("OLLAMA_THINKING_LEVEL_MAP", () => {
  it("couvre TOUS les niveaux SDK et respecte les valeurs réelles du provider", () => {
    // Mesuré sur Ollama Cloud deepseek-v4.1-flash : thinking.values=[false,'low','high','max'].
    expect(OLLAMA_THINKING_LEVEL_MAP).toEqual({
      off: "none",
      minimal: "low",
      low: "low",
      medium: "high",
      high: "high",
      xhigh: "high",
      max: "max",
    });
  });

  it("buildOllamaThinkingLevelMap normalise chaque valeur", () => {
    const built = buildOllamaThinkingLevelMap({ off: "NONE ", low: " Low", medium: false as any });
    expect(built).toEqual({ off: "none", low: "low", medium: "none" });
  });
});

describe("ollamaReasoningModelOptions", () => {
  it("Ollama (type) → table COMPLÈTE normalisée (off = 'none')", () => {
    const opts = ollamaReasoningModelOptions({ type: "ollama", baseUrl: "https://ollama.com/v1" });
    expect(opts).toEqual({ thinkingLevelMap: OLLAMA_THINKING_LEVEL_MAP });
    expect(opts.thinkingLevelMap!.off).toBe("none");
  });

  it("Ollama détecté par l'URL (openai-compatible) → idem", () => {
    expect(ollamaReasoningModelOptions({ baseUrl: "http://localhost:11434/v1" }))
      .toEqual({ thinkingLevelMap: OLLAMA_THINKING_LEVEL_MAP });
  });

  it("autre provider → aucune option (non-régression)", () => {
    expect(ollamaReasoningModelOptions({ type: "openai-compatible", baseUrl: "https://api.openai.com/v1" })).toEqual({});
  });
});

describe("ollamaCompatOptions (rôle `developer` refusé par Ollama → 400)", () => {
  it("Ollama Cloud (openai-compatible + ollama.com) → supportsDeveloperRole false (cas de la session bloquée)", () => {
    expect(ollamaCompatOptions({ type: "openai-compatible", baseUrl: "https://ollama.com/v1" }))
      .toEqual({ compat: { supportsDeveloperRole: false } });
  });

  it("Ollama local détecté par l'URL (localhost:11434) → idem", () => {
    expect(ollamaCompatOptions({ baseUrl: "http://localhost:11434/v1" }))
      .toEqual({ compat: { supportsDeveloperRole: false } });
  });

  it("Ollama local détecté par le type (URL custom) → idem", () => {
    expect(ollamaCompatOptions({ type: "ollama", baseUrl: "http://192.168.1.20:8080/v1" }))
      .toEqual({ compat: { supportsDeveloperRole: false } });
  });

  it("autre provider (OpenAI) → AUCUN compat (non-régression : le rôle developer reste permis)", () => {
    expect(ollamaCompatOptions({ type: "openai-compatible", baseUrl: "https://api.openai.com/v1" })).toEqual({});
    expect(ollamaCompatOptions({ type: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1" })).toEqual({});
  });
});

describe("inferVision", () => {
  it.each([
    ["llava:13b", true],
    ["gemma3:7b", true],
    ["qwen2.5-vl:7b", true],
    ["gpt-4o", true],
    ["minicpm-v", true],
    ["deepseek-r1:32b", false],
    ["llama3:8b", false],
  ])("infère vision=%s → %s", (modelId, expected) => {
    expect(inferVision(modelId)).toBe(expected);
  });

  it("la famille prime : un modèle vision détecté même avec un id opaque", () => {
    expect(inferVision("mon-modele", "gemma3")).toBe(true);
  });
});

describe("inferContextWindow", () => {
  it("correspondance exacte dans la table d'overrides", () => {
    expect(inferContextWindow("gpt-4o")).toBe(128000);
    expect(inferContextWindow("claude-sonnet-4")).toBe(200000);
  });

  it("correspondance par préfixe (variantes de version)", () => {
    expect(inferContextWindow("gpt-4o-2024-11-20")).toBe(128000);
    expect(inferContextWindow("llava-13b")).toBe(4096);
  });

  it("les ':' et '_' sont normalisés en '-' avant recherche", () => {
    expect(inferContextWindow("llama3.1:8b")).toBe(128000);
  });

  it("modèle inconnu → valeur par défaut 128000", () => {
    expect(inferContextWindow("modele-totalement-inconnu-xyz")).toBe(128000);
  });

  it("la famille est utilisée comme clé si fournie", () => {
    expect(inferContextWindow("id-opaque", "deepseek-v3")).toBe(128000);
  });

  it("distinctions notables de la table (llama2 limité, kimi 256k)", () => {
    expect(inferContextWindow("llama2-7b")).toBe(4096);
    expect(inferContextWindow("kimi-k2.5")).toBe(256000);
  });
});

// ── Persistance (fs mocké en mémoire) ────────────────

describe("persistance des providers (fs simulé)", () => {
  beforeEach(() => {
    fsState.files = {};
  });

  it("loadProviders retourne [] si aucun fichier n'existe", () => {
    expect(loadProviders()).toEqual([]);
  });

  it("loadProviders retourne [] et logge si le JSON est corrompu", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    seedFile("providers.json", "{ json invalide");
    expect(loadProviders()).toEqual([]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("loadProviders migre les entrées incomplètes (valeurs par défaut)", () => {
    seedFile("providers.json", JSON.stringify({ providers: [{ id: "legacy" }] }));
    const providers = loadProviders();
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({
      id: "legacy",
      name: "legacy", // retombe sur l'id
      type: "ollama", // type par défaut
      connectionStatus: "untested",
      discoveredModels: [],
      baseUrl: "",
    });
  });

  it("saveProviders puis loadProviders : aller-retour fidèle (clé API conservée)", () => {
    const provider = makeProvider({ apiKey: "sk-test", connectionStatus: "ok" });
    saveProviders([provider]);
    expect(loadProviders()).toEqual([provider]);
  });

  it("addProvider génère un id unique et initialise le statut", () => {
    const created = addProvider({ name: "Groq", type: "openai-compatible", baseUrl: "https://api.groq.com/v1" });
    expect(created.id).toMatch(/^provider_\d+_/);
    expect(created.connectionStatus).toBe("untested");
    expect(created.discoveredModels).toEqual([]);
    // Persisté sur le "disque" simulé
    expect(loadProviders()).toHaveLength(1);
  });

  it("getProviderDisplayName : id technique → nom configuré, sinon undefined", () => {
    saveProviders([
      makeProvider({ id: "provider_1779417542317_igjvu", name: "Ollama-Cloud" }),
      makeProvider({ id: "sans-nom", name: "   " }),
    ]);
    // Cas réel de la carte d'erreur : l'id interne est résolu en nom lisible.
    expect(getProviderDisplayName("provider_1779417542317_igjvu")).toBe("Ollama-Cloud");
    // Provider inconnu / nom vide / id vide → undefined (jamais un id brut).
    expect(getProviderDisplayName("inconnu")).toBeUndefined();
    expect(getProviderDisplayName("sans-nom")).toBeUndefined();
    expect(getProviderDisplayName("")).toBeUndefined();
    expect(getProviderDisplayName(undefined)).toBeUndefined();
  });

  it("updateProvider fusionne les champs et lève si l'id est inconnu", () => {
    saveProviders([makeProvider()]);
    const updated = updateProvider("p1", { name: "Renommé", connectionStatus: "ok" });
    expect(updated.name).toBe("Renommé");
    expect(updated.type).toBe("ollama"); // inchangé
    expect(() => updateProvider("inconnu", { name: "x" })).toThrow(/Provider not found/);
  });

  it("getProvider retrouve un provider existant, undefined sinon", () => {
    saveProviders([makeProvider()]);
    expect(getProvider("p1")?.id).toBe("p1");
    expect(getProvider("inconnu")).toBeUndefined();
  });

  it("deleteProvider supprime le provider et lève s'il est inconnu", async () => {
    saveProviders([makeProvider(), makeProvider({ id: "p2", name: "Second" })]);
    await expect(deleteProvider("p1")).resolves.toBeUndefined();
    const remaining = loadProviders();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe("p2");
    await expect(deleteProvider("inconnu")).rejects.toThrow(/Provider not found/);
  });
});

// ── testProviderConnection (fetch simulé) ────────────

describe("testProviderConnection (aucun appel réseau réel)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fsState.files = {};
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ollama : liste les modèles et enrichit via l'API native /api/show", async () => {
    const provider = makeProvider();
    saveProviders([provider]);

    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("/api/show")) {
        // Enrichissement : fenêtre de contexte réelle + architecture
        return {
          ok: true,
          json: async () => ({
            model_info: { "llama.context_length": 131072, "general.architecture": "llama" },
            parameters: "num_ctx 8192",
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({ data: [{ id: "llama3.1:8b", name: "Llama 3.1 8B" }] }),
      };
    });

    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(true);
    expect(result.models).toHaveLength(1);
    expect(result.models[0]).toMatchObject({ id: "llama3.1:8b", name: "Llama 3.1 8B", contextWindow: 131072 });
    // Clé par défaut « ollama » envoyée en Bearer
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer ollama");
    // Le statut ok est persisté
    expect(getProvider("p1")?.connectionStatus).toBe("ok");
    expect(getProvider("p1")?.lastTestedAt).toBeTruthy();
  });

  it("réponse HTTP en erreur → ok:false avec message tronqué", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, text: async () => "boom".repeat(100) });
    const result = await testProviderConnection(makeProvider());
    expect(result.ok).toBe(false);
    expect(result.models).toEqual([]);
    expect(result.error).toContain("HTTP 500");
    expect(result.error!.length).toBeLessThanOrEqual(210); // texte tronqué à 200 chars
  });

  it("anthropic : aucun appel réseau, liste statique de modèles connus", async () => {
    const provider = makeProvider({ id: "pa", type: "anthropic", baseUrl: "" });
    saveProviders([provider]);
    const result = await testProviderConnection(provider);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.models.map((m) => m.id)).toContain("claude-sonnet-4-20250514");
  });

  it("google sans clé API → erreur immédiate sans appel réseau", async () => {
    const provider = makeProvider({ id: "pg", type: "google", baseUrl: "", apiKey: undefined });
    const result = await testProviderConnection(provider);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, models: [], error: "API key required for Google Gemini" });
  });

  it("renvoie une durée (durationMs) chiffrée", async () => {
    const provider = makeProvider();
    saveProviders([provider]);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: [] }) });
    const result = await testProviderConnection(provider);
    expect(typeof result.durationMs).toBe("number");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("persist:false (test d'une clé NON enregistrée) : le statut du provider n'est pas touché", async () => {
    const provider = makeProvider({ connectionStatus: "untested" });
    saveProviders([provider]);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: "m1", name: "M1" }] }) });

    const result = await testProviderConnection({ ...provider, apiKey: "sk-brouillon" }, { persist: false });
    expect(result.ok).toBe(true);
    expect(result.models).toHaveLength(1);
    // Rien n'est persisté : ni statut, ni découverte, ni date de test.
    const stored = getProvider("p1")!;
    expect(stored.connectionStatus).toBe("untested");
    expect(stored.discoveredModels).toEqual([]);
    expect(stored.lastTestedAt).toBeUndefined();
  });

  it("google avec clé API : parse models/ et retire le préfixe", async () => {
    const provider = makeProvider({ id: "pg", type: "google", baseUrl: "", apiKey: "g-key" });
    saveProviders([provider]);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" }] }),
    });
    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(true);
    expect(result.models[0]).toMatchObject({ id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" });
    expect(fetchMock.mock.calls[0][0]).toContain("key=g-key");
  });

  it("échec réseau (fetch rejette) → ok:false et statut error persisté", async () => {
    const provider = makeProvider();
    saveProviders([provider]);
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED simulé"));
    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("ECONNREFUSED simulé");
    const stored = getProvider("p1");
    expect(stored?.connectionStatus).toBe("error");
    expect(stored?.connectionError).toBe("ECONNREFUSED simulé");
    expect(stored?.lastTestedAt).toBeTruthy();
  });

  it("openai-compatible NON-Ollama : lit effort.supported_levels depuis GET /models, jamais /api/show", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://api.deepseek.com", apiKey: "sk-x" });
    saveProviders([provider]);

    const urls: string[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      urls.push(String(url));
      return {
        ok: true,
        json: async () => ({
          data: [{ id: "deepseek-chat", object: "model", effort: { supported_levels: ["low", "medium", "high"] } }],
        }),
      };
    });

    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(true);
    expect(result.models[0].reasoningLevels).toEqual(["low", "medium", "high"]);
    // Aucun POST /api/show (endpoint NATIF Ollama) envoyé à un hôte non-Ollama.
    expect(urls.some((u) => u.includes("/api/show"))).toBe(false);
  });

  it("openai-compatible muet (aucun effort exposé) : aucun niveau rempli, aucun crash", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://api.openai.com/v1", apiKey: "sk-x" });
    saveProviders([provider]);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: "gpt-4o" }] }) });

    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(true);
    expect(result.models[0].reasoningLevels).toBeUndefined();
  });

  it("openai-responses : découvre ses modèles via GET {baseUrl}/models (aucun POST /responses)", async () => {
    const provider = makeProvider({
      type: "openai-responses",
      baseUrl: "http://10.10.0.5:3008/v1",
      apiKey: "sk-x",
    });
    saveProviders([provider]);

    const urls: string[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      urls.push(String(url));
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: "gpt-6-astra", object: "model", effort: { supported_levels: ["low", "high"] } },
            { id: "gpt-6-mini", object: "model" },
          ],
        }),
      };
    });

    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(true);
    // La découverte a bien lieu (sinon : aucun modèle — le bug visé).
    expect(result.models.map((m) => m.id)).toEqual(["gpt-6-astra", "gpt-6-mini"]);
    expect(urls[0]).toBe("http://10.10.0.5:3008/v1/models");
    // Les capacités DÉCLARÉES sont lues dans la même réponse (aucun /api/show).
    expect(result.models[0].reasoningLevels).toEqual(["low", "high"]);
    expect(urls.some((u) => u.includes("/api/show"))).toBe(false);
    expect(urls.some((u) => u.includes("/responses"))).toBe(false);
  });

  it("openai-responses : HTTP non-OK sur /models → ok:false (pas de faux succès silencieux)", async () => {
    const provider = makeProvider({ type: "openai-responses", baseUrl: "http://10.10.0.5:3008/v1" });
    saveProviders([provider]);
    fetchMock.mockResolvedValue({ ok: false, status: 500, text: async () => "boom" });

    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(false);
    expect(result.models).toEqual([]);
  });
});

// ── enrichWithOpenAiCapabilities (best-effort, aucun appel réseau réel) ──
describe("enrichWithOpenAiCapabilities", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fsState.files = {};
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("erreur réseau pendant l'enrichissement → modèles INCHANGÉS (aucune exception)", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", apiKey: "k" });
    fetchMock.mockRejectedValue(new Error("ETIMEDOUT simulé"));
    const models: DiscoveredModel[] = [{ id: "llama-3.3-70b", name: "Llama 3.3" }];

    await expect(enrichWithOpenAiCapabilities(provider, models)).resolves.toBeUndefined();
    expect(models[0].reasoningLevels).toBeUndefined();
  });

  it("HTTP non-OK → modèles INCHANGÉS", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://api.x.com/v1", apiKey: "k" });
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    const models: DiscoveredModel[] = [{ id: "m", name: "M" }];

    await enrichWithOpenAiCapabilities(provider, models);
    expect(models[0].reasoningLevels).toBeUndefined();
  });

  it("entrées pré-récupérées → AUCUN second appel réseau", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://api.deepseek.com", apiKey: "k" });
    const models: DiscoveredModel[] = [{ id: "deepseek-chat", name: "DeepSeek" }];

    await enrichWithOpenAiCapabilities(provider, models, [
      { id: "deepseek-chat", effort: { supported_levels: ["low", "high"] } },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(models[0].reasoningLevels).toEqual(["low", "high"]);
  });
});

// ── Backfill des niveaux de réflexion (rétro-renseignement) ──

describe("backfillRegisteredModelReasoningLevels (fs simulé)", () => {
  const fetchMock = vi.fn();

  /** Sème un modèle DÉJÀ enregistré dans model-library.json (simulé). */
  function seedRegisteredModel(extra: Record<string, unknown> = {}): void {
    saveModelLibrary({
      models: [{
        id: "m1",
        providerId: "p1",
        modelId: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        isDefault: true,
        reasoning: true,
        vision: false,
        contextWindow: 128000,
        maxTokens: 16384,
        ...extra,
      }],
      defaultModelId: "m1",
      projectModes: {},
    } as any);
  }

  beforeEach(() => {
    fsState.files = {};
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("modèle sans reasoningLevels + /api/show [false,'low','high','max'] → persisté ['off','low','high','max'] + défaut 'high'", async () => {
    const provider = makeProvider();
    saveProviders([provider]);
    seedRegisteredModel();

    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("/api/show")) {
        return {
          ok: true,
          json: async () => ({ thinking: { values: [false, "low", "high", "max"], default: "high" } }),
        };
      }
      return { ok: true, json: async () => ({ data: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }] }) };
    });

    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(true);

    const persisted = loadModelLibrary().models.find((m) => m.id === "m1")!;
    expect(persisted.reasoningLevels).toEqual(["off", "low", "high", "max"]);
    expect(persisted.reasoningDefault).toBe("high");
  });

  it("provider injoignable (aucune capacité découverte) → donnée INCHANGÉE (aucun effacement)", async () => {
    const provider = makeProvider();
    seedRegisteredModel({ reasoningLevels: ["low", "high"], reasoningDefault: "low" });

    // Aucune capacité découverte (équivaut à /api/show injoignable).
    const changed = await backfillRegisteredModelReasoningLevels(provider, []);
    expect(changed).toBe(0);

    const persisted = loadModelLibrary().models.find((m) => m.id === "m1")!;
    expect(persisted.reasoningLevels).toEqual(["low", "high"]);
    expect(persisted.reasoningDefault).toBe("low");
  });

  it("une valeur existante n'est JAMAIS écrasée par la découverte", async () => {
    const provider = makeProvider();
    seedRegisteredModel({ reasoningLevels: ["low", "high"], reasoningDefault: "low" });

    const discovered: DiscoveredModel[] = [{
      id: "deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      reasoning: true,
      reasoningLevels: ["off", "low", "high", "max"],
      reasoningDefault: "high",
    }];
    const changed = await backfillRegisteredModelReasoningLevels(provider, discovered);
    expect(changed).toBe(0);

    const persisted = loadModelLibrary().models.find((m) => m.id === "m1")!;
    expect(persisted.reasoningLevels).toEqual(["low", "high"]);
    expect(persisted.reasoningDefault).toBe("low");
  });

  it("provider Anthropic (aucun niveau déclaré) → no-op (aucune lecture/écriture)", async () => {
    const provider = makeProvider({ type: "anthropic", baseUrl: "https://api.anthropic.com" });
    seedRegisteredModel();
    const changed = await backfillRegisteredModelReasoningLevels(provider, [
      { id: "deepseek-v4.1-flash", name: "x", reasoningLevels: ["low", "high"] },
    ]);
    expect(changed).toBe(0);
    expect(loadModelLibrary().models.find((m) => m.id === "m1")!.reasoningLevels).toBeUndefined();
  });

  it("provider compatible OpenAI non-Ollama → backfill EXÉCUTÉ (effort.supported_levels)", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://api.deepseek.com" });
    seedRegisteredModel();
    const changed = await backfillRegisteredModelReasoningLevels(provider, [
      { id: "deepseek-v4.1-flash", name: "x", reasoningLevels: ["low", "medium", "high"] },
    ]);
    expect(changed).toBe(1);
    expect(loadModelLibrary().models.find((m) => m.id === "m1")!.reasoningLevels)
      .toEqual(["low", "medium", "high"]);
  });

  it("modèle non enregistré auprès du provider → rien à faire (0)", async () => {
    const provider = makeProvider();
    seedRegisteredModel({ providerId: "autre" });
    const changed = await backfillRegisteredModelReasoningLevels(provider, [
      { id: "deepseek-v4.1-flash", name: "x", reasoningLevels: ["low", "high"] },
    ]);
    expect(changed).toBe(0);
    expect(loadModelLibrary().models.find((m) => m.id === "m1")!.reasoningLevels).toBeUndefined();
  });

  it("provider openai-compatible → ollama.com : critère Ollama reconnu (cas utilisateur Ollama-Cloud)", () => {
    expect(isOllamaProvider({ type: "openai-compatible", baseUrl: "https://ollama.com/v1" })).toBe(true);
    // Les autres providers ne sont PAS touchés.
    expect(isOllamaProvider({ type: "openai-compatible", baseUrl: "https://api.deepseek.com" })).toBe(false);
    expect(isOllamaProvider({ type: "ollama", baseUrl: "" })).toBe(true);
  });

  it("openai-compatible + https://ollama.com/v1 + /api/show → backfill EXÉCUTÉ (URL native dérivée sans /v1)", async () => {
    // Reproduit EXACTEMENT le provider du user (OpenAI-compatible sur Ollama Cloud).
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://ollama.com/v1" });
    saveProviders([provider]);
    seedRegisteredModel();

    const showUrls: string[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("/api/show")) {
        showUrls.push(String(url));
        return {
          ok: true,
          json: async () => ({ thinking: { values: [false, "low", "high", "max"], default: "high" } }),
        };
      }
      return { ok: true, json: async () => ({ data: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }] }) };
    });

    const result = await testProviderConnection(provider);
    expect(result.ok).toBe(true);
    // /api/show est bien construit depuis https://ollama.com/v1 → https://ollama.com/api/show
    expect(showUrls).toContain("https://ollama.com/api/show");

    const persisted = loadModelLibrary().models.find((m) => m.id === "m1")!;
    expect(persisted.reasoningLevels).toEqual(["off", "low", "high", "max"]);
    expect(persisted.reasoningDefault).toBe("high");
  });

  it("backfillAllOllamaProvidersReasoningLevels : capacités CACHÉES du dernier scan, SANS appel réseau", async () => {
    const provider = makeProvider({
      type: "openai-compatible",
      baseUrl: "https://ollama.com/v1",
      discoveredModels: [{
        id: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        reasoning: true,
        reasoningLevels: ["off", "low", "high", "max"],
        reasoningDefault: "high",
      }],
    });
    saveProviders([provider]);
    seedRegisteredModel();

    const filled = await backfillAllOllamaProvidersReasoningLevels();
    expect(filled).toBe(1);
    // Aucun appel réseau : on réutilise le cache de découverte du provider.
    expect(fetchMock).not.toHaveBeenCalled();

    const persisted = loadModelLibrary().models.find((m) => m.id === "m1")!;
    expect(persisted.reasoningLevels).toEqual(["off", "low", "high", "max"]);
    expect(persisted.reasoningDefault).toBe("high");
  });

  it("backfillAll… : provider Anthropic jamais touché, même avec des niveaux en cache", async () => {
    const provider = makeProvider({
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
      discoveredModels: [{ id: "deepseek-v4.1-flash", name: "x", reasoningLevels: ["low", "high"] }],
    });
    saveProviders([provider]);
    seedRegisteredModel();

    const filled = await backfillAllOllamaProvidersReasoningLevels();
    expect(filled).toBe(0);
    expect(loadModelLibrary().models.find((m) => m.id === "m1")!.reasoningLevels).toBeUndefined();
  });

  it("backfillAll… : provider compatible OpenAI non-Ollama → niveaux cachés appliqués", async () => {
    const provider = makeProvider({
      type: "openai-compatible",
      baseUrl: "https://api.deepseek.com",
      discoveredModels: [{
        id: "deepseek-v4.1-flash",
        name: "x",
        reasoning: true,
        reasoningLevels: ["low", "medium", "high"],
      }],
    });
    saveProviders([provider]);
    seedRegisteredModel();

    const filled = await backfillAllOllamaProvidersReasoningLevels();
    expect(filled).toBe(1);
    expect(loadModelLibrary().models.find((m) => m.id === "m1")!.reasoningLevels)
      .toEqual(["low", "medium", "high"]);
  });
});
// ── Backfill de la capacité VISION (fs simulé) ────────
// Sans ce backfill, un modèle déjà enregistré garde POUR TOUJOURS la valeur de
// l'heuristique de nom (« Clef » → false) et reste absent du sélecteur
// « Vision Model », même après un scan qui a révélé `capabilities.vision: true`.
describe("backfillRegisteredModelVision (fs simulé)", () => {
  /** Sème un modèle DÉJÀ enregistré (nom opaque raté par `inferVision`). */
  function seedClef(extra: Record<string, unknown> = {}): void {
    saveModelLibrary({
      models: [{
        id: "m1",
        providerId: "p1",
        modelId: "Clef",
        name: "Clef",
        isDefault: true,
        reasoning: false,
        vision: false,
        contextWindow: 262144,
        maxTokens: 8192,
        visionOverride: "auto",
        ...extra,
      }],
      defaultModelId: "m1",
      projectModes: {},
    } as any);
  }

  beforeEach(() => {
    fsState.files = {};
  });

  it("vision déclarée par le provider sur un nom raté par l'heuristique → `vision` persisté true", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "http://10.10.0.5:3008/v1" });
    saveProviders([provider]);
    seedClef();
    expect(inferVision("Clef")).toBe(false); // l'heuristique rate ce nom

    const changed = await backfillRegisteredModelVision(provider, [
      { id: "Clef", name: "Clef", vision: true },
    ]);
    expect(changed).toBe(1);

    const persisted = loadModelLibrary().models.find((m) => m.id === "m1")!;
    expect(persisted.vision).toBe(true);
    expect(resolveModelCapability(persisted, "vision")).toBe(true);
  });

  it("provider qui déclare l'absence de vision → corrige une valeur fausse (pas de modèle fantôme)", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "http://10.10.0.5:3008/v1" });
    saveProviders([provider]);
    seedClef({ modelId: "Beam", name: "Beam", vision: true });

    const changed = await backfillRegisteredModelVision(provider, [
      { id: "Beam", name: "Beam", vision: false },
    ]);
    expect(changed).toBe(1);
    expect(loadModelLibrary().models.find((m) => m.id === "m1")!.vision).toBe(false);
  });

  it("le backfill ne touche PAS l'override manuel (visionOverride prime toujours)", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "http://10.10.0.5:3008/v1" });
    saveProviders([provider]);
    seedClef({ visionOverride: "no", vision: true });

    await backfillRegisteredModelVision(provider, [{ id: "Clef", name: "Clef", vision: true }]);
    const persisted = loadModelLibrary().models.find((m) => m.id === "m1")!;
    expect(persisted.visionOverride).toBe("no");
    expect(resolveModelCapability(persisted, "vision")).toBe(false);
  });

  it("provider muet / modèle non enregistré / Anthropic → aucune écriture (0)", async () => {
    const provider = makeProvider({ type: "openai-compatible", baseUrl: "https://api.deepseek.com" });
    saveProviders([provider]);
    seedClef();

    expect(await backfillRegisteredModelVision(provider, [{ id: "Clef", name: "Clef" }])).toBe(0);
    expect(await backfillRegisteredModelVision(provider, [{ id: "Autre", name: "x", vision: true }])).toBe(0);
    expect(await backfillRegisteredModelVision(
      makeProvider({ type: "anthropic", baseUrl: "https://api.anthropic.com" }),
      [{ id: "Clef", name: "Clef", vision: true }],
    )).toBe(0);
    expect(loadModelLibrary().models.find((m) => m.id === "m1")!.vision).toBe(false);
  });
});
