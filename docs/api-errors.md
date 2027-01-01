# Erreurs de l'API — doctrine (texte + `code`)

**Décision actée (2026-12-16)** : *le texte de référence des erreurs serveur est en **ANGLAIS** partout, et chaque erreur réellement affichée porte un **`code`** que l'interface traduit si elle le connaît.*

## 1. Forme de la réponse

```json
{ "error": "Provider not found", "code": "PROVIDER_NOT_FOUND" }
```

- **`error`** : texte **anglais**, lisible, **inchangé** pour les clients existants.
- **`code`** : code stable, **MAJUSCULES_TIRETS_BAS**, **préfixé par sa zone**
  (`PROVIDER_*`, `MODEL_LIBRARY_*`, `SHARED_MEMORY_*`, `AGENT_*`, `SETTINGS_*`).
- **ADDITIF** : ajouter un `code` ne casse **rien**. Un client qui ne lit que `error`
  continue de fonctionner ; les champs annexes existants (`details`, `max`,
  `breakingChanges`, `plan`…) sont conservés tels quels.
- Les codes déjà en place avant cette doctrine (`GIT_*`, `STORAGE_CORRUPT`,
  `GIT_CREDENTIALS_INVALID_HOST`) suivent la même forme et **ne changent pas**.

Les erreurs **internes / non affichables** (`e.message` d'un `catch`, sorties de
git, erreurs du SDK, `console.*`/logs) restent **brutes et sans `code`** : elles
ne sont pas traduites, l'interface les affiche telles quelles.

## 2. Côté interface

- Table **`code → clé i18n`** : `frontend/src/i18n/error-codes.ts`
  (`ERROR_CODE_KEYS`), résolue par `resolveServerError(t, body, fallback)` :
  1. `code` **connu** → texte traduit (`fr`/`en`) ;
  2. `code` **inconnu** → texte `error` du serveur, **tel quel** ;
  3. ni l'un ni l'autre → `fallback` de l'appelant (jamais de message vide).
- Points d'entrée branchés :
  - `frontend/src/utils/api.ts` (`parseJsonResponse`) — toutes les API qui
    passent par ce helper (bibliothèque de modèles, routage, mise à jour du SDK,
    git…) ;
  - `ModelLibraryModal.tsx` — test de connexion d'un fournisseur
    (`runTest`), erreurs de création/modification/suppression (`responseError`) ;
  - `SettingsModal.tsx` — toast d'enregistrement de la concurrence ;
  - `SecurityTab.tsx` — origines autorisées.
- Un code **sans** entrée dans la table se comporte comme avant (texte serveur
  affiché) : ajouter un code côté serveur n'exige donc **pas** de toucher à
  l'interface pour rester correct.
- Les erreurs **qui ne viennent pas du backend** (SDK, réseau, git brut) ne sont
  pas traduites.

## 3. Table des codes

### Fournisseurs — `backend/src/routes/providers.ts`, `backend/src/pi/providers.ts`

| Code | Texte anglais | HTTP |
| --- | --- | --- |
| `PROVIDER_TYPE_REQUIRED` | `type required` | 400 |
| `PROVIDER_TYPE_INVALID` | `Unknown type: <type>[. Valid: …]` | 400 |
| `PROVIDER_TYPE_IMMUTABLE` | `type cannot be changed` | 400 |
| `PROVIDER_MAX_CONCURRENT_INVALID` | `maxConcurrentCalls must be an integer between 1 and 100000` | 400 |
| `PROVIDER_NOT_FOUND` | `Provider not found` | 404 |
| `PROVIDER_URL_INVALID` | `Invalid URL` / `Only http/https URLs are allowed` / `URL must include a hostname` | 400 |
| `PROVIDER_TEST_BLOCKED_PRIVATE` | `Blocked private address: <ip>` (idem loopback / link-local) | 400 |
| `PROVIDER_TEST_HTTP_ERROR` | `HTTP <status>[: <corps tronqué>]` (résultat de test `ok:false`) | 200 |
| `PROVIDER_KEY_MISSING` | `API key required for Google Gemini` (résultat de test `ok:false`) | 200 |
| `PROVIDER_TEST_FAILED` | message réseau/DNS/timeout, ou `DNS resolution failed for hostname: <host>` | 400 / 200 |

> Le **test de connexion** renvoie `{ ok: false, models: [], error, code, durationMs }` :
> le `code` est **à côté** de `error` dans le résultat (pas d'enveloppe d'erreur HTTP).

### Bibliothèque de modèles — `backend/src/routes/model-library.ts`

| Code | Texte anglais | HTTP |
| --- | --- | --- |
| `MODEL_LIBRARY_MODE_REQUIRED` | `mode is required for enabled/config/routing` | 400 |
| `MODEL_LIBRARY_MODEL_UNKNOWN` | `Unknown model in library: <modelId>` | 400 |
| `MODEL_LIBRARY_MODEL_FIELDS_REQUIRED` | `providerId and modelId required` | 400 |
| `MODEL_LIBRARY_SOURCE_PROJECT_REQUIRED` | `sourceProjectId is required` | 400 |
| `MODEL_LIBRARY_ROUTING_REQUIRED` | `routing is required` | 400 |
| `MODEL_LIBRARY_NO_TARGET_PROJECT` | `No target project for this scope` | 400 |
| `MODEL_LIBRARY_ROUTING_APPLY_FAILED` | `Failed to apply routing` | 400 |

