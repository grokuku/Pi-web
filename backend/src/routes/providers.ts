import { Router, type Response } from "express";
import type { Request } from "../utils/http-types.js";
import {
  loadProviders,
  addProvider,
  updateProvider,
  deleteProvider,
  getProvider,
  testProviderConnection,
  toPublicProvider,
  normalizeMaxConcurrentCalls,
  isOpenAiModelListType,
  syncConcurrencyProviderLimits,
  MAX_CONCURRENT_CALLS,
  type ProviderConfig,
  type ProviderType,
  PROVIDER_PRESETS,
} from "../pi/providers.js";
import { validateHttpUrl } from "../utils/ssrf.js";
import { logger } from "../utils/logger.js";

const router = Router();

// ── Traçabilité des mutations ─────────────────────────
// Chaque création/modification/suppression est journalisée (horodatage via
// logger, méthode, id ciblé, champs modifiés). La VALEUR de la clé API n'est
// JAMAIS écrite : seul un booléen « clé modifiée » est tracé.
function changedFields(existing: ProviderConfig, updates: Partial<ProviderConfig>): string[] {
  const fields: string[] = [];
  if (updates.name !== undefined && updates.name !== existing.name) fields.push("name");
  if (updates.type !== undefined && updates.type !== existing.type) fields.push("type");
  if (updates.baseUrl !== undefined && updates.baseUrl !== existing.baseUrl) fields.push("baseUrl");
  if (updates.apiKey !== undefined && updates.apiKey !== existing.apiKey) fields.push("apiKey");
  if (
    updates.maxConcurrentCalls !== undefined &&
    updates.maxConcurrentCalls !== existing.maxConcurrentCalls
  ) {
    fields.push("maxConcurrentCalls");
  }
  return fields;
}

// ── Propagation au moteur (SDK Pi) ────────────────────
// `providers.json` n'est PAS ce que lit le SDK : le SDK lit
// `~/.pi/agent/models.json`, régénéré ici PUIS rechargé dans le registre.
// Sans cet appel, une clé / une baseUrl enregistrée n'atteint le moteur qu'au
// prochain redémarrage (« No API key found for the selected model »).
// Ordre impératif : écrire le fichier D'ABORD, recharger le registre ENSUITE.
async function syncEngineModels(): Promise<void> {
  try {
    const { writeModelsJson } = await import("../pi/sync-providers.js");
    const { loadModelLibrary } = await import("../pi/model-library.js");
    await writeModelsJson(loadProviders(), loadModelLibrary());
    const { reloadModelRegistry } = await import("../pi/session.js");
    await reloadModelRegistry();
  } catch (e) {
    // Ne casse jamais la mutation : le provider est déjà persisté.
    console.warn("[providers] Failed to sync models.json:", e);
  }
}

// ── Codes d'erreur FOURNISSEURS ───────────────────────
// Doctrine (docs/api-errors.md) : le texte de référence est en ANGLAIS et
// chaque erreur affichable porte un `code` stable, en plus du texte `error`.
// Additif : un client qui ne lit que `error` continue de fonctionner.
// L'interface TRADUIT par `code` si elle le connaît, sinon affiche `error`.
export const PROVIDER_ERROR_CODES = {
  typeRequired: "PROVIDER_TYPE_REQUIRED",
  typeInvalid: "PROVIDER_TYPE_INVALID",
  typeImmutable: "PROVIDER_TYPE_IMMUTABLE",
  maxConcurrentInvalid: "PROVIDER_MAX_CONCURRENT_INVALID",
  notFound: "PROVIDER_NOT_FOUND",
  urlInvalid: "PROVIDER_URL_INVALID",
  testBlockedPrivate: "PROVIDER_TEST_BLOCKED_PRIVATE",
  testFailed: "PROVIDER_TEST_FAILED",
} as const;

/**
 * Classe une erreur du test de connexion (SSRF / URL invalide / échec réseau).
 * `validateHttpUrl` (utils/ssrf.ts) lève des Error à message fixe : on s'appuie
 * sur ces préfixes plutôt que sur un type, sans changer son contrat.
 */
function classifyProviderTestError(message: string): string {
  if (/^Blocked (link-local|loopback|private) address/i.test(message)) {
    return PROVIDER_ERROR_CODES.testBlockedPrivate;
  }
  if (/^(Invalid URL|Only http\/https URLs are allowed|URL must include a hostname)/i.test(message)) {
    return PROVIDER_ERROR_CODES.urlInvalid;
  }
  return PROVIDER_ERROR_CODES.testFailed;
}

