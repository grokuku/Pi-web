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
  SETTINGS_ISOLATION_INVALID: "error.server.settings.isolationInvalid",
  SETTINGS_ISOLATION_UNAVAILABLE: "error.server.settings.isolationUnavailable",
  // Buildfarm (autotest en fond) — routes/settings.ts + routes/buildfarm-settings.ts
  SETTINGS_BUILDFARM_INVALID: "error.server.settings.buildfarmInvalid",
  SETTINGS_BUILDFARM_PROJECT_UNKNOWN: "error.server.settings.buildfarmProjectUnknown",
  SETTINGS_BUILDFARM_TOO_MANY_STEPS: "error.server.settings.buildfarmTooManySteps",
  SETTINGS_BUILDFARM_COMMAND_INVALID: "error.server.settings.buildfarmCommandInvalid",
  SETTINGS_BUILDFARM_DOSSIER_INVALID: "error.server.settings.buildfarmDossierInvalid",
  SETTINGS_BUILDFARM_EXCLUSIONS_INVALID: "error.server.settings.buildfarmExclusionsInvalid",
  SETTINGS_BUILDFARM_TIMEOUT_INVALID: "error.server.settings.buildfarmTimeoutInvalid",
  SETTINGS_OUTPUT_MARGIN_INVALID: "error.server.settings.outputMarginInvalid",
  SETTINGS_OUTPUT_MARGIN_OUT_OF_RANGE: "error.server.settings.outputMarginOutOfRange",
  SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID: "error.server.settings.buildfarmStepTimeoutInvalid",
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

  // ── Générateur d'images — serveur ComfyUI (routes/images.ts, images/config.ts) ──
  IMAGES_URL_REQUIRED: "error.server.images.urlRequired",
  IMAGES_URL_INVALID: "error.server.images.urlInvalid",
  IMAGES_URL_BLOCKED: "error.server.images.urlBlocked",
  IMAGES_URL_UNRESOLVABLE: "error.server.images.urlUnresolvable",
  IMAGES_TIMEOUT_INVALID: "error.server.images.timeoutInvalid",
  IMAGES_OUTPUT_DIR_INVALID: "error.server.images.outputDirInvalid",
  IMAGES_TEST_TIMEOUT: "error.server.images.testTimeout",
  IMAGES_TEST_UNREACHABLE: "error.server.images.testUnreachable",
  IMAGES_TEST_HTTP_ERROR: "error.server.images.testHttpError",
  IMAGES_TEST_BAD_RESPONSE: "error.server.images.testBadResponse",

  // ── Générateur d'images — workflows ComfyUI PAR PROJET (routes/images.ts, images/workflows.ts) ──
  IMAGES_PROJECT_INVALID: "error.server.images.projectInvalid",
  IMAGES_PROJECT_NOT_FOUND: "error.server.images.projectNotFound",
  IMAGES_WORKFLOW_NOT_FOUND: "error.server.images.workflowNotFound",
  IMAGES_WORKFLOW_INVALID: "error.server.images.workflowInvalid",
  IMAGES_WORKFLOW_FORMAT_UNSUPPORTED: "error.server.images.workflowFormatUnsupported",
  IMAGES_WORKFLOW_LABEL_DUPLICATE: "error.server.images.workflowLabelDuplicate",
  IMAGES_WORKFLOW_LABEL_UNSUPPORTED: "error.server.images.workflowLabelUnsupported",
  IMAGES_WORKFLOW_LABELS_MISSING: "error.server.images.workflowLabelsMissing",
  IMAGES_WORKFLOW_NAME_INVALID: "error.server.images.workflowNameInvalid",
  IMAGES_WORKFLOW_NAME_DUPLICATE: "error.server.images.workflowNameDuplicate",
  IMAGES_WORKFLOW_DESCRIPTION_INVALID: "error.server.images.workflowDescriptionInvalid",
  IMAGES_WORKFLOW_DESCRIPTION_TOO_LONG: "error.server.images.workflowDescriptionTooLong",
  IMAGES_WORKFLOW_INSTRUCTIONS_INVALID: "error.server.images.workflowInstructionsInvalid",
  IMAGES_WORKFLOW_INSTRUCTIONS_TOO_LONG: "error.server.images.workflowInstructionsTooLong",
  IMAGES_WORKFLOW_RATIO_INVALID: "error.server.images.workflowRatioInvalid",
  IMAGES_WORKFLOW_TOO_LARGE: "error.server.images.workflowTooLarge",
  IMAGES_WORKFLOW_LIMIT_REACHED: "error.server.images.workflowLimitReached",
  IMAGES_WORKFLOWS_STORAGE_CORRUPT: "error.server.images.workflowsStorageCorrupt",
  IMAGES_WORKFLOWS_STORAGE_FAILED: "error.server.images.workflowsStorageFailed",

  // ── Générateur d'images — client ComfyUI + générateur (images/comfy-client.ts, images/generator.ts) ──
  IMAGES_COMFY_NOT_CONFIGURED: "error.server.images.comfyNotConfigured",
  IMAGES_COMFY_URL_INVALID: "error.server.images.comfyUrlInvalid",
  IMAGES_COMFY_URL_BLOCKED: "error.server.images.comfyUrlBlocked",
  IMAGES_COMFY_UNREACHABLE: "error.server.images.comfyUnreachable",
  IMAGES_COMFY_HTTP_ERROR: "error.server.images.comfyHttpError",
  IMAGES_COMFY_PROMPT_REJECTED: "error.server.images.comfyPromptRejected",
  IMAGES_COMFY_TIMEOUT: "error.server.images.comfyTimeout",
  IMAGES_COMFY_BAD_RESPONSE: "error.server.images.comfyBadResponse",
  IMAGES_COMFY_NOT_IMAGE: "error.server.images.comfyNotImage",
  IMAGES_COMFY_IMAGE_TOO_LARGE: "error.server.images.comfyImageTooLarge",
  IMAGES_COMFY_NO_IMAGE: "error.server.images.comfyNoImage",
  IMAGES_COMFY_EXECUTION_FAILED: "error.server.images.comfyExecutionFailed",
  IMAGES_COMFY_JOB_LOST: "error.server.images.comfyJobLost",
  IMAGES_COMFY_GENERATION_TIMEOUT: "error.server.images.comfyGenerationTimeout",
  IMAGES_COMFY_CANCELLED: "error.server.images.comfyCancelled",
  IMAGES_PROMPT_REQUIRED: "error.server.images.promptRequired",
  IMAGES_PROMPT_TOO_LONG: "error.server.images.promptTooLong",
  IMAGES_NEGATIVE_TOO_LONG: "error.server.images.negativeTooLong",
  IMAGES_MODEL_INVALID: "error.server.images.modelInvalid",
  IMAGES_SIZE_INVALID: "error.server.images.sizeInvalid",
  IMAGES_RATIO_INVALID: "error.server.images.ratioInvalid",
  IMAGES_SEED_INVALID: "error.server.images.seedInvalid",
  IMAGES_WORKFLOW_LABEL_MISSING: "error.server.images.workflowLabelMissing",
  IMAGES_WORKFLOW_NODE_MISSING: "error.server.images.workflowNodeMissing",
  IMAGES_PROJECT_ROOT_INVALID: "error.server.images.projectRootInvalid",
  IMAGES_IMAGE_PATH_ESCAPE: "error.server.images.imagePathEscape",
  IMAGES_IMAGE_WRITE_FAILED: "error.server.images.imageWriteFailed",

  // ── Identifiants git (routes/git-credentials.ts, routes/projects.ts) ──
  GIT_CREDENTIALS_INVALID: "error.server.gitCredentials.invalid",
  GIT_CREDENTIALS_INVALID_HOST: "error.server.gitCredentials.invalidHost",
  GIT_CREDENTIALS_EXISTS: "error.server.gitCredentials.exists",
  CREDENTIALS_STORE_UNREADABLE: "error.server.gitCredentials.storeUnreadable",
  GIT_REMOTE_HOST_UNKNOWN: "error.server.gitCredentials.remoteHostUnknown",

  // ── Injection d'une image du projet dans le fil (routes/images.ts, lot 5) ──
  IMAGES_INJECT_PATH_INVALID: "error.server.images.injectPathInvalid",
  IMAGES_INJECT_FILE_NOT_FOUND: "error.server.images.injectFileNotFound",
  IMAGES_INJECT_NOT_IMAGE: "error.server.images.injectNotImage",

  // ── Graphe de code CBM — réindexation à la demande (routes/cbm.ts, pi/cbm-reindex.ts) ──
  CBM_PROJECT_ID_REQUIRED: "error.server.cbm.projectIdRequired",
  CBM_PROJECT_NOT_FOUND: "error.server.cbm.projectNotFound",
  CBM_PROJECT_CWD_MISSING: "error.server.cbm.projectCwdMissing",
  CBM_LINKED_NO_SUBPROJECTS: "error.server.cbm.linkedNoSubprojects",
  CBM_REINDEX_IN_PROGRESS: "error.server.cbm.reindexInProgress",
  CBM_BINARY_NOT_FOUND: "error.server.cbm.binaryNotFound",
  CBM_REINDEX_FAILED: "error.server.cbm.reindexFailed",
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