### Mémoire partagée — `backend/src/routes/shared-memory.ts` (API externe)

| Code | Texte anglais | HTTP |
| --- | --- | --- |
| `SHARED_MEMORY_AUTH_REQUIRED` | `Authentication required: local request, or a valid 'Authorization: Bearer <agent token>' header, or a valid 'X-API-Key: <librarian key>' header.` | 401 |
| `SHARED_MEMORY_READ_FAILED` | `Internal error while reading memories.` / `Internal error while reading the memory.` | 500 |
| `SHARED_MEMORY_NOT_FOUND` | `Memory "<id>" not found.` | 404 |
| `SHARED_MEMORY_CONTENT_REQUIRED` | `'content' is required and must be a non-empty string.` | 400 |
| `SHARED_MEMORY_CONTENT_TOO_LARGE` | `'content' exceeds the maximum size of 20 KB.` | 413 |
| `SHARED_MEMORY_BODY_TOO_LARGE` | `Request body exceeds the maximum size of 20 KB.` | 413 |
| `SHARED_MEMORY_TYPE_INVALID` | `'type' invalid (<v>). Accepted values: preference \\| decision \\| pattern. The "summary" type is reserved for internal checkpoints.` | 400 |
| `SHARED_MEMORY_TITLE_REQUIRED` | `'title' is required (or must be derivable from a non-empty line of 'content').` | 400 |
| `SHARED_MEMORY_TITLE_NOT_SLUGIFIABLE` | `Title has no alphanumeric character.` | 400 |
| `SHARED_MEMORY_TAG_RESERVED` | `Tags starting with "external:" are reserved for the server (…) and cannot be provided by the client.` | 400 |
| `SHARED_MEMORY_SAVE_FAILED` | `Failed to save memory "<title>".` | 500 |
| `SHARED_MEMORY_WRITE_FAILED` | `Internal error while writing the memory.` | 500 |
| `SHARED_MEMORY_SUMMARY_PROTECTED` | `Deletion refused: "<id>" is a compaction checkpoint (type 'summary'), managed automatically by the compaction-checkpoint extension.` | 403 |
| `SHARED_MEMORY_DELETE_FAILED` | `Failed to delete "<id>".` / `Internal error while deleting the memory.` | 500 |
| `SHARED_MEMORY_NAMESPACE_UNSUPPORTED` | `Namespace "<seg>" is not implemented. Only "public" (alias of the global store) is available in v1.` | 501 |
| `SHARED_MEMORY_ROUTE_UNKNOWN` | `Unknown route. See docs/shared-memory-api.md.` | 404 |

### API agent — `backend/src/middleware/agent-auth.ts`

| Code | Texte anglais | HTTP |
| --- | --- | --- |
| `AGENT_API_NOT_CONFIGURED` | `Agent API not configured. Create an API key in Settings → API Keys.` | 503 |
| `AGENT_AUTH_HEADER_MISSING` | `Missing or invalid Authorization header. Use: Bearer <token>` | 401 |
| `AGENT_TOKEN_INVALID` | `Invalid agent token` | 403 |

### Réglages — `backend/src/routes/settings.ts`, `backend/src/routes/concurrency-validation.ts`, `backend/src/routes/buildfarm-settings.ts`