// ── GET all providers ─────────────────────────────────

router.get("/", (_req: Request, res: Response) => {
  try {
    const providers = loadProviders();
    res.json(providers.map(toPublicProvider));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ── POST create provider ──────────────────────────────

router.post("/", async (req: Request, res: Response) => {
  try {
    const { name, type, baseUrl, apiKey, maxConcurrentCalls } = req.body;
    if (!type) {
      return res.status(400).json({ error: "type required", code: PROVIDER_ERROR_CODES.typeRequired });
    }
    if (!PROVIDER_PRESETS[type as ProviderType]) {
      return res.status(400).json({
        error: `Unknown type: ${type}. Valid: ${Object.keys(PROVIDER_PRESETS).join(", ")}`,
        code: PROVIDER_ERROR_CODES.typeInvalid,
      });
    }
    // Limite de concurrence : entier 1..MAX, sinon 400 (pas de repli silencieux).
    if (maxConcurrentCalls !== undefined && normalizeMaxConcurrentCalls(maxConcurrentCalls) === undefined) {
      return res.status(400).json({
        error: `maxConcurrentCalls must be an integer between 1 and ${MAX_CONCURRENT_CALLS}`,
        code: PROVIDER_ERROR_CODES.maxConcurrentInvalid,
      });
    }

    const preset = PROVIDER_PRESETS[type as ProviderType];
    const provider = addProvider({
      name: name || type,
      type,
      baseUrl: baseUrl || preset.defaultBaseUrl,
      apiKey: apiKey || undefined,
      maxConcurrentCalls: normalizeMaxConcurrentCalls(maxConcurrentCalls),
    });

    // Le provider est la source de vérité → resynchronise la map du moteur.
    await syncConcurrencyProviderLimits();
    // Le SDK lit models.json : régénère-le et recharge le registre.
    await syncEngineModels();
    // Trace de création : jamais la valeur de la clé API, seulement sa présence.
    logger.info("providers", `POST /api/providers → ${provider.id}`, {
      id: provider.id,
      name: provider.name,
      type: provider.type,
      baseUrl: provider.baseUrl,
      maxConcurrentCalls: provider.maxConcurrentCalls,
      apiKeyProvided: !!provider.apiKey,
    });
    res.json(toPublicProvider(provider));
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

// ── PUT update provider ───────────────────────────────

router.put("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { name, type, baseUrl, apiKey, maxConcurrentCalls } = req.body;

    const existing = getProvider(id);
    if (!existing) {
      return res.status(404).json({ error: "Provider not found", code: PROVIDER_ERROR_CODES.notFound });
    }

    const updates: Partial<ProviderConfig> = {};
    if (name !== undefined) updates.name = name;
    if (type !== undefined) {
      if (!PROVIDER_PRESETS[type as ProviderType]) {
        return res.status(400).json({
          error: `Unknown type: ${type}`,
          code: PROVIDER_ERROR_CODES.typeInvalid,
        });
      }
      // Le type est IMMUABLE en édition (l'UI le verrouille) : refuser toute
      // tentative de changement évite un écrasement accidentel. Un envoi du
      // même type (cas normal) reste accepté sans effet.
      if (type !== existing.type) {
        logger.warn("providers", `PUT /api/providers/${id} → type refusé`, {
          id,
          from: existing.type,
          to: type,
        });
        return res.status(400).json({
          error: "type cannot be changed",
          code: PROVIDER_ERROR_CODES.typeImmutable,
        });
      }
      updates.type = type;
    }
    if (baseUrl !== undefined) updates.baseUrl = baseUrl;
    if (apiKey !== undefined) updates.apiKey = apiKey;
    // Limite de concurrence : entier 1..MAX, sinon 400 (champ absent = inchangé).
    if (maxConcurrentCalls !== undefined) {
      const parsed = normalizeMaxConcurrentCalls(maxConcurrentCalls);
      if (parsed === undefined) {
        return res.status(400).json({
          error: `maxConcurrentCalls must be an integer between 1 and ${MAX_CONCURRENT_CALLS}`,
          code: PROVIDER_ERROR_CODES.maxConcurrentInvalid,
        });
      }
      updates.maxConcurrentCalls = parsed;
    }

    // ── Invalidation du badge de connexion ──
    // Changer la clé ou l'URL invalide le test précédent : sans cela, le badge
    // « ✓ CONNECTÉ » restait vert alors que le serveur testé n'était plus
    // celui configuré. Une modification sans effet (maxConcurrentCalls,
    // name…) n'invalide RIEN.
    const baseUrlChanged = updates.baseUrl !== undefined && updates.baseUrl !== existing.baseUrl;
    const apiKeyChanged = updates.apiKey !== undefined && updates.apiKey !== existing.apiKey;
    if (baseUrlChanged || apiKeyChanged) {
      updates.connectionStatus = "untested";
      updates.connectionError = undefined;
      updates.lastTestedAt = undefined;
      // La liste de modèles vient de l'ANCIEN serveur : on la jette.
      if (baseUrlChanged) updates.discoveredModels = [];
    }

    const provider = updateProvider(id, updates);
    // Le provider est la source de vérité → resynchronise la map du moteur.
    await syncConcurrencyProviderLimits();
    // Le SDK lit models.json : régénère-le et recharge le registre.
    await syncEngineModels();
    // Trace de modification : id ciblé + champs réellement changés. La valeur
    // de la clé API n'est jamais journalisée (seulement « modifiée : oui/non »).
    logger.info("providers", `PUT /api/providers/${id}`, {
      id,
      name: provider.name,
      fields: changedFields(existing, updates),
      apiKeyChanged: updates.apiKey !== undefined && updates.apiKey !== existing.apiKey,
    });
    res.json(toPublicProvider(provider));
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

// ── DELETE provider ───────────────────────────────────

router.delete("/:id", async (req: Request, res: Response) => {
  try {
    // Récupéré AVANT suppression pour tracer le provider visé (nom/type).
    const target = getProvider(req.params.id);
    await deleteProvider(req.params.id);

    // Le provider est la source de vérité → retire sa limite du moteur.
    await syncConcurrencyProviderLimits();

    // Trace de suppression (id ciblé + identité, jamais de secret).
    logger.info("providers", `DELETE /api/providers/${req.params.id}`, {
      id: req.params.id,
      name: target?.name,
      type: target?.type,
    });

    // Regenerate models.json for Pi SDK after cleanup
    await syncEngineModels();

    res.json({ success: true });
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

// ── POST test provider connection ─────────────────────

/**
 * Un test de connexion peut-il viser une IP privée / loopback ?
 *
 * Oui pour les types auto-hébergés (Ollama local/LAN, `openai-compatible`,
 * `openai-responses` — ce dernier vise typiquement un gateway LAN type
 * Switchy). Non pour les SaaS publics (anthropic, google).
 * Exporté pour être testé directement (règle anti-SSRF).
 */
export function testAllowsLocalNetwork(type: ProviderType): boolean {
  return type === "ollama" || isOpenAiModelListType(type);
}

router.post("/:id/test", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const provider = getProvider(id);
    if (!provider) {
      return res.status(404).json({ error: "Provider not found", code: PROVIDER_ERROR_CODES.notFound });
    }

    // Allow overriding baseUrl/apiKey in the test request (clé saisie non
    // encore enregistrée dans le panneau d'édition).
    const testProvider = { ...provider };
    if (req.body?.baseUrl) testProvider.baseUrl = req.body.baseUrl;
    if (req.body?.apiKey) testProvider.apiKey = req.body.apiKey;
    // Un test sur une config DIFFÉRENTE de celle enregistrée ne doit pas
    // écrire connectionStatus/discoveredModels : le badge porterait sur une
    // configuration qui n'existe pas sur le disque.
    const overrideUsed =
      (typeof req.body?.baseUrl === "string" && !!req.body.baseUrl && req.body.baseUrl !== provider.baseUrl) ||
      (typeof req.body?.apiKey === "string" && !!req.body.apiKey && req.body.apiKey !== provider.apiKey);

    // SSRF : autorise les réseaux privés/loopback uniquement pour les types
    // couramment auto-hébergés (ollama, openai-compatible, openai-responses —
    // ce dernier pour un gateway LAN type Switchy). Pour anthropic et google
    // (SaaS publics), on bloque tout sauf les IP publiques.
    const allowLocal = testAllowsLocalNetwork(testProvider.type);
    await validateHttpUrl(testProvider.baseUrl, {
      allowPrivate: allowLocal,
      allowLoopback: allowLocal,
    });

    const result = await testProviderConnection(testProvider, { persist: !overrideUsed });
    res.json(result);
  } catch (e: any) {
    const message = e?.message || String(e);
    res.status(400).json({ error: message, code: classifyProviderTestError(message) });
  }
});

export default router;