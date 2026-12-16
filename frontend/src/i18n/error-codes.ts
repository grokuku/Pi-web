// ── Erreurs serveur : traduction PAR CODE ───────────────────────────────────
// Doctrine (docs/api-errors.md) : le backend renvoie ses erreurs en ANGLAIS
// (`{ error: "…" }`) et, pour toute erreur affichable, un `code` stable EN PLUS
// du texte (additif). L'interface :
//   - si le `code` est CONNU (table ci-dessous) → affiche la traduction ;
//   - sinon → affiche le texte `error` du serveur tel quel (comportement
//     historique, jamais de message vide ni de clé technique à l'écran).
//
// Les valeurs sont des CLÉS i18n (chemin pointé) : `i18n/keys.test.ts` vérifie
// qu'aucune clé n'est orpheline — un littéral rangé dans une table compte comme
// un usage réel. Toute clé ajoutée ici doit exister dans fr.ts ET en.ts
// (parité verrouillée par i18n/parity.test.ts).

import type { TFunction } from "./index";

/** code serveur → clé i18n (fr.ts / en.ts). */
export const ERROR_CODE_KEYS: Record<string, string> = {
  // ── Fournisseurs (routes/providers.ts, pi/providers.ts) ──
  PROVIDER_TYPE_REQUIRED: "error.server.provider.typeRequired",
  PROVIDER_TYPE_INVALID: "error.server.provider.typeInvalid",
  PROVIDER_TYPE_IMMUTABLE: "error.server.provider.typeImmutable",
  PROVIDER_MAX_CONCURRENT_INVALID: "error.server.provider.maxConcurrentInvalid",
  PROVIDER_NOT_FOUND: "error.server.provider.notFound",
  PROVIDER_URL_INVALID: "error.server.provider.urlInvalid",
  PROVIDER_TEST_BLOCKED_PRIVATE: "error.server.provider.testBlockedPrivate",
  PROVIDER_TEST_HTTP_ERROR: "error.server.provider.testHttpError",
  PROVIDER_KEY_MISSING: "error.server.provider.keyMissing",
  PROVIDER_TEST_FAILED: "error.server.provider.testFailed",

  // ── Bibliothèque de modèles (routes/model-library.ts) ──
  MODEL_LIBRARY_MODE_REQUIRED: "error.server.modelLibrary.modeRequired",
  MODEL_LIBRARY_MODEL_UNKNOWN: "error.server.modelLibrary.modelUnknown",
  MODEL_LIBRARY_MODEL_FIELDS_REQUIRED: "error.server.modelLibrary.modelFieldsRequired",
  MODEL_LIBRARY_SOURCE_PROJECT_REQUIRED: "error.server.modelLibrary.sourceProjectRequired",
  MODEL_LIBRARY_ROUTING_REQUIRED: "error.server.modelLibrary.routingRequired",
  MODEL_LIBRARY_NO_TARGET_PROJECT: "error.server.modelLibrary.noTargetProject",
  MODEL_LIBRARY_ROUTING_APPLY_FAILED: "error.server.modelLibrary.routingApplyFailed",

  // ── Mémoire partagée (routes/shared-memory.ts — API externe) ──
  SHARED_MEMORY_AUTH_REQUIRED: "error.server.sharedMemory.authRequired",
  SHARED_MEMORY_READ_FAILED: "error.server.sharedMemory.readFailed",
  SHARED_MEMORY_NOT_FOUND: "error.server.sharedMemory.notFound",
  SHARED_MEMORY_CONTENT_REQUIRED: "error.server.sharedMemory.contentRequired",
  SHARED_MEMORY_CONTENT_TOO_LARGE: "error.server.sharedMemory.contentTooLarge",
  SHARED_MEMORY_BODY_TOO_LARGE: "error.server.sharedMemory.bodyTooLarge",
  SHARED_MEMORY_TYPE_INVALID: "error.server.sharedMemory.typeInvalid",
  SHARED_MEMORY_TITLE_REQUIRED: "error.server.sharedMemory.titleRequired",
  SHARED_MEMORY_TITLE_NOT_SLUGIFIABLE: "error.server.sharedMemory.titleNotSlugifiable",
  SHARED_MEMORY_TAG_RESERVED: "error.server.sharedMemory.tagReserved",
  SHARED_MEMORY_SAVE_FAILED: "error.server.sharedMemory.saveFailed",
  SHARED_MEMORY_WRITE_FAILED: "error.server.sharedMemory.writeFailed",
  SHARED_MEMORY_SUMMARY_PROTECTED: "error.server.sharedMemory.summaryProtected",
  SHARED_MEMORY_DELETE_FAILED: "error.server.sharedMemory.deleteFailed",
  SHARED_MEMORY_NAMESPACE_UNSUPPORTED: "error.server.sharedMemory.namespaceUnsupported",
  SHARED_MEMORY_ROUTE_UNKNOWN: "error.server.sharedMemory.routeUnknown",

  // ── API agent (middleware/agent-auth.ts) ──
  AGENT_API_NOT_CONFIGURED: "error.server.agent.notConfigured",
  AGENT_AUTH_HEADER_MISSING: "error.server.agent.headerMissing",
  AGENT_TOKEN_INVALID: "error.server.agent.tokenInvalid",

  // ── Réglages (routes/settings.ts, routes/concurrency-validation.ts) ──
  SETTINGS_ALREADY_UP_TO_DATE: "error.server.settings.alreadyUpToDate",
  SETTINGS_INVALID_TARGET_VERSION: "error.server.settings.invalidTargetVersion",
  SETTINGS_UPDATE_ACK_REQUIRED: "error.server.settings.updateAckRequired",
  SETTINGS_DOCKERHUB_USERNAME_REQUIRED: "error.server.settings.dockerhubUsernameRequired",
  SETTINGS_DOCKERHUB_TOKEN_REQUIRED: "error.server.settings.dockerhubTokenRequired",
  SETTINGS_DOCKERHUB_LOGIN_FAILED: "error.server.settings.dockerhubLoginFailed",
  SETTINGS_ORIGINS_INVALID: "error.server.settings.originsInvalid",
  SETTINGS_ORIGINS_TOO_MANY: "error.server.settings.originsTooMany",
  SETTINGS_PROVIDER_MODEL_REQUIRED: "error.server.settings.providerModelRequired",
  SETTINGS_PROJECT_ID_REQUIRED: "error.server.settings.projectIdRequired",
  SETTINGS_THINKING_LEVEL_REQUIRED: "error.server.settings.thinkingLevelRequired",
  SETTINGS_CONCURRENCY_MAX_SLOTS_INVALID: "error.server.settings.concurrencyMaxSlotsInvalid",
  SETTINGS_CONCURRENCY_PROVIDER_MAP_INVALID: "error.server.settings.concurrencyProviderMapInvalid",
  SETTINGS_CONCURRENCY_PROVIDER_KEY_INVALID: "error.server.settings.concurrencyProviderKeyInvalid",
  SETTINGS_CONCURRENCY_PROVIDER_SLOTS_INVALID: "error.server.settings.concurrencyProviderSlotsInvalid",
  SETTINGS_CONCURRENCY_QUEUE_TIMEOUT_INVALID: "error.server.settings.concurrencyQueueTimeoutInvalid",
  SETTINGS_CONCURRENCY_STREAM_SILENCE_INVALID: "error.server.settings.concurrencyStreamSilenceInvalid",
  SETTINGS_CONCURRENCY_AGENT_TIMEOUT_INVALID: "error.server.settings.concurrencyAgentTimeoutInvalid",
};