| Code | Texte anglais (`error`) | HTTP |
| --- | --- | --- |
| `SETTINGS_ALREADY_UP_TO_DATE` | `already up to date` (`success: false`) | 200 |
| `SETTINGS_INVALID_TARGET_VERSION` | `invalid target version` | 400 |
| `SETTINGS_UPDATE_ACK_REQUIRED` | `breaking_changes_ack_required` | 409 |
| `SETTINGS_DOCKERHUB_USERNAME_REQUIRED` | `dockerhub_username_required` | 400 |
| `SETTINGS_DOCKERHUB_TOKEN_REQUIRED` | `dockerhub_token_required` | 400 |
| `SETTINGS_DOCKERHUB_LOGIN_FAILED` | `dockerhub_login_failed` | 400 |
| `SETTINGS_ORIGINS_INVALID` | `invalid_origin_list` | 400 |
| `SETTINGS_ORIGINS_TOO_MANY` | `too_many_origins` | 400 |
| `SETTINGS_BUILDFARM_INVALID` | `invalid buildfarm setting` | 400 |
| `SETTINGS_BUILDFARM_PROJECT_UNKNOWN` | `unknown project id` | 400 |
| `SETTINGS_BUILDFARM_TOO_MANY_STEPS` | `too many buildfarm commands` | 400 |
| `SETTINGS_BUILDFARM_COMMAND_INVALID` | `invalid buildfarm command` | 400 |
| `SETTINGS_BUILDFARM_DOSSIER_INVALID` | `invalid buildfarm step folder` | 400 |
| `SETTINGS_BUILDFARM_EXCLUSIONS_INVALID` | `invalid buildfarm exclusions` | 400 |
| `SETTINGS_BUILDFARM_TIMEOUT_INVALID` | `invalid buildfarm timeout` | 400 |
| `SETTINGS_OUTPUT_MARGIN_INVALID` | `margin must be an integer number of tokens (or null for automatic)` | 400 |
| `SETTINGS_OUTPUT_MARGIN_OUT_OF_RANGE` | `margin must be between 0 and 65536 tokens` | 400 |
| `SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID` | `invalid buildfarm step timeout` | 400 |
| `SETTINGS_PROVIDER_MODEL_REQUIRED` | `provider and modelId required` | 400 |
| `SETTINGS_PROJECT_ID_REQUIRED` | `projectId required` | 400 |
| `SETTINGS_THINKING_LEVEL_REQUIRED` | `level is required` | 400 |
| `SETTINGS_CONCURRENCY_MAX_SLOTS_INVALID` | `maxLLMSlots must be an integer between 1 and 100000` | 400 |
| `SETTINGS_CONCURRENCY_PROVIDER_MAP_INVALID` | `providerMaxLLMSlots must be an object` | 400 |
| `SETTINGS_CONCURRENCY_PROVIDER_KEY_INVALID` | `providerMaxLLMSlots: invalid provider key "<key>"` | 400 |
| `SETTINGS_CONCURRENCY_PROVIDER_SLOTS_INVALID` | `providerMaxLLMSlots.<key> must be an integer between 1 and 100000` | 400 |
| `SETTINGS_CONCURRENCY_QUEUE_TIMEOUT_INVALID` | `queueTimeoutMs must be an integer between 5000 and 43200000` | 400 |
| `SETTINGS_CONCURRENCY_STREAM_SILENCE_INVALID` | `streamSilenceTimeoutMs must be 0 (unlimited) or an integer between 30000 and 86400000` | 400 |
| `SETTINGS_CONCURRENCY_AGENT_TIMEOUT_INVALID` | `agentHardTimeoutMs must be an integer between 0 and 86400000` | 400 |

> Les valeurs `error` de `settings.ts` étaient déjà des codes machine
> (`invalid_origin_list`, `too_many_origins`…) : elles sont **inchangées** (des
> clients/tests s'y fient) et doublées d'un `code` préfixé `SETTINGS_*`.

### Graphe de code CBM — `backend/src/routes/cbm.ts`, `backend/src/pi/cbm-reindex.ts`

| Code | Texte anglais (`error`) | HTTP |
| --- | --- | --- |
| `CBM_PROJECT_ID_REQUIRED` | `projectId is required` | 400 |
| `CBM_PROJECT_NOT_FOUND` | `Project not found` | 404 |
| `CBM_PROJECT_CWD_MISSING` | `Project has no directory to index` | 400 |
| `CBM_LINKED_NO_SUBPROJECTS` | `Linked project has no resolvable sub-project to index` | 400 |
| `CBM_REINDEX_IN_PROGRESS` | `A CBM reindex is already running` | 409 |
| `CBM_BINARY_NOT_FOUND` | `codebase-memory-mcp binary not found at <chemin>` | 503 |
| `CBM_REINDEX_FAILED` | `CBM indexing failed: <message de CBM>` (+ `report` par cible) | 502 |

## 4. Garde-fous automatiques

- **Backend** — `backend/src/routes/api-error-codes.test.ts` :
  - contrôle **statique** (AST) sur `routes/providers.ts`, `routes/model-library.ts`,
    `routes/shared-memory.ts`, `routes/settings.ts`, `middleware/agent-auth.ts` :
    aucun message d'erreur littéral ne contient de caractère français, et
    **tout** message d'erreur littéral porte un `code` bien formé ;
  - tests HTTP : chaque refus de ces routes renvoie son `code` **et** son texte anglais.
- **Frontend** — `frontend/src/i18n/error-codes.test.ts` :
  chaque code de la table a sa clé dans `fr.ts` **et** `en.ts` ; code connu →
  traduit ; code inconnu → texte serveur ; sans code → texte serveur ;
  intégration `parseJsonResponse`.
- `i18n/parity.test.ts` (parité fr/en) et `i18n/keys.test.ts` (aucune clé
  orpheline) restent verts : les clés de la table sont des littéraux, donc
  comptées comme usages réels.

## 5. Hors périmètre

- Les routes et messages **jamais affichés** (logs, `catch` génériques
  `{ error: e.message }`, sorties git brut, erreurs du SDK) : non traduits, sans
  `code` (sauf les codes `GIT_*` / `STORAGE_CORRUPT` antérieurs).
- Les messages **français restants dans les logs** serveur (hors réponse HTTP).
- Les erreurs **côté client** (SDK, réseau, `fetch` échoué) : brutes, comme avant.
