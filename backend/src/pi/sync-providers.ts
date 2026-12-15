import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import path from "path";
import type { ProviderConfig } from "./providers.js";
import type { RegisteredModel, ModelLibrary } from "./model-library.js";
import { inferContextWindow, ollamaCompatOptions, reasoningLevelMapForModel, PROVIDER_PRESETS } from "./providers.js";
import { resolveModelCapability } from "./model-library.js";
import { resolveProviderApiKey } from "./provider-auth.js";
import { getModelsJsonPath } from "./agent-dir.js";

const DATA_DIR = path.join(process.cwd(), ".data");

// ── Write models.json for Pi SDK ──────────────────────

export async function writeModelsJson(
  providers: ProviderConfig[],
  library: ModelLibrary
): Promise<void> {
  // Group models by provider
  const modelsByProvider = new Map<string, RegisteredModel[]>();
  for (const model of library.models) {
    if (!modelsByProvider.has(model.providerId)) {
      modelsByProvider.set(model.providerId, []);
    }
    modelsByProvider.get(model.providerId)!.push(model);
  }

  // Build Pi SDK models.json format
  const providerEntries: Record<string, any> = {};

  for (const provider of providers) {
    const models = modelsByProvider.get(provider.id) || [];
    if (models.length === 0 && provider.type !== "ollama") continue; // Skip providers with no models (except Ollama for discovery)

    const preset = getProviderPreset(provider.type);
    // BUG « No API key for provider_x/... » : la sentinelle n'était posée QUE pour
    // type === "ollama". Un provider openai-compatible sans clé (cas llama.cpp
    // server) était donc écrit dans models.json SANS champ apiKey → à chaque
    // reload du registre (boot, delete provider, sync model-library…), le SDK
    // échouait à composer le provider (« no authentication method configured »),
    // le retirait du runtime, et le setModel du sendPrompt suivant throw
    // « No API key for provider_x/model ». La sentinelle est désormais posée sur
    // TOUS les types (helper partagé provider-auth.ts, même convention que
    // session.ts et harness-orchestrator) : les serveurs locaux ignorent la clé.
    const apiKey = resolveProviderApiKey(provider.apiKey);
    // Identifiant d'API du SDK Pi (ex. "anthropic-messages") : source unique
    // PROVIDER_PRESETS (providers.ts), plus de table recopiée ici.
    const apiType = preset.apiType;

    const piProvider: any = {
      baseUrl: provider.baseUrl || preset.defaultBaseUrl,
      api: apiType,
      // Ollama (local ET Cloud) refuse le rôle `developer` que le SDK émet pour
      // les modèles reasoning → 400 « body.messages.0: Input tag 'developer' ».
      // Provider-level : le SDK reporte `config.compat` dans chaque modèle
      // composé depuis models.json (provider-composer.js, modelFromJson →
      // mergeCompat(providerConfig.compat, definition.compat)).
      ...ollamaCompatOptions(provider),
    };

    if (apiKey) {
      piProvider.apiKey = apiKey;
    }

    if (models.length > 0) {
      piProvider.models = models.map((m) => {
        // Capacité de raisonnement RÉSOLUE : override manuel > détection autoritaire
        // (Ollama /api/show) > heuristique de nom. C'est ce champ que le SDK lit
        // pour gater les niveaux de réflexion (reasoning=false ⇒ ["off"]).
        const reasoning = resolveModelCapability(m, "reasoning");
        const contextWindow = m.contextWindow > 0 ? m.contextWindow : inferContextWindow(m.modelId);
        // Capacités RÉSOLUES (vue > détection) : c'est ce champ "input" que le SDK
        // charge depuis models.json — un champ "input": ["text"] pour un modèle
        // avec visionOverride "yes" faisait échouer l'envoi d'images
        // ("image omitted: model does not support images").
        const vision = resolveModelCapability(m, "vision");
        const audio = resolveModelCapability(m, "audio");
        const input: ("text" | "image" | "audio")[] = ["text"];
        if (vision) input.push("image");
        if (audio) input.push("audio");
        // Table de traduction niveau SDK → `reasoning_effort` :
        //  - Ollama : rend le contrôle « off » RÉEL ("none"), sinon Ollama
        //    ré-active le thinking de lui-même (contrôle fantôme) ;
        //  - compatible OpenAI : dérivée des niveaux DÉCLARÉS (effort.supported_levels)
        //    pour ne jamais envoyer de valeur non acceptée ;
        //  - informations inconnues : aucune table (comportement SDK par défaut).
        const thinkingLevelMap = reasoningLevelMapForModel(provider, m);
        return {
          id: m.modelId,
          name: `${m.name} (${provider.name})`,
          reasoning,
          input,
          contextWindow,
          maxTokens: m.maxTokens > 0 ? m.maxTokens : 16384,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
        };
      });
    }

    // Use the provider ID as the Pi provider name
    // This ensures our internal IDs match what Pi SDK expects
    providerEntries[provider.id] = piProvider;
  }

  // Read existing models.json to preserve non-managed providers
  // MÊME résolveur que le SDK (PI_CODING_AGENT_DIR sinon ~/.pi/agent) : sans ça,
  // quand la variable est définie, Pi-Web écrivait dans un fichier que le SDK ne
  // lit jamais.
  const MODELS_JSON_PATH = getModelsJsonPath();
  let existing: any = {};
  try {
    if (existsSync(MODELS_JSON_PATH)) {
      existing = JSON.parse(readFileSync(MODELS_JSON_PATH, "utf-8"));
    }
  } catch {}

  // Merge: replace providers we manage, keep others
  const existingProviders = existing?.providers || {};
  const managedProviderIds = new Set(providers.map((p) => p.id));

  // Collect all provider IDs that are managed by our system (provider_xxx prefix)
  // Also track known provider types that we may have created
  const knownManagedPrefixes = providers.map((p) => p.id);
  // Also consider any provider_ keys as managed (from previous runs)
  for (const key of Object.keys(existingProviders)) {
    if (key.startsWith("provider_")) {
      knownManagedPrefixes.push(key);
    }
  }

  // Build merged: start with non-managed, add our managed ones
  const mergedProviders: Record<string, any> = {};
  
  // Well-known provider names that our system may manage
  const WELL_KNOWN_PROVIDERS = ["ollama", "openai", "anthropic", "google", "openrouter"];
  const managedTypes = new Set(providers.map(p => p.type));
  
  // Keep only existing providers that are NOT managed by us
  for (const [key, value] of Object.entries(existingProviders)) {
    // Skip if this is one of our managed provider IDs
    if (knownManagedPrefixes.includes(key) || key.startsWith("provider_")) {
      continue;
    }
    // Skip well-known providers if we now manage that provider type
    // (e.g., remove legacy "ollama" if we have a provider_abc Ollama)
    if (WELL_KNOWN_PROVIDERS.includes(key) && managedTypes.size > 0) {
      const existingBaseUrl = ((value as any)?.baseUrl || "").toLowerCase();
      // Check if any of our providers has a similar base URL
      const isManagedByUs = providers.some(p => {
        const ourBaseUrl = (p.baseUrl || getProviderPreset(p.type).defaultBaseUrl).toLowerCase();
        return existingBaseUrl.includes(new URL(ourBaseUrl).hostname);
      });
      if (isManagedByUs) continue;
    }
    mergedProviders[key] = value;
  }

  // Add/update managed providers (including known types like "ollama" that we now manage)
  for (const [id, entry] of Object.entries(providerEntries)) {
    mergedProviders[id] = entry;
  }

  const output = { providers: mergedProviders };

  // Ensure directory exists
  const dir = path.dirname(MODELS_JSON_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  writeFileSync(MODELS_JSON_PATH, JSON.stringify(output, null, 2));
  console.log(`[sync] Wrote ${Object.keys(mergedProviders).length} providers to models.json`);
}

// ── Helper ─────────────────────────────────────────────

function getProviderPreset(type: string): (typeof PROVIDER_PRESETS)[keyof typeof PROVIDER_PRESETS] {
  return PROVIDER_PRESETS[type as keyof typeof PROVIDER_PRESETS] || PROVIDER_PRESETS["openai-compatible"];
}