/** Clé i18n d'un code serveur (undefined si le code est inconnu). */
export function errorCodeKey(code: unknown): string | undefined {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(ERROR_CODE_KEYS, code)
    ? ERROR_CODE_KEYS[code]
    : undefined;
}

/**
 * Traduction d'un code serveur. `undefined` si le code est inconnu (l'appelant
 * retombe alors sur le texte `error` du serveur).
 */
export function translateErrorCode(t: TFunction, code: unknown): string | undefined {
  const key = errorCodeKey(code);
  return key ? t(key) : undefined;
}

/** Corps d'erreur serveur tel que renvoyé par les routes. */
export interface ServerErrorBody {
  error?: unknown;
  code?: unknown;
}

/**
 * Message à afficher pour une réponse d'erreur du backend :
 *   1. `code` connu → traduction i18n ;
 *   2. sinon → texte `error` du serveur tel quel ;
 *   3. sinon → `fallback` (ou chaîne vide : jamais de « undefined » à l'écran).
 */
export function resolveServerError(
  t: TFunction,
  body: ServerErrorBody | null | undefined,
  fallback = "",
): string {
  const translated = translateErrorCode(t, body?.code);
  if (translated) return translated;
  if (typeof body?.error === "string" && body.error.trim()) return body.error;
  return fallback;
}
