import { createAgentSession, DefaultResourceLoader, ModelRegistry, SessionManager, SettingsManager, ModelRuntime, buildSessionContext, estimateTokens } from "@earendil-works/pi-coding-agent";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { fileURLToPath } from "url";
import path from "path";
import { unlinkSync, existsSync, mkdirSync, readdirSync, rmdirSync, statSync } from "fs";
import os from "os";
import {
  loadModelLibrary,
  getModeModel,
  getProjectModeConfig,
  getProjectRoutingConfig,
  getDefaultModel,
  getCommitModel,
  getModel,
  setProjectActiveMode,
  resolveModelCapability,
  resolveSessionModelState,
} from "./model-library.js";
import { getPiAgentDir } from "./agent-dir.js";
import type { AgentMode, RegisteredModel } from "./model-library.js";
import type { Route, SignalsInput, ThinkingLevel } from "./routing-types.js";
import { classifierTypeOf, confidenceThresholdFor, DEFAULT_SYSTEM_ONE_CONFIDENCE_THRESHOLD } from "./routing-types.js";
import { describeClassifierRejection, extractSignals, isRoutingActive, isRoutingEnabled, llmClassifier, pickRoutedModel, pickRoutedThinkingLevel, pickRoutingDefaultModel, resolveRoute, systemOneClassifier } from "./routing.js";
import { resolveThinkingLevel } from "./thinking.js";
import { getProviderDisplayName, ollamaCompatOptions, reasoningLevelMapForModel } from "./providers.js";
import { recordUsage } from "../routes/usage.js";
import { concurrencyManager, DEFAULT_LLM_PROVIDER } from "./concurrency.js";
import { StreamSilenceDetector, hardTimeoutMessage, streamSilenceMessage } from "./stream-silence.js";
import { warnIfThinkingOnlyTruncatedTurn } from "./response-guard.js";
import { observeActivityEvent, clearProjectActivity } from "./project-activity.js";
import { buildProviderFailureLog, buildRetryLog, type LlmLogEntry } from "./provider-retry-log.js";
import { getVisionModelInfo, describeImageWithVisionModel, sanitizeErrorText } from "../routes/attachments.js";
import { createDesignTools } from "./design-tools.js";
import { createCommitDraftTool } from "./commit-draft-tool.js";
import { appendDraft } from "./commit-draft.js";
import { librarianTools } from "./librarian-tools.js";
import { memoryTools } from "./memory-tools.js";
import { previewTools } from "./preview-tools.js";
// BARRIÈRE A de l'isolation disque : outil `bash` de Pi-Web (homonyme de
// l'outil intégré du SDK, donc prioritaire) dont l'exécution passe par `bwrap`
// quand le réglage .data/isolation.json est actif (relu à chaque appel).
import { createIsolationBashTool } from "./isolation-bash-tool.js";
// BUILDFARM (autotest en fond) : outils de l'orchestrateur (lancer_autotest /
// arreter_autotest), déclencheur automatique de fin de tour et livraison du
// rapport (customType `buildfarm_result`) dans le fil du projet.
import { createBuildfarmTools } from "./buildfarm-tools.js";
import {
  deliverBuildfarmResultToSession,
  notifyBuildfarmTurnEnded,
  setBuildfarmDelivery,
} from "./buildfarm.js";
import { filterImagesForModel } from "./image-budget.js";
import {
  plafonnerSortie,
  peutReessayerSansChamp,
} from "./output-cap.js";
// LOT 2 : correspondance clientMsgId (navigateur) → entrée de session, pour une
// confirmation EXACTE des messages utilisateur dans pi_history.
import {
  armClientMsgId,
  consumePendingClientMsg,
  releaseClientMsgId,
  withClientMsgId,
  PENDING_CLIENT_MSG_STEER_TTL_MS,
} from "./client-msg-map.js";
// LOT 2a (refonte chat) : pont d'émission des événements sous-agents + filtre
// du contexte LLM pour les entrées custom subagent_activity (persistées SANS
// coût LLM). Voir harness-stream.ts pour la note sur le pont globalThis.
import {
  registerSubagentEmitter,
  filterNonConversationalFromContext,
  withNonConversationalMark,
  normalizeLegacyDelegateToolNames,
  neutralizeUnavailableToolErrors,
  DELEGATE_TOOL_NAME,
} from "./harness-stream.js";
// Règles d'activation des tools (module PUR, cf. tool-whitelist.ts) : importées
// pour l'usage INTERNE + ré-exportées plus bas pour ne pas casser l'API publique.
import { activeToolsForMode, filterPlatformTools, isHarnessToolAllowed } from "./tool-whitelist.js";
import { buildMemoryInjection } from "./memory-service.js";
import type { PiWebPromptContext } from "./system-prompt.js";
// Branchement des extensions du SDK : `createMcpExtension()` dans les factories +
// `bindExtensions()` (seul émetteur de `session_start`, donc seul point de
// connexion des serveurs MCP). Détail et garde-fous : extension-bindings.ts.
import { createPiWebExtensionFactories, bindPiWebExtensions } from "./extension-bindings.js";
// Contexte temporel pour le MODÈLE (date + heure de l'UTILISATEUR, compactes).
// Injecté via un CustomMessage display:false → invisible pour l'utilisateur,
// visible par le LLM (cf. date-context.ts). La zone vient du navigateur : le
// process backend tourne en UTC, son « heure locale » n'est pas la sienne.
import { buildDateContextMessage, dateContextDeliveryOptions } from "./date-context.js";
import { resolveProviderApiKey } from "./provider-auth.js";
// LOT 2 (orchestrateur interactif) : réinjection des résultats de sous-agents.
// Logique pure (options de livraison + lotissement) testée dans
// harness-result-delivery.test.ts.
import {
  buildResultMessageContent,
  createResultBatcher,
  resultDeliveryOptions,
  type ResultBatcher,
  type SubagentResultPayload,
} from "./harness-result-delivery.js";
import { getProject, getAllProjects } from "../projects/manager.js";
import { logger } from "../utils/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Répertoire de configuration global du SDK : MÊME résolveur que le SDK
// (`PI_CODING_AGENT_DIR` sinon `~/.pi/agent`) — cf. agent-dir.ts. Évalué
// paresseusement pour suivre l'environnement au moment de l'usage.
function getAgentDir(): string {
  return getPiAgentDir();
}

/**
 * Compute a project-specific session directory.
 * Uses ~/.pi/agent/sessions/projects/<projectId>/ to isolate sessions
 * per project, preventing cwd collisions between projects.
 */
function getProjectSessionDir(projectId: string): string {
  const agentDir = path.join(os.homedir(), ".pi", "agent");
  const dir = path.join(agentDir, "sessions", "projects", projectId);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export interface PiSessionState {
  session: AgentSession | null;
  isStreaming: boolean;
  cwd: string;
  unsubscribe: (() => void) | null;
  projectId: string;
  activeMode: AgentMode;       // current active mode (default "code")
  harnessAborted: boolean;      // was harness run aborted by user
  harnessSteerMessages: string[]; // messages queued for harness while streaming
  allowWebSearch: boolean;       // allow firecrawl tools (disabled by default, librarian_search replaces them)
  lastRoute?: Route;            // dernière décision de routage (fondation routing R2)
}

// ─── Multi-project session map ──────────────────────────
// Instead of a single global session, we maintain one session per project.
// Sessions survive across WebSocket connections and can be resumed from disk.
const sessionsByProject = new Map<string, PiSessionState>();

// ─── Créations de session en vol (anti-course) ─────────────
// pi_start est rejoué à la reconnexion WS (BUG-83) et peut donc arriver juste
// avant un pi_prompt mis en file : sans sérialisation, deux createPiSession
// concurrents (ou un sendPrompt qui lit sessionsByProject avant la fin de la
// création) provoquaient « No active Pi session for this project ». On
// mémorise la promesse de création pour que tout appel concurrent l'attende.
const pendingSessionCreations = new Map<string, Promise<PiSessionState>>();

// Shared instances - reused across sessions
// ModelRuntime is async to create, so we initialize lazily
let sharedModelRuntime: ModelRuntime | null = null;
let sharedModelRegistry: ModelRegistry | null = null;

/**
 * Ensure the shared ModelRuntime and ModelRegistry are initialized.
 * Must be called before any model lookups or session creation.
 */
async function ensureModelSystem(): Promise<void> {
  if (!sharedModelRuntime || !sharedModelRegistry) {
    sharedModelRuntime = await ModelRuntime.create();
    sharedModelRegistry = new ModelRegistry(sharedModelRuntime);
    console.log("[PiSession] ModelRuntime and ModelRegistry initialized");
  }
}

// Pending config per project: applied when a session is created/resumed
const pendingModelByProject = new Map<string, { provider: string; modelId: string }>();
const pendingThinkingByProject = new Map<string, string>();

type EventCallback = (event: AgentSessionEvent, projectId: string) => void;
let eventCallbacks = new Set<EventCallback>();

// Track active tool executions
const activeToolCalls: Map<
  string,
  {
    toolName: string;
    args: any;
    output: string;
    startTime: number;
    projectId: string;
    isStreaming?: boolean;
    isError?: boolean;
  }
> = new Map();

// (C3) Horodate de début de la tentative assistant en cours, par projet :
// permet d'annoncer la DURÉE d'une tentative ratée dans le log d'erreur
// provider (message_start → message_end). Écrasée à chaque reprise.
const assistantAttemptStartedAt = new Map<string, number>();

// ── Plafond de SORTIE (« sortie ≤ fenêtre − entrée », par requête) ──────────
// Le budget d'un modèle ne peut pas garantir plus que ce qu'il reste de la
// fenêtre : il est recalculé À CHAQUE REQUÊTE (output-cap.ts, fonction pure).
// Le SDK Pi clampe déjà de son côté avec une marge ≥ 4 096 (cf. output-cap.ts) :
// ce plafond ne peut donc jamais être PLUS BAS que le sien — il borne la
// DÉCLARATION du modèle et reste un filet si le SDK cessait de clamper.
/** Budget DÉCLARÉ par modèle (WeakMap : la mutation par requête ne dérive pas). */
const declaredMaxTokensByModel = new WeakMap<object, number>();
/** Dernier échec assistant vu par projet (pour le réessai une fois). */
const lastAssistantErrorByProject = new Map<string, { errorMessage?: string; api?: string }>();
/** Projets ayant déjà consommé leur réessai « sans le champ » (un seul). */
const outputCapRetryUsedByProject = new Set<string>();
/** Projets pour lesquels la prochaine requête part SANS budget de sortie. */
const outputCapRetryPendingByProject = new Map<string, boolean>();

/** Réglage global de la marge (absent = calcul automatique 1 % borné). */
function readOutputMarginSetting(): number | undefined {
  try {
    const value = loadModelLibrary().sortieMarge;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Applique (ou retire) le budget de sortie du modèle AVANT une requête.
 * Appelée depuis le wrapper `convertToLlm`, qui tourne juste avant CHAQUE
 * envoi au fournisseur.
 */
function applyOutputCap(model: any, session: any, projectId: string): void {
  try {
    if (!model || typeof model !== "object") return;
    let declared = declaredMaxTokensByModel.get(model);
    if (declared === undefined && typeof model.maxTokens === "number") {
      declared = model.maxTokens;
      declaredMaxTokensByModel.set(model, model.maxTokens);
    }
    if (outputCapRetryPendingByProject.get(projectId) === true) {
      // Réessai « sans le champ » (décision 3) : le SDK n'écrit le budget que
      // s'il est défini/positif ⇒ 0 = champ OMIS (voir champSortieOmissible).
      model.maxTokens = 0;
      return;
    }
    if (declared === undefined) return;
    const usage = typeof session?.getContextUsage === "function" ? session.getContextUsage() : null;
    const { maxTokens } = plafonnerSortie({
      fenetre: model.contextWindow,
      entree: usage?.tokens ?? null,
      maxDemande: declared,
      margeReglee: readOutputMarginSetting(),
    });
    if (typeof maxTokens === "number") model.maxTokens = maxTokens;
  } catch {
    // Un plafond impossible à calculer ne doit JAMAIS empêcher l'envoi.
  }
}

/**
 * Réessai UNE SEULE FOIS sans le champ de sortie, après une erreur
 * fournisseur du type « max_tokens > fenêtre − entrée » (décision 3).
 *
 * ⚠️ Le champ ne peut être omis QUE pour les API dont le constructeur de
 * requête n'écrit le budget que s'il est défini (openai-completions /
 * responses / codex / azure — `champSortieOmissible`). Anthropic, Google,
 * Mistral et Bedrock EXIGENT `max_tokens` : aucun réessai n'y est tenté (un
 * envoi à 0 serait refusé) — l'erreur remonte telle quelle.
 */
function planOutputCapRetry(projectId: string, session: any): boolean {
  const last = lastAssistantErrorByProject.get(projectId);
  lastAssistantErrorByProject.delete(projectId);
  if (!last) return false;
  const ag = session as any;
  const model = ag?.model ?? ag?.agent?.model;
  const api = last.api ?? model?.api;
  if (!peutReessayerSansChamp({
    errorMessage: last.errorMessage ?? "",
    api,
    dejaReessaye: outputCapRetryUsedByProject.has(projectId),
  })) return false;
  if (typeof ag?.agent?.continue !== "function") return false;
  outputCapRetryUsedByProject.add(projectId);
  outputCapRetryPendingByProject.set(projectId, true);
  logger.warn(
    "llm",
    `[output-cap] sortie plafonnée refusée (${model?.provider ?? "?"}/${model?.id ?? "?"}) : réessai UNE fois sans le champ`,
  );
  return true;
}


// Écrit une entrée d'observabilité LLM (échec provider / reprise) via le
// logger FICHIER : contrairement à console.log, elle survit et est greppable
// dans .data/logs/backend-*.log (le diagnostic d'incident n'a plus besoin des
// transcripts de session). Aucune donnée sensible : le module pur masque les
// motifs de secrets et tronque le message.
function logLlmEntry(entry: LlmLogEntry | null): void {
  if (!entry) return;
  logger[entry.level](entry.category, entry.message, entry.details);
}

// Stale entry cleanup: remove entries older than 5 minutes
const TOOL_CALL_TTL_MS = 5 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, tc] of activeToolCalls) {
    if (now - tc.startTime > TOOL_CALL_TTL_MS) {
      activeToolCalls.delete(id);
    }
  }
}, 60_000);

export function getActiveToolCalls() {
  return activeToolCalls;
}

export async function reloadModelRegistry(): Promise<void> {
  await ensureModelSystem();
  // Refresh existing registry (keeps dynamically registered providers like Ollama)
  // instead of creating a new empty one that would lose them.
  try {
    // reloadConfig() removed in SDK 0.82+ — refresh() on ModelRuntime reloads config & models
    await sharedModelRuntime!.refresh();
    await sharedModelRegistry!.refresh();
  } catch {
    // If refresh fails, recreate from scratch
    sharedModelRuntime = await ModelRuntime.create();
    sharedModelRegistry = new ModelRegistry(sharedModelRuntime);
  }
}

export function getModelRegistry(): ModelRegistry {
  if (!sharedModelRegistry) throw new Error("ModelRegistry not initialized. Call ensureModelSystem() first.");
  return sharedModelRegistry;
}

/** Get the shared ModelRuntime for direct API calls (completeSimple, etc.) */
export function getModelRuntime(): ModelRuntime {
  if (!sharedModelRuntime) throw new Error("ModelRuntime not initialized. Call ensureModelSystem() first.");
  return sharedModelRuntime;
}

// AuthStorage is no longer directly accessible — ModelRuntime handles auth internally.
// HarnessEngine should use getModelRuntime() instead.

// ── Session timeout helper (DÉTECTEUR DE SILENCE) ──
// Filet de sécurité du MODE CODE : le run n'est plus borné par une DURÉE fixe
// (l'ancien SESSION_TIMEOUT_MS de 5 min tuait un long travail en mode code).
// Il est borné par un SILENCE de flux : tant que la session émet des
// événements (deltas, tool calls…), le compteur de silence se réinitialise →
// une génération de plusieurs heures n'est PAS coupée. Seul un silence réel
// (aucun événement pendant le délai configuré, défaut 15 min) provoque un arrêt
// PROPRE, au message honnête.
//
// ⚠️ L'acquisition du slot LLM a lieu AVANT le démarrage du détecteur : une
// attente légitime en file n'est donc jamais comptée comme du silence.
// Conservé pour le mode code / usages futurs bornés (le chemin harness utilise
// le détecteur de l'extension, cf. harness-orchestrator).

/** Période de vérification du détecteur de silence (ms). */
export const SESSION_SILENCE_CHECK_INTERVAL_MS = 5_000;

export async function withSessionTimeout(
  promise: Promise<void>,
  session: AgentSession,
  projectId: string,
  label: string,
): Promise<void> {
  // BUG-59 : slotKey unique par appel pour éviter la réentrance par projectId
  // Concurrency par provider : le slot consomme la limite du provider du modèle
  // de la session (fallback "__default__" si le provider est inconnu — jamais
  // de rejet pour provider inconnu, cf. ConcurrencyManager).
  const provider = session.model?.provider ?? "__default__";
  const slotKey = `${provider}::${projectId}::${label}`;
  // Acquire LLM slot (respects max parallel LLM calls, per provider)
  await concurrencyManager.acquireLLMSlot(slotKey, label, provider);

  // Délais lus au runtime (config modifiable sans redémarrage).
  const detector = new StreamSilenceDetector({
    silenceTimeoutMs: concurrencyManager.getStreamSilenceTimeoutMs(),
    hardTimeoutMs: concurrencyManager.getAgentHardTimeoutMs(),
    // LOT 6 : portée des attentes légitimes déclarées par les OUTILS (ex.
    // `generer_image` en cours de génération ComfyUI) via le registre partagé
    // `stream-wait.ts`. Un run silencieux HORS attente déclarée reste coupé.
    waitKey: projectId,
  });
  // Chaque événement de CE projet prouve que le flux vit → reset du silence.
  const unsubscribe = subscribeToEvents((_event, pid) => {
    if (pid === projectId) detector.touch();
  });

  let timer: ReturnType<typeof setInterval> | null = null;
  const timeoutPromise = new Promise<void>((_, reject) => {
    timer = setInterval(() => {
      const verdict = detector.evaluate();
      if (verdict.status !== "silence" && verdict.status !== "hard-timeout") return;
      if (timer) clearInterval(timer);
      void (async () => {
        try {
          await session.abort();
        } catch {}
        // (debug) reason:"timeout" : rend cet agent_end synthétisé par le
        // détecteur distinguable d'un vrai event agent_end émis par le SDK.
        emitToSubscribers({ type: "agent_end", reason: "timeout" } as any, projectId);
        emitSessionUpdate(projectId);
        stopStreamingHeartbeat(projectId);
        reject(new Error(
          verdict.status === "hard-timeout"
            ? hardTimeoutMessage(label, verdict.elapsedMs)
            : streamSilenceMessage(label, verdict.silentMs)
        ));
      })();
    }, SESSION_SILENCE_CHECK_INTERVAL_MS);
    // Ne pas maintenir le process en vie à cause d'un timer orphelin.
    (timer as any)?.unref?.();
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearInterval(timer);
    unsubscribe();
    concurrencyManager.releaseLLMSlot(slotKey);
  }
}

// Compteur monotone pour rendre chaque slotKey UNIQUE par appel (et non par
// session/projet) : deux appels concurrents d'un même projet ne se partagent
// donc pas un slot par réentrance, et le release de l'un ne libère pas le slot
// de l'autre.
let llmSlotSeq = 0;

/**
 * Exécute un appel LLM de session en acquérant un slot de concurrence du
 * provider du modèle, puis en le LIBÉRANT TOUJOURS (finally) — succès,
 * exception, abort ou timeout. Le slot couvre l'appel fourni et rien d'autre.
 *
 * ⚠️ Anti-deadlock : ne jamais englober l'attente d'une sous-délégation dans
 * `fn` (le slot serait conservé pendant que les sous-agents tentent de
 * démarrer). Ici `fn` = un prompt()/completeSimple() borné.
 */
async function withLLMSlot<T>(
  provider: string | undefined,
  projectId: string,
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  const effectiveProvider = provider || DEFAULT_LLM_PROVIDER;
  const slotKey = `${effectiveProvider}::${projectId}::${label}::${++llmSlotSeq}`;
  await concurrencyManager.acquireLLMSlot(slotKey, label, effectiveProvider);
  try {
    return await fn();
  } finally {
    concurrencyManager.releaseLLMSlot(slotKey);
  }
}

export function subscribeToEvents(callback: EventCallback): () => void {
  eventCallbacks.add(callback);
  return () => { eventCallbacks.delete(callback); };
}

// ── (perf #4) Throttle des deltas de streaming ────────────────────────────
// Les events message_update (text_delta / thinking_delta) sont bufferisés par
// projet et flushés toutes les 40 ms. Les deltas consécutifs de même type sont
// FUSIONNÉS (concat des strings delta) pour réduire drastiquement le nombre de
// frames WS (1 event = 1 frame). Tout event NON-delta force un flush immédiat
// du buffer AVANT son forward, préservant l'ordre. À la fin d'un run
// (agent_settled, timeout, erreur), le flush est déclenché par ces events
// non-delta, donc aucune perte.
const DELTA_FLUSH_MS = 40;
const deltaBuffers = new Map<string, { text: string; thinking: string; hasText: boolean; hasThinking: boolean }>();
const deltaTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Un event est un « delta » à throttler s'il s'agit d'un message_update portant
// un assistantMessageEvent de type text_delta ou thinking_delta.
function isDeltaEvent(event: AgentSessionEvent): boolean {
  if (event.type !== "message_update") return false;
  const d = (event as any).assistantMessageEvent;
  return !!d && (d.type === "text_delta" || d.type === "thinking_delta");
}

// Vide le buffer d'un projet en émettant les deltas fusionnés (même format que
// celui attendu par applyPiEvent du frontend : message_update + assistantMessageEvent).
function flushDeltaBuffer(projectId: string): void {
  const buf = deltaBuffers.get(projectId);
  if (!buf) return;
  deltaBuffers.delete(projectId);
  const timer = deltaTimers.get(projectId);
  if (timer) { clearTimeout(timer); deltaTimers.delete(projectId); }
  if (buf.hasText) {
    rawEmitToSubscribers({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: buf.text } } as any, projectId);
  }
  if (buf.hasThinking) {
    rawEmitToSubscribers({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: buf.thinking } } as any, projectId);
  }
}

// Émission brute (sans throttle) vers tous les callbacks abonnés.
// LOT 2a : EXPORTÉE — le module harness-stream.ts (via le tool delegate de
// l'extension harness-orchestrator) émet les événements sous-agents enveloppés
// {type:"subagent", …} en DIRECT, sans passer par le buffer 40 ms de
// emitToSubscribers (qui fusionne les deltas par type — inadapté aux events
// structurés hétérogènes). Le comportement existant est inchangé.
export function rawEmitToSubscribers(event: AgentSessionEvent, projectId: string) {
  // Canal « activité par projet » : l'état actif/inactif est suivi ICI, point
  // de passage UNIQUE de tous les events (session principale ET enveloppes
  // sous-agent via le pont globalThis) — donc indépendamment de l'abonnement
  // des sockets. N'émet qu'une frame minimale {projectId, active} (cf.
  // project-activity.ts) : aucun contenu d'event n'est transmis.
  observeActivityEvent(event, projectId);
  // Garde-fou « réponse vide » : avertit (log) quand un tour assistant terminé
  // n'a produit QUE de la réflexion, tronquée par le budget (cause racine PEH).
  // Pur log — aucune émission ni reprompt (pas de double facturation).
  warnIfThinkingOnlyTruncatedTurn(event, projectId);
  // BUILDFARM : déclencheur AUTOMATIQUE de l'autotest en fond. Point de passage
  // unique de tous les events (session principale ET enveloppes de délégation,
  // comme le canal d'activité ci-dessus). Ne réagit qu'à la FIN D'UN RUN
  // (`agent_settled` non avorté, ou `subagent_end`) — jamais à un simple delta
  // de streaming. Best-effort : n'échoue jamais, ne bloque jamais.
  notifyBuildfarmTurnEnded(event, projectId, sessionsByProject.get(projectId)?.cwd);
  for (const cb of eventCallbacks) {
    try { cb(event, projectId); } catch (e) { console.error("Event callback error:", e); }
  }
}

// ── LOT 2a : pont d'émission vers harness-stream.ts ──────────
// L'extension harness-orchestrator est chargée par le SDK via jiti
// (moduleCache:false) : un import statique de session.ts depuis l'extension
// créerait une DEUXIÈME instance de ce module (avec son propre Set
// `eventCallbacks` vide) → les émissions partiraient dans le vide. On publie
// donc l'émetteur RÉEL (cette instance ESM native) sur un symbole globalThis,
// lu par harness-stream.resolveSubagentEmitter(). Aucun changement de
// comportement pour les abonnés existants. Le cast englobe l'enveloppe
// {type:"subagent", …}, qui n'est pas un AgentSessionEvent du SDK.
registerSubagentEmitter((event, projectId) =>
  rawEmitToSubscribers(event as AgentSessionEvent, projectId)
);

// ── BUILDFARM : livraison du rapport d'autotest ──────────
// Même décision que pour les résultats de sous-agents : c'est le BACKEND qui
// livre, car la session du projet peut avoir été rechargée/disposée pendant le
// job. La session est résolue AU MOMENT de la livraison ; l'échec est
// best-effort et ne remonte jamais. `buildfarm.ts` n'importe pas le SDK : le
// callback est injecté ici (un seul câblage, testable).
setBuildfarmDelivery(async (projectId, report) => {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) {
    console.warn(`[buildfarm] No session for ${projectId} — rapport ${report.verdict} non livré`);
    return;
  }
  try {
    await deliverBuildfarmResultToSession(state.session as any, report, isSessionStreaming(projectId));
    console.log(`[buildfarm] rapport livré pour ${projectId} (${report.verdict})`);
  } catch (e: any) {
    console.error(`[buildfarm] delivery failed for ${projectId}: ${e?.message || e}`);
  }
});

// ── LOT 2a (renfort) : pont global de résolution cwd → projectId ──────────
// L'extension harness-orchestrator (chargée par jiti, MÊME process) a besoin
// du projectId pour router les events sous-agents vers les sockets ABONNÉS au
// projet. Son fallback HTTP (/api/projects) échoue EN SILENCE si le cwd ne
// matche pas exactement (symlink, slash final, chemin normalisé différemment) :
// elle retombe alors sur le NOM DE DOSSIER, qu'aucun socket n'a souscrit →
// « silence total » du streaming. Ce pont SYNCHRONE s'appuie sur les sessions
// en mémoire (source de vérité) et normalise les chemins. L'extension le lit
// en priorité via globalThis (cf. resolveProjectId de l'extension).
const RESOLVE_PROJECT_ID_KEY = "__piWebResolveProjectIdByCwd__";

/**
 * Choisit le projectId d'un cwd à partir de ses CANDIDATS (ids de projets).
 *
 * Règle : la résolution doit être UNIVOQUE. Deux projets peuvent partager le
 * même `cwd` (workspace lié, copie, projet recréé) : prendre « le premier »
 * attribuait alors silencieusement les events d'un projet à un AUTRE — le
 * même genre de repli silencieux que le « nom de dossier ». Ici :
 *  - 0 candidat  → null (inconnu) ;
 *  - 1 candidat  → cet id ;
 *  - ≥2 candidats → null + ERREUR EXPLICITE (aucun choix arbitraire).
 * PURE (aucun I/O) : c'est la règle, pas la collecte, qui est ainsi testable.
 */
export function pickUniqueProjectId(candidates: string[], cwd: string): string | null {
  const unique = [...new Set(candidates.filter((c) => typeof c === "string" && c !== ""))];
  if (unique.length === 0) return null;
  if (unique.length > 1) {
    console.error(
      `[projectId] cwd ambigu « ${cwd} » : ${unique.length} projets (${unique.join(", ")}) — ` +
        "projectId NON résolu (aucun projet choisi arbitrairement)",
    );
    return null;
  }
  return unique[0];
}

export function resolveProjectIdByCwd(cwd: string): string | null {
  if (!cwd) return null;
  let target = cwd;
  try { target = path.resolve(cwd); } catch {}
  const normalize = (p: string): string => {
    try { return path.resolve(p); } catch { return p; }
  };
  // 1. Sessions EN MÉMOIRE (source de vérité).
  const inMemory: string[] = [];
  for (const [pid, state] of sessionsByProject) {
    if (!state.cwd) continue;
    if (normalize(state.cwd) === target) inMemory.push(pid);
  }
  if (inMemory.length > 0) return pickUniqueProjectId(inMemory, target);
  // 2. Projets DÉCLARÉS dont la session n'est pas (encore) en mémoire.
  try {
    const declared = getAllProjects()
      .filter((proj) => !!proj.cwd && normalize(proj.cwd) === target)
      .map((proj) => proj.id);
    return pickUniqueProjectId(declared, target);
  } catch {
    return null;
  }
}

(globalThis as any)[RESOLVE_PROJECT_ID_KEY] = resolveProjectIdByCwd;

// ── Pont global : abort UTILISATEUR vs abort INTERNE (P2) ─────────────────
// L'extension harness-orchestrator doit étiqueter une délégation interrompue
// « abort-utilisateur » UNIQUEMENT si l'abandon provient d'une action
// utilisateur explicite (bouton ABORT → abortPi). Or session.abort() est AUSSI
// appelé en interne (timeout de session, shutdown/disposeAllSessions,
// switchMode, reloadModelRegistry) : sans cette distinction, un abort interne
// était présenté à tort comme un abandon utilisateur (faux diagnostic).
// `harnessAborted` est posé par abortPi et remis à false au début de chaque
// sendPrompt/steerPrompt : le marqueur ne vaut que pour le tour en cours —
// exactement la fenêtre où l'extension lit la cause d'une interruption.
const USER_ABORT_QUERY_KEY = "__piWebWasSessionAbortedByUser__";

export function wasSessionAbortedByUser(projectId: string): boolean {
  return sessionsByProject.get(projectId)?.harnessAborted === true;
}

(globalThis as any)[USER_ABORT_QUERY_KEY] = wasSessionAbortedByUser;

export function emitToSubscribers(event: AgentSessionEvent, projectId: string) {
  // Deltas de texte/thinking : bufferisés puis flushés toutes les 40 ms.
  if (isDeltaEvent(event)) {
    const d = (event as any).assistantMessageEvent;
    const buf = deltaBuffers.get(projectId) || { text: "", thinking: "", hasText: false, hasThinking: false };
    if (d.type === "text_delta") { buf.text += d.delta; buf.hasText = true; }
    else { buf.thinking += d.delta; buf.hasThinking = true; }
    deltaBuffers.set(projectId, buf);
    if (!deltaTimers.has(projectId)) {
      const timer = setTimeout(() => flushDeltaBuffer(projectId), DELTA_FLUSH_MS);
      timer.unref?.();
      deltaTimers.set(projectId, timer);
    }
    return;
  }
  // Event non-delta : flush immédiat du buffer AVANT le forward (ordre préservé).
  flushDeltaBuffer(projectId);
  rawEmitToSubscribers(event, projectId);
}

function emitSessionUpdate(projectId: string) {
  // (perf #4) flush du buffer avant l'event non-delta pour préserver l'ordre.
  flushDeltaBuffer(projectId);
  const info = getSessionInfo(projectId);
  for (const cb of eventCallbacks) {
    try {
      cb({ type: "session_update", session: info } as any, projectId);
    } catch (e) {
      console.error("Session update callback error:", e);
    }
  }
}

// ── Heartbeat applicatif (BUG-72) ──────────────────────────
// Pendant qu'un run est actif, le SDK peut rester silencieux longtemps
// (bash silencieux, thinking long, compaction, retry, harness).
// Sans heartbeat, le watchdog frontend détecte un faux "stalled" dès 60s
// de silence. On émet donc périodiquement un heartbeat vers les subscribers
// tant que le flag effectif de streaming (state.isStreaming) est true.
const STREAMING_HEARTBEAT_MS = 10 * 1000; // toutes les 10s (< 60s du watchdog)
const streamingHeartbeats = new Map<string, ReturnType<typeof setInterval>>();

function startStreamingHeartbeat(projectId: string): void {
  stopStreamingHeartbeat(projectId); // idempotent
  const timer = setInterval(() => {
    const state = sessionsByProject.get(projectId);
    // Arrêter dès que le flag effectif de streaming passe à false. On utilise
    // state.isStreaming (maintenu par agent_start/agent_settled et l'auto-review)
    // plutôt que session.isStreaming pour couvrir aussi le batch harness (sessions
    // de fonctions dont la session principale n'est pas en streaming).
    if (!state?.isStreaming) {
      stopStreamingHeartbeat(projectId);
      return;
    }
    emitToSubscribers({ type: "heartbeat", projectId, timestamp: Date.now() } as any, projectId);
  }, STREAMING_HEARTBEAT_MS);
  // Ne pas maintenir le process en vie à cause d'un timer orphelin.
  timer.unref?.();
  streamingHeartbeats.set(projectId, timer);
}

function stopStreamingHeartbeat(projectId: string): void {
  const timer = streamingHeartbeats.get(projectId);
  if (timer) {
    clearInterval(timer);
    streamingHeartbeats.delete(projectId);
  }
}

function stopAllStreamingHeartbeats(): void {
  for (const [pid, timer] of streamingHeartbeats) {
    clearInterval(timer);
    streamingHeartbeats.delete(pid);
  }
}

/**
 * Create or resume a Pi session for a project.
 *
 * Enveloppe sérialisée de createPiSessionInternal :
 * - si une session existe déjà en mémoire, la renvoie ;
 * - si une création est EN COURS pour ce projet, renvoie SA promesse au lieu
 *   de lancer une seconde création concurrente (course pi_start/pi_prompt).
 *
 * - If the project has a saved sessionId, resume it from disk.
 * - Otherwise, try to continue the most recent session for this cwd.
 * - If no session exists, create a new one.
 */
export function createPiSession(
  cwd: string,
  projectId: string,
  options?: { resume?: boolean; sessionId?: string; projectName?: string }
): Promise<PiSessionState> {
  // ── Reuse existing in-memory session ──
  const existing = sessionsByProject.get(projectId);
  if (existing?.session) {
    console.log(`[PiSession] Reusing existing session for project ${projectId}`);
    return Promise.resolve(existing);
  }

  // ── Une création est déjà en vol : attendre la MÊME promesse ──
  const inFlight = pendingSessionCreations.get(projectId);
  if (inFlight) {
    console.log(`[PiSession] Session creation already in progress for ${projectId}, awaiting it`);
    return inFlight;
  }

  const creation = createPiSessionInternal(cwd, projectId, options);
  pendingSessionCreations.set(projectId, creation);
  // Nettoyage idempotent : only si la map pointe encore sur CETTE promesse.
  // then(onFulfilled, onRejected) (pas finally) pour ne jamais laisser une
  // rejection non gérée sur la promesse retournée par finally().
  const clear = () => {
    if (pendingSessionCreations.get(projectId) === creation) {
      pendingSessionCreations.delete(projectId);
    }
  };
  creation.then(clear, clear);
  return creation;
}

async function createPiSessionInternal(
  cwd: string,
  projectId: string,
  options?: { resume?: boolean; sessionId?: string; projectName?: string }
): Promise<PiSessionState> {
  // ── Reuse existing in-memory session ──
  const existing = sessionsByProject.get(projectId);
  if (existing?.session) {
    console.log(`[PiSession] Reusing existing session for project ${projectId}`);
    return existing;
  }

  // ── Ensure model system is initialized ──
  await ensureModelSystem();

  // ── Determine which session to load ──
  let sessionManager: SessionManager;
  const sessionDir = getProjectSessionDir(projectId);

  if (options?.sessionId) {
    // Resume a specific session by ID, using project-specific directory
    console.log(`[PiSession] Resuming specific session: ${options.sessionId}`);
    sessionManager = SessionManager.create(cwd, sessionDir);
    // Find the session file by ID
    try {
      const sessions = await SessionManager.list(cwd, sessionDir);
      const target = sessions.find(s => s.id === options.sessionId);
      if (target) {
        sessionManager.setSessionFile(target.path);
      }
    } catch (e) {
      console.warn(`[PiSession] Could not find session ${options.sessionId}, creating new`);
    }
  } else if (options?.resume !== false) {
    // Try to continue the most recent session for this project
    console.log(`[PiSession] Attempting to resume recent session for project ${projectId}`);
    sessionManager = SessionManager.continueRecent(cwd, sessionDir);
  } else {
    // Create a brand new session for this project
    console.log(`[PiSession] Creating new session for project ${projectId}`);
    sessionManager = SessionManager.create(cwd, sessionDir);
  }

  // ── Extensions (ROLLBACK harness+cbm inline → extensions normales) ──
  // harness-orchestrator + codebase-memory sont redevenues des extensions
  // NORMALES (extensions/harness-orchestrator/, extensions/codebase-memory/),
  // chargées par le DefaultResourceLoader PAR DÉFAUT du SDK via
  // settings.extensions (chemins /app/extensions/... ajoutés par entrypoint.sh).
  // Le loader custom (inlineSettingsManager/inlineResourceLoader/extensionFactories
  // + extensionsOverride) a été retiré : plus de double chargement possible,
  // donc plus besoin du filtre extensionsOverride.
  //
  // GARDE cbmem DURABLE (étape B, entrypoint.sh) : l'ancien extensionsOverride
  // excluait aussi « extensions/cbmem » — le fichier cbmem.ts AUTO-GÉNÉRÉ par le
  // binaire CBM dans ~/.pi/agent/extensions/ (tools à nom nu, spawn d'un chemin
  // de binaire inexistant → ENOENT). Le SDK charge tout *.ts de ce dossier
  // global : entrypoint.sh neutralise donc le fichier au boot (cbmem.ts →
  // .disabled-broken-binpath) — destruction au boot = seul garde possible,
  // le binaire régénère le fichier à chaque install/update.
  // ── Contexte de prompt Pi-Web (SDK 0.87.1) ──
  // Le prompt système n'est plus mutable en place (`agent.state.systemPrompt` est
  // un getter sans setter, transcript canonique via SessionManager). Le backend,
  // qui n'est pas une extension fichier, enregistre une extension INLINE via le
  // loader : elle remplace le prompt à CHAQUE run par l'API officielle
  // `before_agent_start`. Le contexte projet + mémoire est figé à la création ;
  // le mode est relu à chaque run (l'état de session peut changer).
  const promptContext: PiWebPromptContext = {
    projectContext: "",
    memoryContext: "",
    getMode: () => sessionsByProject.get(projectId)?.activeMode || "code",
    // Barrière B (isolation disque) : périmètre des outils fichiers.
    isolationTarget: { projectId, cwd },
  };

  // Contexte projet (<!-- PI_PROJECT_CONTEXT -->)
  if (options?.projectName) {
    let projectContext = `\n\n<!-- PI_PROJECT_CONTEXT -->\nYou are working on project "${options.projectName}" (ID: ${projectId}).\nWorking directory: ${cwd}\n`;
    // Projet LIÉ : décrire la structure (chacun des sous-dossiers pointe vers
    // un projet indépendant avec son PROPRE repo git). Le LLM doit savoir que
    // `pi-web/` et `ai-helper/` ne partagent rien (ni git ni historique).
    try {
      const proj = getProject(projectId);
      if (proj?.storage === "linked" && Array.isArray(proj.linkedProjectIds)) {
        const subs = proj.linkedProjectIds
          .map((id) => getProject(id))
          .filter((p): p is NonNullable<typeof p> => !!p)
          .map((p) => `- <${proj.cwd}>/${p.name}/ : sous-projet "${p.name}" (dépôt git indépendant, commiter/pousser séparément)`);
        if (subs.length > 0) {
          projectContext += `This is a LINKED (composite) project gathering ${subs.length} independent sub-projects:
${subs.join("\n")}
When editing, respect each sub-project's folder. Each sub-project has its OWN git repository — never cross-commit between them.
`;
        }
      }
    } catch (e: any) {
      console.warn(`[PiSession] Linked context skipped (${projectId}): ${e?.message || e}`);
    }
    projectContext += `<!-- /PI_PROJECT_CONTEXT -->`;
    promptContext.projectContext = projectContext;
  }

  // ── Injection mémoire (après PI_PROJECT_CONTEXT) ──
  // Bloc reconstruit depuis le store disque à chaque création de session.
  try {
    const memoryContext = await buildMemoryContext(cwd);
    if (memoryContext) {
      promptContext.memoryContext = memoryContext;
      console.log(`[PiSession] Memory context injected for project ${projectId}`);
    }
  } catch (e: any) {
    // L'échec du store mémoire ne doit jamais empêcher la création de session.
    console.warn(`[PiSession] Memory context injection skipped (${projectId}) : ${e?.message || e}`);
  }

  try {
    // Loader explicite : reproduit exactement le loader par défaut du SDK et y
    // ajoute l'extension inline qui pilote le prompt système (contexte projet +
    // mémoire + bannière/instructions de mode).
    const agentDir = getAgentDir();
    const settingsManager = SettingsManager.create(cwd, agentDir);
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      // [prompt Pi-Web, MCP du SDK] — l'extension MCP connecte ses serveurs au
      // `session_start`, émis par `bindPiWebExtensions` juste après la création.
      extensionFactories: createPiWebExtensionFactories(promptContext),
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd,
      sessionManager,
      settingsManager,
      resourceLoader,
      modelRuntime: sharedModelRuntime!,
      customTools: [
        ...createDesignTools(projectId),
        ...librarianTools,
        ...memoryTools,
        createCommitDraftTool(projectId),
        ...previewTools,
        // BUILDFARM : l'orchestrateur lance/arrête l'autotest à la demande
        // (aucun bouton dans l'UI — décision utilisateur).
        ...createBuildfarmTools(projectId),
        // Barrière A : `bash` confiné (bwrap) — même nom que l'outil intégré.
        createIsolationBashTool(cwd, projectId),
      ],
    });

    // ── Bind des extensions (émet `session_start`) ──
    // Le SDK n'émet `session_start` QUE depuis `bindExtensions()` : sans cet
    // appel, AUCUN handler `session_start` ne tourne et l'extension MCP du SDK
    // ne connecte jamais les serveurs de `mcp.json`. Ne lève jamais (un handler
    // d'extension qui lève est intercepté par le SDK et journalisé via onError).
    await bindPiWebExtensions(session, projectId);

    // ── Budget images (règle anti-erreur provider 400) ──
    // Le SDK convertit l'historique AgentMessage[] → Message[] via
    // agent.convertToLlm() à CHAQUE tour, juste avant l'envoi au provider.
    // On l'enveloppe pour filtrer les images : les images générées par l'agent
    // (toolResult/assistant, ex. web_screenshot) ne repartent jamais au modèle,
    // et seules les images du DERNIER message user sont conservées. Rien n'est
    // supprimé de l'UI / de la session (cf. pi/image-budget.ts).
    // LOT 2a (refonte chat) : on en profite pour retirer du contexte LLM TOUS
    // les messages injectés « non conversationnels » (résumés d'activité des
    // sous-agents, captures, notifications git…) — persistés pour l'UI mais
    // AFFICHAGE SEUL : le modèle ne doit JAMAIS les prendre pour une saisie
    // utilisateur. Source de vérité : NON_CONVERSATIONAL_CUSTOM_TYPES
    // (harness-stream.ts). Défense aussi le cas du flush en fin de tour du SDK. 
    try {
      const agent = (session as any).agent;
      if (agent && typeof agent.convertToLlm === "function") {
        const origConvertToLlm = agent.convertToLlm.bind(agent);
        // Le wrapper réécrit le contexte AVANT conversion provider :
        //  1. retire les messages injectés NON conversationnels (affichage seul) ;
        //  2. normalise les appels HISTORIQUES `delegate_to_expert` → `delegate` ;
        //  3. neutralise les erreurs « Tool X not found » des outils INDISPONIBLES
        //     (bash/edit/read… en harness ; delegate en code) en message actionnable.
        // Pourquoi convertToLlm : dans pi-agent-core le contrôle « not found »
        // court-circuite AVANT beforeToolCall/afterToolCall — aucun hook d'exécution
        // ne voit ces erreurs ; convertToLlm tourne avant CHAQUE requête provider et
        // couvre donc l'erreur LIVE du tour courant comme les erreurs d'une session reprise.
        agent.convertToLlm = async (messages: unknown[]) => {
          // Outils RÉELLEMENT actifs au moment de l'envoi (source de vérité : SDK).
          const activeTools: string[] = (session as any).getActiveToolNames?.() ?? [];
          const contextualized = neutralizeUnavailableToolErrors(
            normalizeLegacyDelegateToolNames(filterNonConversationalFromContext(messages)),
            activeTools,
          );
          // Budget de SORTIE recalculé pour CETTE requête (le « reste » de la
          // fenêtre change à chaque tour) — voir output-cap.ts.
          const liveSession = session as any;
          applyOutputCap(liveSession.model ?? liveSession.agent?.model, liveSession, projectId);
          return filterImagesForModel(await origConvertToLlm(contextualized));
        };
        console.log(`[PiSession] Image budget filter installed for project ${projectId}`);
      }
    } catch (e: any) {
      // Le filtre ne doit jamais empêcher la création de session.
      console.warn(`[PiSession] Image budget filter install failed (${projectId}): ${e?.message || e}`);
    }

    const unsubscribe = session.subscribe((event) => {
      // Track tool executions
      if (event.type === "tool_execution_start") {
        activeToolCalls.set(event.toolCallId, {
          toolName: event.toolName,
          args: event.args,
          output: "",
          startTime: Date.now(),
          projectId,
        });
      } else if (event.type === "tool_execution_update") {
        const existing = activeToolCalls.get(event.toolCallId);
        if (existing && event.partialResult?.content) {
          existing.output = event.partialResult.content
            .map((c: any) => c.text || "")
            .join("");
        }
      } else if (event.type === "tool_execution_end") {
        const existing = activeToolCalls.get(event.toolCallId);
        if (existing) {
          if (event.result?.content) {
            existing.output = event.result.content
              .map((c: any) => c.text || "")
              .join("");
          }
          existing.isStreaming = false;
          existing.isError = event.isError;
        }
        // NOTE: ne PAS mettre isStreaming = true ici (BUG-08).
        // Le streaming global est géré uniquement par agent_start/agent_end.
        // tool_execution_end marque la fin d'un outil, pas du stream global.

        // ── Commit draft incrémental : capture auto des fichiers modifiés ──
        // Après chaque édition/écriture, on accumule le fichier dans le draft
        // pour construire le message de commit (source : les outils du LLM).
        // bash est ignoré pour l'instant : les fichiers touchés via bash ne sont
        // pas déductibles de façon fiable ici (ils le seront via le diff git).
        // NB : l'événement tool_execution_end n'expose pas les args — on les lit
        // depuis l'entrée activeToolCalls enregistrée au tool_execution_start.
        if (event.toolName === "edit" || event.toolName === "write") {
          const file =
            typeof existing?.args?.file === "string"
              ? existing.args.file
              : typeof existing?.args?.path === "string"
                ? existing.args.path
                : null;
          if (file) {
            appendDraft(projectId, `[auto] ${event.toolName}: ${file}`);
          }
        }

        emitSessionUpdate(projectId);
      } else if (event.type === "turn_end") {
        // Record usage for statistics
        const usage = (event as any).message?.usage;
        // P3 (prompt caching) : un tour peut être majoritairement servi par le
        // cache (input "frais" faible) — on déclenche aussi sur cacheRead/Write
        // pour ne pas perdre ces tours dans les statistiques.
        if (usage?.input || usage?.output || usage?.cacheRead || usage?.cacheWrite) {
          const state = sessionsByProject.get(projectId);
          const model = (state?.session as any)?.model || {};
          try {
            recordUsage({
              timestamp: new Date().toISOString(),
              modelId: (model as any).modelId || (model as any).id || "unknown",
              providerId: (model as any).provider || "unknown",
              modelName: (model as any).name || "unknown",
              mode: state?.activeMode || "code",
              inputTokens: usage.input || 0,
              outputTokens: usage.output || 0,
              // Fournis par le SDK (pi-ai Usage) : cacheRead = préfixe servi par
              // le cache (discount ~0,1×), cacheWrite = mise en cache (surcoût).
              cacheReadTokens: usage.cacheRead || 0,
              cacheWriteTokens: usage.cacheWrite || 0,
              projectId,
            });
          } catch (e: any) {
            // (debug) une erreur de stats ne doit jamais casser le run, mais
            // elle ne doit pas non plus passer totalement sous silence.
            console.warn(`[PiSession] recordUsage failed for ${projectId}:`, e?.message || e);
          }
        }
      } else if (event.type === "message_start") {
        // (C3) Début d'une tentative assistant (essai initial ou reprise) :
        // on horodate pour pouvoir logger la durée d'un échec provider.
        if ((event as any).message?.role === "assistant") {
          assistantAttemptStartedAt.set(projectId, Date.now());
        }
      } else if (event.type === "message_end") {
        // LOT 2 : le message `user` vient d'être PERSISTÉ par le SDK
        // (sessionManager.appendMessage dans son handler message_end) — on
        // associe l'id de cette entrée au `clientMsgId` armé par
        // pi_prompt/pi_steer. Sans armement (client ancien, message injecté),
        // aucun effet : comportement d'avant le lot 2.
        if ((event as any).message?.role === "user") {
          consumePendingClientMsg(projectId, session, (event as any).message);
        }
        // (C3) Échec provider sur un tour assistant (BUG-68 rend le
        // stopReason/errorMessage visible côté UI) : on trace désormais
        // provider, modèle, statut HTTP, ref, type et durée dans le log fichier.
        if ((event as any).message?.role === "assistant") {
          const startedAt = assistantAttemptStartedAt.get(projectId);
          assistantAttemptStartedAt.delete(projectId);
          logLlmEntry(buildProviderFailureLog(
            event,
            projectId,
            startedAt ? Date.now() - startedAt : undefined,
          ));
          // (C5) Nom LISIBLE du fournisseur sur l'événement transmis à l'UI :
          // l'id interne (`provider_<horodatage>_<suffixe>`) ne doit JAMAIS
          // apparaître dans la carte d'erreur. Résolu depuis la config des
          // providers, uniquement pour un tour en échec (aucun coût sur les
          // tours réussis) ; absent = repli sans nom côté frontend.
          const msg = (event as any).message;
          if ((msg.stopReason === "error" || msg.errorMessage) && typeof msg.provider === "string") {
            const providerName = getProviderDisplayName(msg.provider);
            if (providerName) msg.providerName = providerName;
          }
          // Mémorisé pour le réessai « sans le champ » (voir planOutputCapRetry) :
          // un tour en échec n'est pas la fin du run (le SDK poursuit : reprise,
          // compaction), on tranche donc à agent_settled.
          if (msg.stopReason === "error" && msg.errorMessage) {
            lastAssistantErrorByProject.set(projectId, {
              errorMessage: String(msg.errorMessage),
              api: typeof msg.api === "string" ? msg.api : undefined,
            });
          } else if (msg.stopReason && msg.stopReason !== "error") {
            // Tour réussi : plus rien à rattraper.
            lastAssistantErrorByProject.delete(projectId);
          }
        }
      } else if (event.type === "auto_retry_start" || event.type === "auto_retry_end") {
        // (C3) Reprises automatiques du SDK : planification (délai, cause) et
        // fin (réussie / épuisée / annulée) sont tracées pour rendre une panne
        // provider transitoire diagnostiquable a posteriori.
        logLlmEntry(buildRetryLog(event, projectId));
      } else if (event.type === "agent_start") {
        // BUG-72 : branche manquante — le flag backend n'était JAMAIS mis à true
        // en mode normal. Le guard `if (state.isStreaming)` de sendPrompt était
        // donc du code mort → session.prompt() direct → erreur SDK "Agent is
        // already processing..." quand le SDK était occupé.
        const state = sessionsByProject.get(projectId);
        if (state) state.isStreaming = true;
        startStreamingHeartbeat(projectId);
        emitSessionUpdate(projectId);
      } else if (event.type === "agent_settled") {
        // BUG-72 : agent_settled est la VRAIE fin du run (retry/compaction/drain
        // terminés). agent_end n'est pas la fin réelle — le SDK poursuit après.
        const state = sessionsByProject.get(projectId);
        if (state) state.isStreaming = false;
        stopStreamingHeartbeat(projectId);
        // Clean up tool calls for this project
        for (const [id, tc] of activeToolCalls) {
          if (tc.projectId === projectId) activeToolCalls.delete(id);
        }
        // Réessai UNE fois sans le champ de sortie si le fournisseur a refusé le
        // budget (« max_tokens > fenêtre − entrée »). Le run est terminé : on
        // relance la boucle du SDK (agent.continue) — la prochaine requête part
        // avec le champ OMIS (outputCapRetryPending, consommé par applyOutputCap).
        const retryState = state?.session as any;
        if (retryState && planOutputCapRetry(projectId, retryState)) {
          Promise.resolve()
            .then(async () => {
              // ⚠️ `agent.continue()` REFUSE de repartir quand le dernier message
              // est un message ASSISTANT (« Cannot continue from message role:
              // assistant ») — et un tour en échec laisse précisément un message
              // assistant (stopReason « error ») en fin de transcript. On le
              // retire donc de la projection EN MÉMOIRE (il reste persisté et
              // affiché à l'écran), comme le fait le SDK pour ses propres
              // reprises (`_omitRecoveryAttempt`). Si la forme interne changeait,
              // le `throw` est rattrapé plus bas : aucun réessai forcé.
              const messages = retryState?.agent?.state?.messages;
              if (Array.isArray(messages)) {
                const last = messages[messages.length - 1];
                if (last && last.role === "assistant" && last.stopReason === "error") messages.pop();
              }
              await retryState.agent.continue();
            })
            .catch((e: any) => {
              outputCapRetryPendingByProject.delete(projectId);
              console.warn(`[output-cap] réessai sans budget de sortie impossible (${projectId}): ${e?.message || e}`);
            });
        } else {
          outputCapRetryPendingByProject.delete(projectId);
        }
        emitSessionUpdate(projectId);
      } else if (event.type === "agent_end") {
        // BUG-72 : NE PAS mettre isStreaming=false ici — le SDK poursuit avec
        // retry/compaction/drain après agent_end (la vraie fin est agent_settled).
        // On nettoie seulement les tool calls pour que l'UI ne garde pas de tool
        // "en cours" pendant la phase post-run.
        for (const [id, tc] of activeToolCalls) {
          if (tc.projectId === projectId) activeToolCalls.delete(id);
        }
        emitSessionUpdate(projectId);
      }

      // Forward to WebSocket subscribers (with projectId for routing)
      emitToSubscribers(event, projectId);
      
    });

    const newSession: PiSessionState = {
      session,
      isStreaming: false,
      cwd,
      unsubscribe,
      projectId,
      activeMode: "code",
      harnessAborted: false,
      harnessSteerMessages: [],
      allowWebSearch: false,
    };

    sessionsByProject.set(projectId, newSession);

    // Apply pending model/thinking if queued before session existed
    const pendingModel = pendingModelByProject.get(projectId);
    if (pendingModel) {
      try {
        const model = sharedModelRegistry!.find(pendingModel.provider, pendingModel.modelId);
        if (model) {
          await session.setModel(model);
          console.log(`Applied pending model for ${projectId}: ${pendingModel.provider}/${pendingModel.modelId}`);
        }
      } catch (e) {
        console.error("Failed to apply pending model:", e);
      }
      pendingModelByProject.delete(projectId);
    }
    const pendingThinking = pendingThinkingByProject.get(projectId);
    if (pendingThinking) {
      try {
        session.setThinkingLevel(pendingThinking as any);
        console.log(`Applied pending thinking level for ${projectId}: ${pendingThinking}`);
      } catch (e) {
        console.error("Failed to apply pending thinking level:", e);
      }
      pendingThinkingByProject.delete(projectId);
    }

    // Applique le mode actif persisté sur disque (survit au redémarrage / upgrade
    // du conteneur). La session doit déjà exister dans sessionsByProject pour que
    // applyModeToSession puisse la retrouver.
    //
    // BUG mode-sync : on applique TOUJOURS le mode persisté — y compris "code".
    // Avant ce fix, quand pm.activeMode === "code" on ne faisait RIEN : la session
    // SDK fraîche gardait alors ses outils par défaut, qui incluent TOUS les tools
    // d'extension (dont `delegate` de harness-orchestrator). Le backend tournait
    // donc « en réalité » en ROUTING (delegate actif) alors que state.activeMode
    // restait "code" → l'UI affichait CODE. En appliquant le mode persisté (code OU
    // harness), les outils, le state et la bannière de prompt sont toujours alignés.
    try {
      const library = loadModelLibrary();
      const pm = getProjectModeConfig(library, projectId);
      const persistedMode: AgentMode = pm.activeMode === "harness" ? "harness" : "code";
      await applyModeToSession(persistedMode, projectId);
    } catch (e: any) {
      console.error(`[PiSession] Failed to apply persisted activeMode for ${projectId}:`, e?.message || e);
    }

    console.log(`[PiSession] Session ready for project ${projectId}: ${session.sessionId}`);
    emitSessionUpdate(projectId);
    return newSession;
  } catch (error) {
    console.error("Failed to create/resume Pi session:", error);
    throw error;
  }
}

/**
 * Get the session state for a project (or null if no session).
 */
export function getSession(projectId: string): PiSessionState | undefined {
  return sessionsByProject.get(projectId);
}

/**
 * Get the session state for a project (or null if no session).
 * Alias of getSession, used by design-bridge.ts.
 */
export function getProjectSession(projectId: string): PiSessionState | undefined {
  return sessionsByProject.get(projectId);
}

/**
 * RÉSERVÉ AUX TESTS : enregistre (ou retire avec `null`) une session factice
 * dans `sessionsByProject`. La map est privée et `createPiSession` exige le SDK
 * complet : sans ce seam, `getSessionInfo`/`sendPrompt` (état de résolution du
 * modèle) ne seraient pas testables. Aucun autre usage.
 */
export function __setSessionStateForTests(projectId: string, state: PiSessionState | null): void {
  if (state === null) sessionsByProject.delete(projectId);
  else sessionsByProject.set(projectId, state);
}

/**
 * Renvoie l'état de session prêt à l'emploi pour un projet, en attendant une
 * éventuelle création déjà en vol (course pi_start/pi_prompt après reconnexion
 * WS). Sans ça, sendPrompt/steerPrompt voyaient la map encore vide et jetaient
 * « No active Pi session for this project » alors que la session arrivait.
 * Ne crée JAMAIS de session (un getter ne doit pas avoir d'effet de bord).
 */
async function getReadySession(projectId: string): Promise<PiSessionState | undefined> {
  const direct = sessionsByProject.get(projectId);
  if (direct?.session) return direct;
  const pending = pendingSessionCreations.get(projectId);
  if (pending) {
    try {
      await pending;
    } catch {
      // L'échec de création est signalé à l'appelant via l'état final (absent).
    }
  }
  return sessionsByProject.get(projectId);
}

/**
 * État de streaming RÉEL d'un projet : la source de vérité est le SDK
 * (session.isStreaming reflète run + retry + compaction + drain, jusqu'à
 * agent_settled). Le flag backend state.isStreaming n'est qu'un fallback
 * (sessions sans SDK ou desync après reload).
 *
 * Optional chaining sur state.session pour ne JAMAIS créer de session
 * en lisant l'état (un getter ne doit pas avoir d'effet de bord).
 */
export function isSessionStreaming(projectId: string): boolean {
  const state = sessionsByProject.get(projectId);
  if (!state) return false;
  return state.session?.isStreaming ?? state.isStreaming;
}


/**
 * Assemble les signaux de routage disponibles côté backend au moment d'un
 * message (contexte consommé, taux d'erreur des outils actifs). Best-effort :
 * toute lecture qui échoue est ignorée (les champs absents sont normalisés par
 * extractSignals).
 */
/**
 * GARDE DE MODE du routage au niveau MESSAGE.
 *
 * Le routage message est une fonction du mode ROUTING (`harness`) : sa config
 * est rangée sous `harness.routing` (`getProjectRoutingConfig`) et son exécution
 * suppose `delegate` actif. Hors de ce mode, il ne doit JAMAIS s'appliquer — même
 * quand `harness.routing.enabled` est resté vrai (config laissée par un passage
 * en harness) : sinon le modèle routé écrase la sélection de l'utilisateur et le
 * bloc « modèle du mode » est sauté, donc choisir un modèle ne change rien.
 *
 * Les slash-commands ne sont pas routées (ce ne sont pas des messages de tâche ;
 * on évite en plus un appel classifieur LLM inutile).
 */
export function shouldApplyMessageRouting(message: string, mode: AgentMode): boolean {
  if (message.trim().startsWith("/")) return false;
  return mode === "harness";
}

/**
 * Point d'entrée UNIQUE du routage message depuis `sendPrompt`, gardé par le mode.
 * Exporté pour que les tests prouvent que la garde court-circuite réellement le
 * routage (aucune décision, aucun classifieur) hors mode harness.
 *
 * @returns true si un modèle routé a été posé sur la session.
 */
export async function routeMessageForMode(
  message: string,
  projectId: string,
  state: PiSessionState,
  mode: AgentMode,
): Promise<boolean> {
  if (!shouldApplyMessageRouting(message, mode)) return false;
  return applyMessageRouting(message, projectId, state);
}

/**
 * Faut-il (ré)appliquer le modèle du mode à la session ?
 * Décision PURE (aucune I/O) : vrai quand un modèle de mode est configuré et que
 * la session en porte un autre (ou aucun). `false` si aucun modèle de mode
 * n'existe (repli historique : on ne touche pas à la session).
 */
export function needsModeModelApplied(
  desired: { providerId: string; modelId: string } | null | undefined,
  current: { provider?: string; id?: string } | null | undefined,
): boolean {
  if (!desired) return false;
  if (!current) return true;
  return current.id !== desired.modelId || current.provider !== desired.providerId;
}

function buildRoutingSignals(state: PiSessionState): SignalsInput {
  const input: SignalsInput = {};
  try {
    const session = state.session as any;
    const used = session?.getContextUsage?.()?.tokens;
    const window = session?.model?.contextWindow;
    if (typeof used === "number" && typeof window === "number" && window > 0) {
      input.contextUsage = used / window;
    }
  } catch { /* signaux optionnels : on continue sans */ }

  try {
    let total = 0;
    let errors = 0;
    for (const [, tc] of activeToolCalls) {
      if (tc.projectId !== state.projectId) continue;
      total++;
      if (tc.isError) errors++;
    }
    if (total > 0) input.toolErrorRate = errors / total;
  } catch { /* idem */ }

  return input;
}

/**
 * Routage du MESSAGE utilisateur (niveau a).
 *
 * Résout la route via la couche EXISTANTE de routing.ts (heuristique +
 * classifieur LLM optionnel), puis applique le modèle de la catégorie sur la
 * session via le helper factorisé applyModelAndThinking (sans toucher aux
 * outils/prompt du mode) et renseigne `lastRoute` (traçabilité).
 *
 * Précédence : `isRoutingEnabled()` (kill switch global) ET `routing.enabled`
 * (config projet/mode) doivent être vrais. Sinon → comportement actuel (modèle
 * du mode).
 *
 * FAIL-SAFE : retourne `false` (repli sur le modèle du mode, aucun blocage ni
 * échec d'envoi) pour tout cas non conclusif : routage désactivé, config
 * incomplète (catégorie sans modèle), modèle introuvable, classifieur en panne
 * ou exception. Ne lève JAMAIS.
 *
 * @returns true si un modèle routé a été appliqué à la session.
 */
async function applyMessageRouting(
  message: string,
  projectId: string,
  state: PiSessionState,
): Promise<boolean> {
  try {
    const library = loadModelLibrary();
    const config = getProjectRoutingConfig(library, projectId);

    // ── Kill switch : global ET config projet/mode (précédence centralisée) ──
    if (!isRoutingActive(config)) {
      logger.info("routing", "routage désactivé — modèle du mode conservé", {
        projectId,
        globalEnabled: isRoutingEnabled(),
        configEnabled: config.enabled,
      });
      return false;
    }

    const signals = extractSignals(buildRoutingSignals(state));

    // Classifieur optionnel (uniquement si un modèle est configuré).
    // Deux TYPES, jamais mélangés : `system-one` (API de décision native) ou
    // `chat` (historique). Aucun des deux ne lève : échec → null → repli
    // heuristique — mais l'échec du classifieur System One est JOURNALISÉ pour
    // qu'un triage heuristique ne passe jamais pour un triage LLM réussi.
    let llmRoute: Route | null = null;
    let classifierError: string | null = null;
    if (config.classifierType === "system-one" && config.systemOneModelId) {
      const classified = await systemOneClassifier(message, library, config.systemOneModelId);
      llmRoute = classified.route;
      classifierError = classified.error;
    } else if (config.classifierModelId) {
      llmRoute = await llmClassifier(message, getModelRuntime(), config.classifierModelId);
    }
    if (classifierError) {
      logger.warn("routing", "classifieur System One en échec — triage heuristique appliqué", {
        projectId,
        modelId: config.systemOneModelId ?? null,
        error: classifierError,
      });
    }

    const route = resolveRoute(message, config, signals, llmRoute);
    const model = pickRoutedModel(route, config, library);
    // Niveau de réflexion de la catégorie EFFECTIVE (la même que le modèle :
    // gate review + biais conservateur inclus). `undefined` → thinking du mode.
    const routedThinking = pickRoutedThinkingLevel(route, config);

    // Seuil RÉELLEMENT appliqué (dépend du type de classifieur).
    const appliedConfidenceThreshold = confidenceThresholdFor(config);

    // Traçabilité : une décision de classifieur ÉCARTÉE faute de confiance est
    // journalisée pour être exploitable (réglage du seuil sur de vrais messages).
    // ⚠️ Aucun contenu du message utilisateur ici : scores + catégorie seulement.
    const rejection = describeClassifierRejection(config, llmRoute);
    if (rejection) {
      logger.warn(
        "routing",
        `décision ${rejection.classifierType} écartée (confiance insuffisante) — triage heuristique appliqué`,
        {
          projectId,
          classifierType: rejection.classifierType,
          confidence: rejection.confidence,
          threshold: rejection.threshold,
          category: rejection.category,
          riskScore: rejection.riskScore,
          heuristicFallback: true,
        },
      );
    }

    // Trace de la décision (audit) — y compris catégorie/risque/confiance/modèle/thinking.
    logger.info("routing", `route message → ${route.category}`, {
      projectId,
      category: route.category,
      function: route.function,
      riskScore: route.riskScore,
      confidence: route.confidence,
      reviewRiskThreshold: config.reviewRiskThreshold,
      // Seuil APPLIQUÉ au type de classifieur courant (chat ou System One).
      confidenceThreshold: appliedConfidenceThreshold,
      confidenceThresholdChat: config.confidenceThreshold,
      systemOneConfidenceThreshold:
        config.systemOneConfidenceThreshold ?? DEFAULT_SYSTEM_ONE_CONFIDENCE_THRESHOLD,
      modelId: model?.id ?? null,
      model: model ? `${model.providerId}/${model.modelId}` : null,
      // Thinking appliqué (catégorie) ; null = niveau du mode conservé.
      thinkingLevel: routedThinking ?? null,
      classifierType: classifierTypeOf(config),
      llmClassifierUsed: llmRoute !== null,
      llmClassifierConfidence: llmRoute?.confidence ?? null,
      llmClassifierError: classifierError,
      reason: route.reason,
    });

    // Config incomplète (aucun modèle pour la catégorie effective) → repli
    // EXPLICITE sur le MODÈLE PAR DÉFAUT du projet (`projectModes[id].code.modelId`,
    // à défaut le défaut de la bibliothèque) : c'est le modèle que le sélecteur
    // de la barre du haut désigne. Le routage reste ACTIF (`return true`) : la
    // catégorie s'applique, seul le modèle est celui par défaut. Avant, on
    // renvoyait `false` → la session gardait le modèle du mode `harness`
    // (orchestrateur), donc un modèle que l'utilisateur n'avait pas choisi.
    let routedModel: RegisteredModel | null = model;
    let usedDefaultFallback = false;
    if (!routedModel) {
      routedModel = pickRoutingDefaultModel(library, projectId);
      usedDefaultFallback = routedModel !== null;
      logger.warn(
        "routing",
        routedModel
          ? "aucun modèle configuré pour la catégorie — repli sur le modèle par défaut du projet"
          : "aucun modèle configuré pour la catégorie ni modèle par défaut — repli sur le modèle du mode",
        {
          projectId,
          category: route.category,
          fallbackModelId: routedModel?.id ?? null,
        },
      );
      // Aucun modèle par défaut non plus : fail-safe historique (modèle du mode).
      if (!routedModel) return false;
    }

    // Évite un setModel (et un refresh du registre) inutile à chaque message
    // quand le modèle routé est déjà celui de la session. IMPORTANT : même si
    // le modèle NE change PAS, on doit pouvoir poser un niveau de réflexion
    // DIFFÉRENT d'un message à l'autre (cas d'usage : même modèle sur plusieurs
    // catégories, seul le thinking varie) — d'où l'application explicite du
    // thinking ci-dessous, à CHAQUE envoi routé.
    const current = (state.session as any)?.model;
    if (current && current.provider === routedModel.providerId && current.id === routedModel.modelId) {
      state.lastRoute = route;
      if (routedThinking && (state.session as any)?.thinkingLevel !== routedThinking) {
        await setThinkingLevel(routedThinking, projectId);
      }
      return true;
    }

    state.lastRoute = route;
    await applyModelAndThinking(
      routedModel,
      projectId,
      DEFAULT_THINKING[state.activeMode || "code"] || "medium",
      routedThinking,
    );
    if (usedDefaultFallback) {
      logger.info("routing", "modèle par défaut du projet appliqué (catégorie sans modèle)", {
        projectId,
        category: route.category,
        modelId: routedModel.id,
      });
    }
    return true;
  } catch (e: any) {
    // Toute erreur (registre indisponible, config corrompue, …) → repli silencieux.
    logger.warn("routing", "échec du routage message — repli sur le modèle du mode", {
      projectId,
      error: e?.message || String(e),
    });
    return false;
  }
}

/**
 * Injecte un repère temporel (date + heure LOCALES DE L'UTILISATEUR, format
 * compact) dans le contexte de session, JUSTE AVANT le message utilisateur : le
 * LLM peut ainsi situer chaque échange dans le temps et détecter un changement
 * de jour.
 *
 * `timeZone` = zone IANA du NAVIGATEUR de l'utilisateur, transmise par le client
 * avec le message (voir `pi_prompt`/`pi_steer`). C'est la seule source de vérité
 * d'affichage : le contexte injecté doit montrer la même heure que le fil de
 * discussion. Le process backend tourne en UTC : s'en servir comme « heure
 * locale » décalait le repère (bug historique). Absent/invalide → repli sur le
 * fuseau du process, jamais d'exception.
 *
 * Mécanisme : `sendCustomMessage` (CustomMessageEntry persistée → le repère
 * survit au rechargement, l'agent garde donc la chronologie des messages déjà
 * en historique) avec `display:false`. Les trois points de rendu UI (ChatView
 * live, relecture d'historique `useChatHistory`, conversations passées
 * `PastConversationViewer`) n'affichent JAMAIS un custom `display:false` : le
 * marqueur est strictement réservé au modèle.
 *
 * Le choix de livraison s'appuie sur l'état RÉEL de la session (streaming →
 * file de steer ; idle → ajout avant le prompt qui suit).
 *
 * Ne jette jamais : un repère temporel manquant ne doit pas casser un tour.
 */
async function injectDateContext(session: any, timeZone?: string | null): Promise<void> {
  try {
    const streaming = !!session?.isStreaming;
    await session.sendCustomMessage(
      buildDateContextMessage(new Date(), timeZone),
      dateContextDeliveryOptions(streaming),
    );
  } catch (e: any) {
    console.warn(`[date-context] injection failed: ${e?.message || e}`);
  }
}

/**
 * LOT 2 : arme la correspondance `clientMsgId → entrée de session` pour un
 * `steer()` — le SDK MET LE MESSAGE EN FILE et ne le persiste qu'après la fin
 * du tour en cours (délégation harness : plusieurs minutes). On ne désarme donc
 * PAS après l'appel : l'armement expire seul (TTL steer) ou est consommé à
 * `message_end`. Un échec d'appel libère immédiatement l'armement.
 */
function armSteerClientMsgId(projectId: string, clientMsgId?: string | null): void {
  armClientMsgId(projectId, clientMsgId, { ttlMs: PENDING_CLIENT_MSG_STEER_TTL_MS });
}

export async function sendPrompt(
  message: string,
  projectId: string,
  images?: { data: string; mimeType: string }[],
  /** Zone IANA du navigateur de l'utilisateur (repère temporel injecté). */
  timeZone?: string | null,
  /** LOT 2 : identifiant client du message (UUID) — associé à l'entrée créée. */
  clientMsgId?: string | null,
): Promise<{ command?: string; result?: string } | void> {
  // ── Attente d'une création de session en vol (anti-course pi_start/pi_prompt) ──
  const state = await getReadySession(projectId);

  // ── Harness mode ──
  // Le mode HARNESS est géré par l'extension harness-orchestrator.
  // L'orchestrator reçoit les messages normalement via session.prompt() et
  // délègue l'exécution aux fonctions de routage via le tool delegate.

  if (!state?.session) {
    throw new Error("No active Pi session for this project");
  }

  // Nouveau tour utilisateur : le marqueur d'abandon utilisateur ne vaut que
  // pour ce tour (cf. pont __piWebWasSessionAbortedByUser__). Sans ce reset,
  // un ancien abort utilisateur étiquetterait à tort une interruption interne
  // ultérieure.
  state.harnessAborted = false;

  // Nouveau tour utilisateur : le réessai « sans budget de sortie » est de
  // nouveau disponible (UN seul par tour) et aucun n'est en attente.
  outputCapRetryUsedByProject.delete(projectId);
  outputCapRetryPendingByProject.delete(projectId);
  lastAssistantErrorByProject.delete(projectId);

  // ── Routage au niveau MESSAGE (niveau a) ──
  // Précédence : le routage n'agit QUE si le kill switch global ET la config
  // projet/mode sont actifs ; dans ce cas la CATÉGORIE décide du modèle de
  // l'orchestrateur. Sinon, comportement historique inchangé (modèle du mode).
  // Le mode conserve la main sur les outils et le prompt système.
  // Les slash-commands ne sont PAS routées (ce ne sont pas des messages de
  // tâche ; on évite en plus un appel classifieur LLM inutile).
  // Renvoie true si un modèle routé a été posé sur la session.
  //
  // ⚠️ GARDE DE MODE : le routage message est une fonction du mode ROUTING.
  // Hors de ce mode il ne doit JAMAIS s'appliquer (cf. routeMessageForMode) :
  // sinon un `harness.routing.enabled` resté vrai écrase la sélection de
  // l'utilisateur et le bloc « modèle du mode » ci-dessous est sauté.
  const routedModelApplied = await routeMessageForMode(
    message,
    projectId,
    state,
    getEffectiveActiveMode(projectId),
  );

  // ── Ensure model matches current mode config ──
  // Ignoré si le routage vient de poser un modèle : sinon on l'écraserait
  // immédiatement par le modèle du mode (et la décision serait sans effet).
  if (!routedModelApplied) {
    try {
      const library = loadModelLibrary();
      // Mode de la session réconcilié avec les outils réellement actifs :
      // `state.activeMode` seul peut être désynchronisé (session legacy).
      const currentMode = getEffectiveActiveMode(projectId);
      const desiredModel = getModeModel(library, projectId, currentMode);
      const currentModel = state.session.model;
      console.log(`[prompt] Session model: ${currentModel?.provider || "none"}/${currentModel?.id || "none"}, desired: ${desiredModel?.providerId || "none"}/${desiredModel?.modelId || "none"}`);
      if (needsModeModelApplied(desiredModel, currentModel)) {
        console.log(`[prompt] Model mismatch! Applying ${desiredModel!.providerId}/${desiredModel!.modelId}...`);
        await applyModeToSession(currentMode, projectId);
        console.log("[prompt] Model applied, continuing to send...");
      }
    } catch (e: any) {
      // ② NE PLUS AVALER : un modèle non applicable laisse la session sur un
      // modèle fantôme — le SDK répondait alors « No API key found for the
      // selected model ». On remonte une erreur exploitable (le handler WS la
      // relaie à l'UI via `{ type: "error", projectId, error }`).
      const detail = sanitizeErrorText(e?.message || String(e));
      console.error(`[prompt] Failed to sync model:`, detail);
      throw new Error(`Modèle du projet indisponible : ${detail}`);
    }
  }

  // ── Handle slash commands ──
  const trimmed = message.trim();
  if (trimmed.startsWith("/")) {
    const session = state.session!;  // Guaranteed by the check above
    const spaceIndex = trimmed.indexOf(" ");
    const cmd = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
    const args = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1).trim();

    switch (cmd) {
      case "/new": {
        // Destroy the existing session before creating a new one
        const oldState = sessionsByProject.get(projectId);
        if (oldState?.session) {
          // La session est jetée juste après : plus besoin de vider ses messages.
          // Remove from map so createPiSession won't reuse it
          stopStreamingHeartbeat(projectId);
          // Session jetée : plus aucun run à signaler comme actif (canal statut).
          clearProjectActivity(projectId);
          sessionsByProject.delete(projectId);
          activeToolCalls.forEach((_, key) => {
            if (key.endsWith(`:${projectId}`)) activeToolCalls.delete(key);
          });
        }
        await createPiSession(state.cwd, projectId, { resume: false, projectName: getProject(projectId)?.name });
        // Re-apply current mode to the new session
        const newMode = oldState?.activeMode || "code";
        try { await applyModeToSession(newMode, projectId); } catch {}
        return { command: "new", result: "✓ New session started" };
      }
      case "/compact": {
        // Check if there are enough messages
        const sessionManager = session.sessionManager;
        const entries = sessionManager.getEntries();
        const msgCount = entries.filter((e: any) => e.type === "message").length;
        if (msgCount < 2) {
          return { command: "compact", result: "Nothing to compact (no messages yet)" };
        }
        try {
          // BUG compaction : passe par compactSessionInternal (overrides relatifs
          // à la fenêtre du modèle + fallback manuel si le SDK refuse "session too
          // small") au lieu d'appeler session.compact() directement.
          await compactSessionInternal(session, args || undefined);
          emitSessionUpdate(projectId);
          return { command: "compact", result: "✓ Context compacted" };
        } catch (err: any) {
          const msg = err?.message || String(err || "Unknown error");
          console.error(`[compact] Failed: ${msg}`);
          return { command: "compact", result: `Compaction failed: ${msg}` };
        }
      }
      case "/model": {
        // /model — list available, /model <name> — switch
        if (!args) {
          const available = getModelRegistry().getAvailable();
          const lines = available.map((m: any) => {
            const isActive = session.model?.provider === m.provider && session.model?.id === m.id;
            return `${isActive ? "→ " : "  "}${m.provider}/${m.id}`;
          });
          return { command: "model", result: `Available models:\n${lines.join("\n")}` };
        }
        // Try to find and set the model
        const available = getModelRegistry().getAvailable();
        const match = available.find((m: any) =>
          m.id === args || m.name === args ||
          `${m.provider}/${m.id}` === args ||
          m.id.includes(args)
        );
        if (match) {
          await session.setModel(match);
          return { command: "model", result: `✓ Model set to ${match.provider}/${match.id}` };
        }
        return { command: "model", result: `Model not found: ${args}. Use /model to list available.` };
      }
      case "/help": {
        return {
          command: "help",
          result: `Available commands:\n  /new       — Start a new session\n  /compact   — Compact conversation context\n  /reload    — Reload extensions, skills, and settings\n  /clear     — Clear screen (keep session)\n  /quit      — Return to home screen\n  /help      — Show this help`,
        };
      }
      case "/clear": {
        return { command: "clear", result: "" };
      }
      case "/quit":
      case "/close": {
        return { command: "quit", result: "" };
      }
      case "/reload": {
        // Reload Pi session — picks up new extensions, skills, prompts
        const state = sessionsByProject.get(projectId);
        if (state?.session) {
          try {
            await (state.session as any).reload?.();
            return { command: "reload", result: "✓ Session reloaded (extensions, skills, prompts updated)" };
          } catch (e: any) {
            return { command: "reload", result: `Error: ${e.message}` };
          }
        }
        return { command: "reload", result: "No active session to reload" };
      }
      default: {
        // Unknown command — try extension commands via session.prompt()
        // Pi extensions may register custom commands
        break;
      }
    }
  }

  // ── Garde finale « modèle non résolu » ──
  // Les slash-commands traitées ci-dessus ne parlent pas au LLM (on ne les
  // bloque donc pas). Ici, on va appeler `session.prompt()` : si la session n'a
  // toujours pas de modèle utilisable (absent, fournisseur sentinelle
  // `unknown`, ou modèle retiré de la bibliothèque), on refuse AVEC un message
  // clair au lieu de laisser le SDK échouer sur « No API key found for the
  // selected model ». L'erreur remonte au client WS (`{ type: "error" }`).
  let modelState: { modelResolved: boolean; modelError?: string } = { modelResolved: true };
  try {
    modelState = resolveSessionModelState(state.session.model as any, loadModelLibrary());
  } catch (e: any) {
    // Bibliothèque illisible : on ne bloque pas le prompt (le SDK tranchera).
    console.warn("[prompt] État du modèle non vérifiable:", sanitizeErrorText(e?.message || String(e)));
  }
  if (!modelState.modelResolved) {
    const msg = modelState.modelError || "Modèle du projet introuvable";
    console.error(`[prompt] Prompt refusé (projet ${projectId}) : ${msg}`);
    throw new Error(msg);
  }

  // ── Gestion des images : fallback vers le modèle vision si nécessaire ──
  // Si le modèle de session courant ne supporte pas la vision, on utilise
  // le modèle vision configuré (Settings → Analysis Models) pour décrire
  // chaque image, puis on injecte les descriptions comme texte dans le prompt.
  let imageAttachments = images?.map((img) => ({
    type: "image" as const,
    data: img.data,
    mimeType: img.mimeType,
  }));

  if (imageAttachments && imageAttachments.length > 0) {
    // Vérifier si le modèle courant supporte la vision
    const currentModel = state.session?.model as any;
    let supportsVision = currentModel?.input?.includes("image") || currentModel?.vision === true;

    // Override manuel de la Model Library (Settings → Models → éditer un modèle) :
    // l'utilisateur peut forcer vision=oui/non quand l'inférence du nom échoue (ex. GLM5.3 flash).
    // On utilise la capacité RÉSOLUE (resolveModelCapability) : l'override PRIME sur
    // la détection SDK (input image) et l'inférence. Sans cela, un modèle avec
    // visionOverride="yes" mais vision détecté à false (ex. GLM-5.3-flash) verrait
    // son image omise par le SDK ("image omitted: model does not support images").
    try {
      const library = loadModelLibrary();
      const entry = library.models.find(
        (m) => m.providerId === currentModel?.provider && m.modelId === currentModel?.id
      );
      if (entry) {
        supportsVision = resolveModelCapability(entry, "vision");
      }
    } catch { /* library indisponible → comportement de détection standard */ }

    if (!supportsVision) {
      // Le modèle courant n'a pas la vision — utiliser le modèle vision configuré
      const visionModelInfo = getVisionModelInfo();
      if (visionModelInfo) {
        console.log(`[prompt] Modèle courant (${currentModel?.id || "unknown"}) sans vision — utilisation du modèle vision (${visionModelInfo.modelId}) pour ${imageAttachments.length} image(s)`);
        const descriptions: string[] = [];
        for (let i = 0; i < imageAttachments.length; i++) {
          const img = imageAttachments[i];
          try {
            const desc = await describeImageWithVisionModel(
              img.data,
              img.mimeType,
              `Analyse cette image en détail. Décris ce que tu vois, y compris tout texte visible, éléments d'interface, erreurs, indicateurs de statut, etc.`,
              visionModelInfo,
            );
            descriptions.push(`\n\n---\n**🖼️ Image ${i + 1}** (analysée avec le modèle vision)\n\n${desc}\n---`);
            console.log(`[prompt] Image ${i + 1} décrite (${desc.length} chars)`);
          } catch (e: any) {
            console.error(`[prompt] Erreur vision modèle image ${i + 1}:`, e.message);
            // BUG-1 : ne pas injecter le message d'erreur brut (peut contenir une
            // apiKey) dans le prompt — on le sanitise (tronqué, sans Authorization).
            descriptions.push(`\n\n---\n**🖼️ Image ${i + 1}** (analyse échouée: ${sanitizeErrorText(e?.message || String(e))})\n---`);
          }
        }
        // Injecter les descriptions dans le message et ne pas passer les images au session.prompt
        message = message + descriptions.join("");
        imageAttachments = undefined; // Ne pas passer les images brutes au modèle sans vision
      } else {
        console.warn(`[prompt] Modèle courant sans vision et aucun modèle vision configuré — les images seront ignorées`);
      }
    }
  }

  if (isSessionStreaming(projectId)) {
    // Mode HARNESS (v3) : l'orchestrator est la session principale et peut être
    // en train de déléguer à une fonction de routage (tool delegate).
    // ABORT ICI TUERAIT LA FONCTION EN COURS — le travail est perdu (BUG-67).
    // À la place, on met le message en file via steer() : il sera injecté
    // par le SDK après la fin de la délégation en cours.
    // BUG-69 : options partagées entre les branches (images).
    const options: any = {};
    if (imageAttachments && imageAttachments.length > 0) {
      options.images = imageAttachments;
    }
    if (state.activeMode === "harness") {
      // NOTE : l'ancienne branche `if (!isSessionStreaming(projectId))` était
      // du code MORT (elle testait la NÉGATION du `if` englobant, sans `await`
      // entre les deux lectures → toujours faux ; `isSessionStreaming` lit
      // `state.session.isStreaming` de façon synchrone). Supprimée (Phase 2).
      console.log("[prompt] Harness mode streaming — steering message (no abort, function in progress)");
      // Contexte temporel : repère déposé dans la file de steer juste avant le message.
      await injectDateContext(state.session, timeZone);
      armSteerClientMsgId(projectId, clientMsgId);
      try { await state.session.steer(message); } catch (e: any) {
        releaseClientMsgId(projectId, clientMsgId);
        console.error("[prompt] steer() failed:", e.message);
      }
      return;
    }
    // Modes normaux : abort + re-prompt (comportement historique)
    // steer() can hang if the previous LLM call is stuck, and the user
    // needs a way to unblock without restarting the backend.
    try { await state.session.abort(); } catch {}
    console.log("[prompt] Aborted previous stream, calling session.prompt()...");
    // Contexte temporel : la session est idle après l'abort → repère ajouté avant le prompt.
    await injectDateContext(state.session, timeZone);
    // Option A : pas de timeout global en mode code (un tour d'agent peut
    // légitimement durer > 5 min, ex. refactor multi-fichiers). L'utilisateur
    // garde le bouton ABORT pour interrompre manuellement.
    // Phase 2 : slot LLM par provider acquis autour du prompt(), libéré dans le
    // finally (succès/exception/abort/timeout assurés).
    await withLLMSlot(
      state.session.model?.provider,
      projectId,
      "sendPrompt",
      () => withClientMsgId(projectId, clientMsgId, () => state.session!.prompt(message, options)),
    );
    console.log("[prompt] session.prompt() returned!");
  } else {
    const options: any = {};
    if (imageAttachments && imageAttachments.length > 0) {
      options.images = imageAttachments;
    }
    console.log("[prompt] Calling session.prompt()...");
    // Contexte temporel : session idle → repère ajouté avant le message.
    await injectDateContext(state.session, timeZone);
    // En mode harness, l'orchestrator peut déléguer à plusieurs fonctions de routage successivement.
    // Chaque fonction a son propre timeout (300s dans l'extension), mais le total peut dépasser 5 min.
    // On désactive le timeout global en harness pour ne pas tuer l'orchestrator en pleine délégation.
    if (state.activeMode === "harness") {
      console.log("[prompt] Harness mode — no session timeout (functions have their own)");
      await withLLMSlot(
        state.session.model?.provider,
        projectId,
        "sendPrompt(harness)",
        () => withClientMsgId(projectId, clientMsgId, () => state.session!.prompt(message, options)),
      );
    } else {
      // Option A : pas de timeout global en mode code non plus (cf. harness).
      // L'utilisateur garde le bouton ABORT pour le contrôle manuel.
      await withLLMSlot(
        state.session.model?.provider,
        projectId,
        "sendPrompt",
        () => withClientMsgId(projectId, clientMsgId, () => state.session!.prompt(message, options)),
      );
    }
    console.log("[prompt] session.prompt() returned!");
  }
}

export async function steerPrompt(
  message: string,
  projectId: string,
  images?: { data: string; mimeType: string }[],
  /** Zone IANA du navigateur de l'utilisateur (repère temporel injecté). */
  timeZone?: string | null,
  /** LOT 2 : identifiant client du message (UUID) — associé à l'entrée créée. */
  clientMsgId?: string | null,
): Promise<void> {
  const state = await getReadySession(projectId);
  if (!state?.session) {
    throw new Error("No active Pi session for this project");
  }
  // Nouveau tour utilisateur : cf. sendPrompt — le marqueur d'abandon
  // utilisateur ne vaut que pour le tour qui commence.
  state.harnessAborted = false;
  // BUG-6 : le SDK supporte steer(text, images?) — on convertit les images au
  // format ImageContent ({ type: "image", data, mimeType }) pour ne pas les
  // perdre silencieusement pendant le streaming.
  const imageContent = images?.map((img) => ({
    type: "image" as const,
    data: img.data,
    mimeType: img.mimeType,
  }));
  // ── Garde « session RÉELLEMENT en streaming ? » (BUG-69, incident 2026-12-23) ──
  // `steer()` est JETÉ EN SILENCE par le SDK quand la session est idle — mais
  // l'horodatage injecté juste avant (`injectDateContext`) RESTAIT persisté :
  // le modèle voyait un message user réduit à « [horodatage] … » (les
  // « messages sans contenu »). Un client qui croit à tort la session en
  // streaming (état pollué par les events d'un AUTRE projet) suffisait.
  // La garde existait déjà pour le seul mode HARNESS ; elle est ici GÉNÉRALISÉE
  // (tous modes) et placée AVANT toute injection (aucun `custom_message`
  // orphelin possible). Critère = source de vérité SDK : `isSessionStreaming`.
  // Idle ⇒ prompt() COMPLET (le chemin normal), même schéma que la branche
  // harness de sendPrompt : withLLMSlot seul, AUCUN timeout de session — un tour
  // lancé depuis l'idle peut déléguer et dépasser 5 min (cf. P1).
  if (!isSessionStreaming(projectId)) {
    console.warn(`[steer] session idle (mode ${state.activeMode}) — steer perdu par le SDK, on fait un prompt complet`);
    const options: any = {};
    if (imageContent && imageContent.length > 0) options.images = imageContent;
    // Contexte temporel : injecté APRÈS le choix du chemin (ici : avant le prompt).
    await injectDateContext(state.session, timeZone);
    await withLLMSlot(
      state.session.model?.provider,
      projectId,
      state.activeMode === "harness" ? "steer(harness)" : "steer(idle)",
      () => withClientMsgId(projectId, clientMsgId, () => state.session!.prompt(message, options)),
    );
    return;
  }
  // Mode HARNESS (v3) : l'orchestrator délègue à une fonction de routage (tool delegate).
  // Un steer est injecté par le SDK après la délégation en cours — PAS de timeout
  // abortif ici, sinon on tue la fonction en cours (BUG-67). Les fonctions ont leur propre timeout.
  // (Ici la session est forcément EN STREAMING : le cas idle est traité ci-dessus.)
  if (state.activeMode === "harness") {
    console.log("[steer] Harness mode — no abort timeout (function in progress)");
    // Contexte temporel : repère dans la file de steer juste avant le message.
    await injectDateContext(state.session, timeZone);
    armSteerClientMsgId(projectId, clientMsgId);
    try {
      await state.session.steer(message, imageContent);
    } catch (e) {
      releaseClientMsgId(projectId, clientMsgId);
      throw e;
    }
    return;
  }
  // Option A : pas de timeout global en mode code (cf. sendPrompt).
  // Contexte temporel : repère dans la file de steer juste avant le message.
  await injectDateContext(state.session, timeZone);
  armSteerClientMsgId(projectId, clientMsgId);
  try {
    await state.session.steer(message, imageContent);
  } catch (e) {
    releaseClientMsgId(projectId, clientMsgId);
    throw e;
  }
}

export async function abortPi(projectId?: string): Promise<void> {
  if (projectId) {
    const state = sessionsByProject.get(projectId);
    if (state?.session) {
      // Abort la session quelle que soit le mode (y compris harness orchestrator).
      // L'abort signal se propage au tool delegate via l'extension.
      state.harnessAborted = true;
      await state.session.abort();
    }
  } else {
    // Abort all sessions
    for (const [, state] of sessionsByProject) {
      state.harnessAborted = true;
      if (state?.session) {
        await state.session.abort();
      }
    }
  }
}

export async function setModel(
  provider: string,
  modelId: string,
  projectId?: string
): Promise<boolean> {
  await reloadModelRegistry();

  const model = sharedModelRegistry!.find(provider, modelId);
  if (!model) throw new Error(`Model not found: ${provider}/${modelId}`);

  if (projectId) {
    const state = sessionsByProject.get(projectId);
    if (state?.session) {
      await state.session.setModel(model);
      emitSessionUpdate(projectId);
      return false; // applied immediately
    }
    // No session yet — queue for later
    pendingModelByProject.set(projectId, { provider, modelId });
    return true; // queued
  }

  // Apply to all active sessions
  let queued = false;
  for (const [pid, state] of sessionsByProject) {
    if (state?.session) {
      await state.session.setModel(model);
      emitSessionUpdate(pid);
    } else {
      pendingModelByProject.set(pid, { provider, modelId });
      queued = true;
    }
  }
  return queued;
}

export async function cycleModel(projectId: string): Promise<any> {
  const state = await getReadySession(projectId);
  if (!state?.session) throw new Error("No active Pi session for this project");
  return await state.session.cycleModel();
}

export async function setThinkingLevel(level: string, projectId?: string): Promise<boolean> {
  // Aligné sur le type `ThinkingLevel` du SDK 0.87.1 ("max" inclus).
  const validLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  if (!validLevels.includes(level)) {
    throw new Error(`Invalid thinking level: ${level}`);
  }

  if (projectId) {
    const state = sessionsByProject.get(projectId);
    if (state?.session) {
      state.session.setThinkingLevel(level as any);
      emitSessionUpdate(projectId);
      return false;
    }
    pendingThinkingByProject.set(projectId, level);
    return true;
  }

  // Apply to all
  let queued = false;
  for (const [pid, state] of sessionsByProject) {
    if (state?.session) {
      state.session.setThinkingLevel(level as any);
      emitSessionUpdate(pid);
    } else {
      pendingThinkingByProject.set(pid, level);
      queued = true;
    }
  }
  return queued;
}

/**
 * cwd d'une NOUVELLE session (`/new`, `/api/settings/session/new`).
 *
 * Ordre de résolution :
 *   1. le cwd de la session en mémoire (état vivant, seule vérité du projet) ;
 *   2. le cwd du PROJET (projects.json) — quand la session n'est pas encore
 *      chargée : c'est le cas du correctif, `newSession` prenait jusqu'ici le
 *      cwd du PROCESSUS (`process.cwd()` = /app), donc une session créée hors
 *      du projet, orpheline au prochain resume ;
 *   3. `process.cwd()` en dernier recours (projet inconnu/supprimé) — on ne
 *      casse pas la création de session, mais on le TRACE.
 */
export function resolveNewSessionCwd(projectId: string): string {
  const stateCwd = sessionsByProject.get(projectId)?.cwd;
  if (typeof stateCwd === "string" && stateCwd.trim() !== "") return stateCwd;
  const projectCwd = getProject(projectId)?.cwd;
  if (typeof projectCwd === "string" && projectCwd.trim() !== "") return projectCwd;
  console.warn(
    `[PiSession] Aucun cwd de projet pour ${projectId} — repli sur process.cwd() (${process.cwd()})`
  );
  return process.cwd();
}

export async function newSession(projectId: string): Promise<void> {
  const state = sessionsByProject.get(projectId);
  const cwd = resolveNewSessionCwd(projectId);

  // Dispose existing session
  if (state?.session) {
    stopStreamingHeartbeat(projectId);
    if (state.unsubscribe) state.unsubscribe();
    await state.session.dispose();
    sessionsByProject.delete(projectId);
    // Session jetée : plus aucun run à signaler comme actif (canal statut).
    clearProjectActivity(projectId);
  }

  // Create brand new session (no resume)
  await createPiSession(cwd, projectId, { resume: false, projectName: getProject(projectId)?.name });
  emitSessionUpdate(projectId);
}

export async function compactSession(
  projectId: string,
  customInstructions?: string
): Promise<any> {
  const state = await getReadySession(projectId);
  if (!state?.session) throw new Error("No active Pi session for this project");
  const result = await compactSessionInternal(state.session, customInstructions);
  // Publie l'état de session DÈS la compaction (comme le fait la commande
  // `/compact`). Après une compaction, le SDK renvoie `contextUsage.tokens =
  // null` (« unknown … before next LLM response ») : sans cette publication,
  // l'UI gardait le compteur du tour précédent jusqu'à la fin du tour suivant.
  emitSessionUpdate(projectId);
  return result;
}

// ── Debug log helper for compaction ──────────────────────
// Log discret conservé volontairement : il permet de diagnostiquer en production
// pourquoi une compaction échoue (valeurs appliquées, présence de settingsManager,
// bascule vers la compaction manuelle).
function logCompactionDebug(...args: any[]) {
  console.log("[compact-debug]", ...args);
}

/**
 * Applique les overrides de compaction relatifs à la fenêtre du modèle puis
 * tente session.compact(). Si le SDK refuse avec "Nothing to compact" (session
 * estimée trop petite — notamment les sessions riches en images, estimées à
 * ~1200 tokens/image quel que soit le poids réel du base64), on bascule sur une
 * compaction manuelle mécanique.
 */
async function compactSessionInternal(
  session: AgentSession,
  customInstructions?: string
): Promise<any> {
  const s = session as any;
  const contextWindow = s.model?.contextWindow ?? 128000;
  const DEFAULT_RESERVE = 16384;
  const DEFAULT_KEEP_RECENT = 20000;
  // Réserve de sortie : ~25% de la fenêtre (plancher 2K, plafond défaut SDK).
  const reserveTokens = Math.max(2048, Math.min(DEFAULT_RESERVE, Math.floor(contextWindow * 0.25)));
  // Tokens récents conservés : ~60% de la fenêtre (plancher 4K pour avoir de
  // quoi faire un résumé, plafond défaut SDK pour ne pas changer les gros modèles).
  const keepRecentTokens = Math.max(4096, Math.min(DEFAULT_KEEP_RECENT, Math.floor(contextWindow * 0.6)));

  logCompactionDebug(
    `model=${s.model?.id || "?"} contextWindow=${contextWindow} ` +
    `settingsManager=${!!s.settingsManager} applyOverrides=${typeof s.settingsManager?.applyOverrides} ` +
    `reserveTokens=${reserveTokens} keepRecentTokens=${keepRecentTokens}`
  );

  try {
    s.settingsManager?.applyOverrides?.({
      compaction: { reserveTokens, keepRecentTokens },
    });
  } catch (e: any) {
    console.warn(`[compact] Failed to apply compaction overrides: ${e?.message || e}`);
  }

  try {
    const result = await s.compact(customInstructions);
    return result;
  } catch (err: any) {
    const msg = err?.message || String(err || "Unknown error");
    // Fallback : le SDK refuse de compacter quand le nombre de tokens ESTIMÉ de
    // la session est sous keepRecentTokens (sessions riches en images, images
    // estimées à ~1200 tokens chacune). On fait une compaction manuelle.
    if (/Nothing to compact/.test(msg)) {
      logCompactionDebug(`SDK refused to compact ("${msg}") — falling back to manual compaction`);
      try {
        return await manualCompact(s, customInstructions);
      } catch (fallbackErr: any) {
        const fmsg = fallbackErr?.message || String(fallbackErr || "Unknown error");
        console.error(`[compact] Manual compaction failed: ${fmsg}`);
        throw new Error(fmsg);
      }
    }
    console.error(`[compact] Failed: ${msg}`);
    throw err;
  }
}

/**
 * Compaction manuelle de secours.
 *
 * Le SDK pi-coding-agent est append-only : on ne peut pas supprimer des messages.
 * La compaction native passe par sessionManager.appendCompaction(summary,
 * firstKeptEntryId, tokensBefore) qui insère une entrée de résumé ; ensuite
 * buildSessionContext() résout le contexte en remplaçant tout ce qui précède
 * firstKeptEntryId par le résumé.
 *
 * Ici on garde le prompt système (dans agent.state, hors entrées) + les N
 * derniers messages, et on résume mécaniquement le reste (compteurs + fichiers
 * lus/modifiés + placeholder).
 */
async function manualCompact(session: any, customInstructions?: string): Promise<any> {
  const sessionManager = session.sessionManager;
  const pathEntries = sessionManager.getBranch();

  // Frontière : début de la région résumable. Si une compaction existe déjà, on
  // repart de son firstKeptEntryId (les messages gardés par la compaction
  // précédente sont les "récents" à conserver), comme le fait prepareCompaction
  // du SDK. Sinon, on part du début de la session.
  //
  // BUG : avant, on prenait `i + 1` (juste après l'entrée compaction). Or le
  // firstKeptEntryId de la dernière compaction pointe vers une entrée PLUS
  // ANCIENNE que l'entrée compaction elle-même. Quand il n'y a que 1-2 entrées
  // après la compaction, la boucle "garder les N derniers messages" ne trouvait
  // jamais assez de messages → firstKeptEntryId restait null → on rejetait
  // "Nothing to compact (session too small)" alors que la session est pleine.
  let boundaryStart = 0;
  for (let i = pathEntries.length - 1; i >= 0; i--) {
    if (pathEntries[i].type === "compaction") {
      const fkId = pathEntries[i].firstKeptEntryId;
      const fkIdx = fkId ? pathEntries.findIndex((e: any) => e.id === fkId) : -1;
      boundaryStart = fkIdx >= 0 ? fkIdx : i + 1;
      break;
    }
  }

  // Garder les N derniers messages visibles dans le contexte.
  const KEEP_MESSAGES = 10;
  const kept: any[] = [];
  let firstKeptEntryId: string | null = null;
  for (let i = pathEntries.length - 1; i >= boundaryStart; i--) {
    const entry = pathEntries[i];
    if (entry.type === "message" || entry.type === "custom_message") {
      kept.unshift(entry);
      if (kept.length >= KEEP_MESSAGES) {
        firstKeptEntryId = entry.id;
        break;
      }
    }
  }
  if (!firstKeptEntryId) {
    throw new Error("Nothing to compact (session too small)");
  }

  // Messages qui seront résumés/écartés (tout ce qui précède firstKeptEntryId).
  const summarized: any[] = [];
  for (let i = boundaryStart; i < pathEntries.length; i++) {
    if (pathEntries[i].id === firstKeptEntryId) break;
    if (pathEntries[i].type === "message") {
      summarized.push(pathEntries[i].message);
    }
  }

  const summary = buildMechanicalSummary(summarized, customInstructions);

  // Estimation des tokens avant (via estimateTokens exporté par le SDK).
  const context = buildSessionContext(pathEntries);
  const tokensBefore = context.messages.reduce((sum, m) => sum + estimateTokens(m), 0);

  // Insère l'entrée de compaction (mécanisme append-only du SDK).
  sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore);

  // Resynchronise la liste de messages publique de l'agent depuis la projection
  // canonique du SessionManager (0.87.1 : assigner agent.state.messages est écrasé).
  const newContext = sessionManager.buildSessionContext();
  if (typeof session.refreshContext === "function") {
    session.refreshContext();
  }

  logCompactionDebug(
    `manual compaction done: kept=${kept.length} summarized=${summarized.length} ` +
    `tokensBefore=${tokensBefore} firstKeptEntryId=${firstKeptEntryId}`
  );

  return {
    summary,
    firstKeptEntryId,
    tokensBefore,
    estimatedTokensAfter: newContext.messages.reduce((sum: number, m: any) => sum + estimateTokens(m), 0),
    manual: true,
  };
}

/** Résumé mécanique des messages écartés (compteurs + fichiers + placeholder). */
function buildMechanicalSummary(messages: any[], customInstructions?: string): string {
  let userCount = 0;
  let assistantCount = 0;
  let toolCount = 0;
  const filesRead = new Set<string>();
  const filesModified = new Set<string>();
  for (const m of messages) {
    if (m.role === "user") {
      userCount++;
    } else if (m.role === "assistant") {
      assistantCount++;
      for (const block of m.content || []) {
        if (block.type === "toolCall") {
          toolCount++;
          const args = block.arguments || {};
          if (block.name === "read" && args.file) filesRead.add(args.file);
          if (block.name === "edit" || block.name === "write") {
            if (args.file) filesModified.add(args.file);
            if (args.path) filesModified.add(args.path);
          }
        }
      }
    }
  }
  const lines = [
    `[Compaction automatique] ${userCount} message(s) utilisateur, ${assistantCount} réponse(s) assistant, ${toolCount} appel(s) d'outil ont été résumés pour libérer du contexte.`,
  ];
  if (filesRead.size) lines.push(`Fichiers lus : ${[...filesRead].join(", ")}`);
  if (filesModified.size) lines.push(`Fichiers modifiés : ${[...filesModified].join(", ")}`);
  if (customInstructions) lines.push(`Instructions de résumé : ${customInstructions}`);
  return lines.join("\n");
}

/**
 * Liste toutes les sessions d'un projet, dans son répertoire de sessions
 * dédié (le même que celui utilisé par createPiSession).
 *
 * LOT E1 (navigation) : enrichissement ADDITIF des métadonnées du SDK — on
 * ajoute `sizeBytes` (taille du fichier .jsonl) sans toucher aux champs
 * existants (id, created, modified, messageCount, firstMessage, name…). Le
 * format `pi_sessions_list` reste donc rétro-compatible.
 */
export async function listSessions(cwd: string, projectId: string): Promise<any[]> {
  try {
    const sessions = await SessionManager.list(cwd, getProjectSessionDir(projectId));
    return sessions.map((s: any) => {
      let sizeBytes: number | undefined;
      try {
        if (typeof s?.path === "string") sizeBytes = statSync(s.path).size;
      } catch {
        // Fichier disparu/illisible entre le listing et le stat : on laisse
        // simplement la métadonnée absente (dégradé propre, pas d'erreur).
      }
      return sizeBytes === undefined ? s : { ...s, sizeBytes };
    });
  } catch {
    return [];
  }
}

/**
 * Inject a notification into the session context (e.g. git push success).
 * The message is added as a CustomMessage visible to the LLM
 * and displayed distinctly in the UI.
 *
 * Uses sendCustomMessage which handles both streaming and non-streaming cases.
 * The message will be included in the next LLM turn without triggering one.
 */
export async function injectSessionNotification(
  projectId: string,
  notification: string,
  details?: Record<string, unknown>
): Promise<boolean> {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) {
    console.warn(`[injectNotification] No session for project ${projectId}`);
    return false;
  }

  try {
    await state.session.sendCustomMessage(
      {
        customType: "git_notification",
        content: notification,
        display: true,
        // Marqué NON conversationnel : affiché dans le fil, jamais envoyé au
        // modèle comme entrée de conversation (cf. harness-stream.ts).
        details: withNonConversationalMark(details),
      },
      { triggerTurn: false }
    );
    console.log(`[injectNotification] Injected notification for ${projectId}: ${notification.slice(0, 80)}...`);
    return true;
  } catch (e: any) {
    console.error(`[injectNotification] Failed for ${projectId}:`, e.message);
    return false;
  }
}

/**
 * Inject a message carrying attachment references (miniatures) into the
 * session's chat UI — used by the web_screenshot extension to surface a
 * captured PNG as a clickable thumbnail in the chat thread.
 *
 * Same mechanism as injectSessionNotification (sendCustomMessage,
 * triggerTurn:false) : le message est ajouté à la session (persisté via une
 * CustomMessageEntry), émis au frontend via message_start/message_end, et
 * sera inclus au prochain turn LLM sans en déclencher un.
 *
 * Le champ `details` du CustomMessage est free-form : on y place
 * `attachmentRefs` ([{ id, name, category, size }]). Le frontend
 * (ChatView/UserBubble) rend chaque ref de catégorie "image" comme une
 * miniature cliquable pointant vers /api/attachments/<id>/file (viewer
 * plein écran). `details` n'est PAS envoyé au LLM (seul `content` l'est).
 *
 * NB customType "screenshot" (≠ "git_notification") : le UserBubble rend
 * alors la bulle standard utilisateur avec les chips attachmentRefs, au
 * lieu du bandeau centré texte seul des notifications git.
 *
 * LOT 5 (images générées) : une ref peut porter `url` — l'URL d'affichage du
 * fichier. Les images GÉNÉRÉES vivent dans le dépôt du projet (`assets/images/`)
 * et sont servies par la route d'aperçu (`/api/preview/:projectId/*path`) : la
 * ref pointe donc DIRECTEMENT sur le fichier du projet, SANS copie en pièce
 * jointe (décision utilisateur). Sans `url`, le frontend retombe sur
 * `/api/attachments/<id>/file` (comportement historique de web_screenshot).
 */
export async function injectAttachmentToChat(
  projectId: string,
  attachmentRefs: { id: string; name: string; category: string; size: number; url?: string }[],
  caption?: string
): Promise<boolean> {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) {
    console.warn(`[injectAttachment] No session for project ${projectId}`);
    return false;
  }
  if (!Array.isArray(attachmentRefs) || attachmentRefs.length === 0) {
    console.warn(`[injectAttachment] No attachmentRefs provided for ${projectId}`);
    return false;
  }

  try {
    const content = caption?.trim() || `📸 ${attachmentRefs.map(a => a.name).join(", ")}`;
    await state.session.sendCustomMessage(
      {
        customType: "screenshot",
        content,
        display: true,
        // `attachmentRefs` pour la miniature UI + marqueur NON conversationnel :
        // la capture parvient déjà au modèle via le RÉSULTAT du tool web_screenshot.
        details: withNonConversationalMark({ attachmentRefs }),
      },
      { triggerTurn: false }
    );
    console.log(`[injectAttachment] Injected ${attachmentRefs.length} attachment ref(s) for ${projectId}`);
    return true;
  } catch (e: any) {
    console.error(`[injectAttachment] Failed for ${projectId}:`, e.message);
    return false;
  }
}

/**
 * LOT 2a (refonte chat) : injecte dans la session PRINCIPALE du projet une
 * SEULE entrée `custom` courte résumant la vie d'un sous-agent (tool delegate
 * de harness-orchestrator) à sa fin (subagent_end).
 *
 * Même mécanisme que injectAttachmentToChat (sendCustomMessage,
 * triggerTurn:false) : le message est ajouté à la session (persisté via une
 * CustomMessageEntry → survit au rechargement), émis au frontend via
 * message_start/message_end, SANS déclencher de tour LLM.
 *
 * - `display:false` : l'entrée n'est pas rendue par le rendu générique de l'UI
 *   (LOT 2b ajoutera un rendu dédié au customType "subagent_activity").
 * - le résumé STRUCTURÉ vit dans `details` — champ free-form qui N'EST PAS
 *   envoyé au LLM (cf. injectAttachmentToChat). En complément, session.ts
 *   filtre les entrées customType "subagent_activity" du contexte LLM (wrapper
 *   convertToLlm) : zéro coût LLM, comme les messages système.
 * - `content` reste une ligne courte (fallback lisible si l'UI ne rend pas
 *   encore le customType).
 *
 * Best-effort : un échec d'injection ne fait JAMAIS échouer la délégation
 * (l'appelant — route interne /api/harness/activity — enveloppe déjà en
 * try/catch ; cette fonction en plus ne jette pas).
 */
export async function injectSubagentActivity(
  projectId: string,
  activity: Record<string, unknown>
): Promise<boolean> {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) {
    console.warn(`[injectSubagentActivity] No session for project ${projectId}`);
    return false;
  }
  if (!activity || typeof activity !== "object") {
    console.warn(`[injectSubagentActivity] Invalid activity payload for ${projectId}`);
    return false;
  }

  try {
    // Ligne courte lisible : fonction, libellé, statut, actions, durée.
    const fn = typeof activity.function === "string" ? activity.function : "sous-agent";
    const label = typeof activity.label === "string" && activity.label ? activity.label : fn;
    const status = typeof activity.status === "string" ? activity.status : "unknown";
    const actionCount = typeof activity.actionCount === "number" ? activity.actionCount : 0;
    const durationMs = typeof activity.durationMs === "number" ? activity.durationMs : 0;
    const duration = durationMs > 0 ? ` · ${(durationMs / 1000).toFixed(1)}s` : "";
    const content = `🤖 Sous-agent ${label} (${fn}) — ${status} · ${actionCount} action(s)${duration}`;

    await state.session.sendCustomMessage(
      {
        customType: "subagent_activity",
        content,
        display: false,
        // Marqué NON conversationnel : résumé affiché via le bloc sous-agent,
        // jamais envoyé au modèle (cf. harness-stream.ts).
        details: withNonConversationalMark(activity),
      },
      { triggerTurn: false }
    );
    console.log(`[injectSubagentActivity] Injected subagent_activity for ${projectId}: ${fn} (${status})`);
    return true;
  } catch (e: any) {
    // L'échec de persistance ne doit jamais casser la délégation (best-effort).
    console.error(`[injectSubagentActivity] Failed for ${projectId}:`, e?.message || e);
    return false;
  }
}

// ── LOT 2 (orchestrateur interactif) : réinjection des RÉSULTATS de sous-agents ──
// DÉCISION UTILISATEUR n°2 : c'est le BACKEND qui réinjecte les résultats (et
// non l'extension) — la session de l'orchestrateur peut avoir été rechargée
// pendant le run (référence `pi` stale côté extension) ; le backend retrouve
// toujours la session COURANTE du projet au moment du flush.
// DÉCISION n°3 : si l'orchestrateur est en streaming (l'utilisateur parle), la
// livraison est différée en `followUp` (après le tour courant).
// LOTISSEMENT : plusieurs fins de runs rapprochées déclenchent UN SEUL tour LLM
// (fenêtre courte, cf. harness-result-delivery.ts).
const subagentResultBatchers = new Map<string, ResultBatcher>();

function getSubagentResultBatcher(projectId: string): ResultBatcher {
  let batcher = subagentResultBatchers.get(projectId);
  if (!batcher) {
    batcher = createResultBatcher({
      onFlush: (items) => { void deliverSubagentResults(projectId, items); },
    });
    subagentResultBatchers.set(projectId, batcher);
  }
  return batcher;
}

/**
 * SEAM TESTABLE : réinjecte un LOT de résultats dans une session donnée.
 * Construit le message conversationnel `subagent_result` et le transmet via
 * `sendCustomMessage` avec les options de livraison (idle → tour normal ;
 * streaming → followUp). PURE vis-à-vis du store (session injectée) — testée
 * dans session-subagent-result.test.ts.
 */
export async function deliverSubagentResultsToSession(
  session: { sendCustomMessage: (message: any, options: any) => Promise<void> },
  items: SubagentResultPayload[],
  isStreaming: boolean,
): Promise<void> {
  const options = resultDeliveryOptions(isStreaming);
  const content = buildResultMessageContent(items);
  if (!content) return;
  await session.sendCustomMessage(
    {
      customType: "subagent_result",
      content,
      display: true,
      // `details` : données structurées (non envoyées au LLM) pour un rendu
      // UI enrichi. AUCUN marqueur NON conversationnel : ce message DOIT être
      // vu par le modèle (cf. harness-stream.NON_CONVERSATIONAL_CUSTOM_TYPES).
      details: { results: items },
    },
    {
      triggerTurn: options.triggerTurn,
      ...(options.deliverAs ? { deliverAs: options.deliverAs } : {}),
    },
  );
}

/**
 * Réinjecte un LOT de résultats dans la conversation de l'orchestrateur via
 * `sendCustomMessage` (customType conversationnel `subagent_result`, display:true
 * → VU par le LLM) avec `triggerTurn:true` : l'orchestrateur produit
 * SPONTANÉMENT un nouveau tour commentant les résultats.
 *
 * La session est résolue AU MOMENT DU FLUSH (robustesse au rechargement) ;
 * l'échec est best-effort et ne remonte jamais à l'appelant.
 */
async function deliverSubagentResults(
  projectId: string,
  items: SubagentResultPayload[],
): Promise<void> {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) {
    console.warn(`[subagentResult] No session for ${projectId} — ${items.length} résultat(s) non réinjecté(s)`);
    return;
  }
  const streaming = isSessionStreaming(projectId);
  try {
    await deliverSubagentResultsToSession(state.session, items, streaming);
    console.log(`[subagentResult] ${items.length} résultat(s) réinjecté(s) pour ${projectId} (streaming=${streaming})`);
  } catch (e: any) {
    console.error(`[subagentResult] Failed for ${projectId}:`, e?.message || e);
  }
}

/**
 * LOT 2 : réception d'un résultat de sous-agent (route /api/harness/result).
 * Ne réinjecte PAS immédiatement : le résultat rejoint le lotisseur du projet
 * (fenêtre courte) pour ne déclencher QU'UN tour même en cas de fins groupées.
 *
 * Best-effort : un payload invalide ou une erreur ne jette jamais.
 */
export async function injectSubagentResult(
  projectId: string,
  result: SubagentResultPayload,
): Promise<boolean> {
  if (!result || typeof result !== "object" || typeof result.delegateRunId !== "string") {
    console.warn(`[injectSubagentResult] Invalid result payload for ${projectId}`);
    return false;
  }
  try {
    getSubagentResultBatcher(projectId).add(result);
    return true;
  } catch (e: any) {
    console.error(`[injectSubagentResult] Failed for ${projectId}:`, e?.message || e);
    return false;
  }
}

/**
 * État exposé à l'UI pour UN projet. `projectId` est OBLIGATOIRE : l'ancien
 * repli « première session du registre » (getCurrentSession, supprimé) rendait
 * l'état d'un projet quelconque à qui n'en désignait aucun — canal de confusion
 * entre projets. Sans projectId valide : `null` (refus explicite), jamais
 * l'état d'un autre projet.
 */
export function getSessionInfo(projectId: string) {
  if (typeof projectId !== "string" || projectId === "") return null;
  const state = sessionsByProject.get(projectId);

  if (!state?.session) return null;

  // ── État de RÉSOLUTION du modèle de la session ──
  // Champs ADDITIFS (optionnels côté frontend) : ils permettent à l'UI de ne
  // jamais afficher un « modèle fantôme ». Sans eux, la barre de statut
  // n'affichait rien quand `model` valait `null`/`unknown`, et le SDK émettait
  // ensuite « No API key found for the selected model ».
  let modelState: { modelResolved: boolean; modelError?: string };
  try {
    modelState = resolveSessionModelState(state.session.model as any, loadModelLibrary());
  } catch (e: any) {
    // Bibliothèque illisible : on ne condamne pas le modèle, mais on le DIT
    // (jamais de silence sur cet état).
    modelState = { modelResolved: true };
    console.warn(`[session] État du modèle non vérifiable pour ${state.projectId}:`, e?.message || e);
  }

  return {
    sessionId: state.session.sessionId,
    sessionFile: state.session.sessionFile,
    // BUG-72 : exposer l'état RÉEL du SDK (source de vérité), pas le flag backend.
    isStreaming: state.session?.isStreaming ?? state.isStreaming,
    cwd: state.cwd,
    projectId: state.projectId,
    thinkingLevel: state.session.thinkingLevel,
    model: state.session.model
      ? {
          id: (state.session.model as any).id,
          name: (state.session.model as any).name,
          provider: (state.session.model as any).provider,
          modelId: (state.session.model as any).modelId,
          contextWindow: (state.session.model as any).contextWindow,
          reasoning: !!(state.session.model as any).reasoning,
        }
      : null,
    // Modèle RÉELLEMENT utilisable ? (`false` ⇒ l'UI affiche « modèle
    // introuvable » + action, au lieu d'un nom opaque ou d'un vide).
    modelResolved: modelState.modelResolved,
    ...(modelState.modelError ? { modelError: modelState.modelError } : {}),
    messageCount: state.session.messages?.length || 0,
    // On n'inclut volontairement pas les messages complets ici : le payload
    // `connected`/`session_update` serait trop lourd (risque de blocage sur
    // JSON.stringify). Le frontend récupère l'historique via pi_history.
    // BUG mode-sync : on expose le mode EFFECTIF (dérivé des outils réellement
    // appliqués à la session SDK), pas le flag in-memory qui peut être resté
    // "code" alors que la session route déjà (desync legacy).
    activeMode: getEffectiveActiveMode(state.projectId),
    contextUsage: (state.session as any).getContextUsage?.() || null,
    lastRoute: state.lastRoute ?? null,
  };
}

/**
 * Dispose a specific project session (but keep session file on disk for resume).
 */
export async function disposeSession(projectId: string): Promise<void> {
  const state = sessionsByProject.get(projectId);
  if (state) {
    stopStreamingHeartbeat(projectId);
    if (state.unsubscribe) state.unsubscribe();
    // Fully dispose the AgentSession so a fresh one is created on next interaction.
    // This ensures extensions/skills are reloaded from settings.
    try {
      if (state.session) await state.session.dispose();
    } catch (e: any) {
      console.warn(`[PiSession] Error disposing session for ${projectId}:`, e.message);
    }
    sessionsByProject.delete(projectId);
    // Session jetée : plus aucun run à signaler comme actif (canal statut).
    clearProjectActivity(projectId);
  }
}

/**
 * Dispose all sessions.
 */
export async function disposeAllSessions(): Promise<void> {
  stopAllStreamingHeartbeats();
  for (const [projectId, state] of sessionsByProject) {
    if (state.unsubscribe) state.unsubscribe();
    if (state.session) await state.session.dispose();
    clearProjectActivity(projectId);
  }
  sessionsByProject.clear();
}

/**
 * Re-apply active mode for all active sessions (e.g. after model library update).
 * Reloads the model registry first, then re-applies the current mode model.
 */
export async function reapplyAllSessions(): Promise<void> {
  await reloadModelRegistry();
  const library = loadModelLibrary();
  for (const [projectId, state] of sessionsByProject) {
    if (!state.session) continue;
    const mode = state.activeMode || "code";
    try {
      await applyModeToSession(mode, projectId);
    } catch (e: any) {
      console.warn(`[reapply] Failed for ${projectId}:`, e.message);
    }
  }
}

/**
 * Get the full message history for a project's session.
 * Useful for reconstructing chat UI after reconnection.
 */
export function getSessionMessages(projectId: string): any[] {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) return [];
  return state.session.messages || [];
}

// ── Mode Management ───────────────────────────────────

// ── Mode Management ──
// Les RÈGLES (liste blanche du mode harness, tools de base, filtrage
// plateforme, tools MCP dynamiques) vivent dans `tool-whitelist.ts` : fonctions
// PURES, sans dépendance lourde. Elles étaient ici, et un simple
// `await import("./session.js")` (~3 s à froid — timeout vitest par défaut : 5 s)
// faisait expirer `harness-tool-whitelist.test.ts` sous charge.
// Ré-exportées ci-dessous : l'API publique de `session.ts` ne change pas.
export {
  BASE_TOOLS,
  HARNESS_EXCLUDE,
  HARNESS_TOOL_PREFIXES,
  HARNESS_TOOL_WHITELIST,
  PLATFORM_BLOCKED_TOOLS,
  activeToolsForMode,
  filterPlatformTools,
  getExtensionToolNames,
  getMcpToolNames,
  isHarnessToolAllowed,
  toolsForMode,
} from "./tool-whitelist.js";

// Mode-specific instructions (hardcoded defaults; no longer stored in model-library)
// NB : la bannière et les instructions de mode vivent désormais dans
// system-prompt.ts (réassemblage officiel via before_agent_start).

/**
 * Construit le bloc d'injection mémoire (<!-- PI_MEMORY_CONTEXT -->) à partir
 * du store disque (niveau global + niveau projet, voir memory-service.ts).
 * Retourne une chaîne vide s'il n'y a aucune mémoire à injecter.
 */
async function buildMemoryContext(cwd: string): Promise<string> {
  const body = await buildMemoryInjection(cwd);
  if (!body) return "";
  return `\n\n<!-- PI_MEMORY_CONTEXT -->\n${body}\n<!-- /PI_MEMORY_CONTEXT -->`;
}

// Default thinking levels per mode
const DEFAULT_THINKING: Record<string, string> = {
  code: "medium",
  harness: "medium",
};

/**
 * Applique un RegisteredModel + thinking level à la session active.
 * Factorisé depuis applyModeToSession pour être réutilisé par applyRouteToSession
 * sans dupliquer la logique de surcharge des capacités (reasoning/contextWindow).
 */
async function applyModelAndThinking(
  model: RegisteredModel | null | undefined,
  projectId: string,
  thinkingFallback: string,
  // Niveau de réflexion EXPLICITE (ex. catégorie de routage) : prime sur le
  // thinkingLevel du modèle et sur le fallback du mode. `undefined` →
  // comportement historique inchangé (model.thinkingLevel || mode).
  explicitThinking?: ThinkingLevel,
): Promise<void> {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) return;
  const session = state.session;

  // ② PLUS DE RETOUR MUET : sans modèle, la session restait sur le sentinelle
  // « unknown » et le SDK émettait « No API key found for the selected model ».
  // On journalise ET on lève une erreur exploitable par l'appelant (l'UI).
  if (!model) {
    const msg =
      "Aucun modèle résolu pour ce projet (bibliothèque de modèles vide ou modèle du mode introuvable) — choisir un modèle dans la bibliothèque";
    console.error(`[session] ${msg} (projet ${projectId})`);
    throw new Error(msg);
  }

  try {
    await reloadModelRegistry();
    const piModel = sharedModelRegistry!.find(model.providerId, model.modelId);

    if (piModel) {
      // Capacité de raisonnement RÉSOLUE : override manuel > détection autoritaire
      // (Ollama /api/show) > heuristique. Sert aussi au re-enregistrement ci-dessous.
      const resolvedReasoning = resolveModelCapability(model, "reasoning");
      // Check if we need to override model capabilities (reasoning, contextWindow)
      const needsOverride = (
        piModel.reasoning !== resolvedReasoning ||
        (model.contextWindow !== undefined && piModel.contextWindow !== model.contextWindow) ||
        (model.maxTokens !== undefined && piModel.maxTokens !== model.maxTokens)
      );

      if (needsOverride) {
        // Re-register the ENTIRE provider with all its models,
        // overriding only the one model that needs capability changes.
        // This avoids losing other models on the same provider.
        const existingAuth = await sharedModelRuntime!.getAuth(piModel);
        const existingApiKey = existingAuth?.auth?.apiKey;
        const providerApi = (piModel as any).api || "openai-completions";
        const providerBaseUrl = (piModel as any).baseUrl || "";

        // Table de traduction niveau SDK → `reasoning_effort` dérivée des niveaux
        // DÉCLARÉS : Ollama (contrôle « off » réel) ou compatible OpenAI
        // (effort.supported_levels). Inconnu → aucune table (défaut SDK).
        const thinkingLevelMap = reasoningLevelMapForModel({ baseUrl: providerBaseUrl }, model);

        // Get ALL models from this provider in the registry
        const allProviderModels = sharedModelRegistry!.getAvailable()
          .filter((m: any) => m.provider === model.providerId);

        const models = allProviderModels.map((m: any) => {
          // Override our target model's capabilities
          if (m.id === model.modelId || m.id === piModel.id) {
            return {
              id: m.id,
              name: m.name || m.id,
              api: m.api || providerApi,
              reasoning: resolvedReasoning,
              input: m.input || (resolveModelCapability(model, "vision") ? ["text", "image"] : ["text"]),
              contextWindow: model.contextWindow ?? m.contextWindow ?? 128000,
              maxTokens: model.maxTokens ?? m.maxTokens ?? 16384,
              cost: m.cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              // Table de traduction des niveaux (Ollama / OpenAI-compatible).
              ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
              // Ollama (local ET Cloud) : jamais de rôle `developer` (400). Un
              // registerProvider avec liste `models` REMPLACE les modèles
              // composés (applyExtension) sans reporter le compat
              // provider-level de models.json → chaque définition en a besoin.
              ...ollamaCompatOptions({ baseUrl: providerBaseUrl }),
            };
          }
          return {
            id: m.id,
            name: m.name || m.id,
            api: m.api || providerApi,
            reasoning: m.reasoning ?? false,
            input: m.input || ["text"],
            contextWindow: m.contextWindow ?? 128000,
            maxTokens: m.maxTokens ?? 16384,
            cost: m.cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            // Idem : toute la liste étant remplacée, les AUTRES modèles du
            // provider Ollama doivent porter le compat eux aussi (sinon 400
            // dès qu'une session rebascule sur l'un d'eux).
            ...ollamaCompatOptions({ baseUrl: providerBaseUrl }),
          };
        });

        // If no other models were found, at least include the target model
        if (models.length === 0) {
          models.push({
            id: piModel.id || model.modelId,
            name: piModel.name || model.name || model.modelId,
            api: providerApi,
            reasoning: resolvedReasoning,
            input: (piModel as any).input || (resolveModelCapability(model, "vision") ? ["text", "image"] : ["text"]),
            contextWindow: model.contextWindow ?? piModel.contextWindow ?? 128000,
            maxTokens: model.maxTokens ?? piModel.maxTokens ?? 16384,
            cost: (piModel as any).cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
            ...ollamaCompatOptions({ baseUrl: providerBaseUrl }),
          });
        }

        console.log(`[session] Re-registering provider ${model.providerId} with ${models.length} models (override: ${model.modelId})`);
        // Sentinelle posée via le helper partagé (provider-auth.ts) — même
        // convention que writeModelsJson et harness-orchestrator : sans clé
        // (serveur local), "ollama" évite le « No API key for provider_x/... »
        // du SDK au setModel.
        sharedModelRegistry!.registerProvider(model.providerId, {
          baseUrl: providerBaseUrl,
          api: providerApi,
          apiKey: resolveProviderApiKey(existingApiKey),
          models,
        });

        // Re-find after re-registration
        const updatedModel = sharedModelRegistry!.find(model.providerId, model.modelId);
        if (updatedModel) {
          await session.setModel(updatedModel);
          console.log("[session] Model set to (updated):", (session as any).model?.id);
        } else {
          await session.setModel(piModel);
        }
      } else {
        // No override needed — just set the model
        await session.setModel(piModel);
      }
    } else {
      // Model not in registry — try setModel with provider/id
      await setModel(model.providerId, model.modelId, projectId);
    }

    await setThinkingLevel(
      resolveThinkingLevel(explicitThinking, model.thinkingLevel, thinkingFallback),
      projectId,
    );
  } catch (e: any) {
    // ② L'erreur n'est PLUS avalée : un modèle non applicable laissait la
    // session sur un modèle fantôme (ou sur l'ancien), et le prompt partait
    // quand même vers « No API key found for the selected model ». On remonte
    // un message exploitable.
    const detail = sanitizeErrorText(e?.message || String(e));
    const msg = `Impossible d'appliquer le modèle ${model.providerId}/${model.modelId} : ${detail}`;
    console.error(`[session] ${msg}`);
    console.log("[session] Model switch FAILED, session model is now:", (session as any).model?.id || "unknown");
    throw new Error(msg);
  }
}

/**
 * Apply a mode's configuration to the Pi session:
 * - Switch model (from project-specific mode config or default)
 * - Set thinking level
 * - Filter tools (read-only for review)
 * - Le prompt système (instructions/bannière de mode) est réassemblé automatiquement
 *   par l'extension inline à chaque run (voir system-prompt.ts).
 */
export async function applyModeToSession(mode: AgentMode, projectId: string): Promise<void> {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) throw new Error("No active Pi session");

  const library = loadModelLibrary();
  const session = state.session;
  const model = getModeModel(library, projectId, mode);

  // ── Apply model + thinking level ──
  await applyModelAndThinking(model, projectId, DEFAULT_THINKING[mode] || "medium");

  // ── Apply tool filtering ──
  // Include extension tools alongside base mode tools.
  if (mode === "harness") {
    // Harness orchestrator: LISTE BLANCHE seule (BUG10) — jamais toolsForMode,
    // qui réinjecterait tous les tools d'extension. L'orchestrateur DOIT garder
    // delegate (BUG-71) : la liste blanche le contient explicitement.
    (session as any).setActiveToolsByName(activeToolsForMode(session, "harness"));
    // ── Vérification runtime (audit usage outils, point 3) ──
    // En mode harness, `delegate` DOIT être actif (sinon l'orchestrateur ne peut
    // rien déléguer) et AUCUN tool d'exécution ne doit l'être (sinon le modèle
    // les appelle et boucle sur « Tool … not found »). Warn-only : ne casse pas
    // le mode si une extension n'a pas encore enregistré son tool.
    try {
      const active: string[] = (session as any).getActiveToolNames?.() ?? [];
      if (!active.includes(DELEGATE_TOOL_NAME)) {
        console.warn(`[mode] harness: le tool '${DELEGATE_TOOL_NAME}' n'est PAS actif pour ${projectId} — délégation impossible. Outils: ${active.join(", ")}`);
      }
      // Contrôle étendu à la LISTE BLANCHE (BUG10) : ne se limite plus aux
      // BASE_TOOLS. Tout tool actif hors liste blanche est un écart de périmètre
      // (tokens gaspillés + contradiction avec la bannière).
      const leaked = active.filter((t) => !isHarnessToolAllowed(t));
      if (leaked.length > 0) {
        console.warn(`[mode] harness: tools hors liste blanche encore actifs pour ${projectId}: ${leaked.join(", ")} (devraient être retirés)`);
      }
    } catch {}
  } else {
    // Code mode: all base tools + extension tools (hors tools d'orchestration BUG-71)
    (session as any).setActiveToolsByName(activeToolsForMode(session, "code"));
  }

  // ── Update state ──
  state.activeMode = mode;

  // Persiste le mode actif sur disque (survit au redémarrage / reboot).
  // On n'écrit que si la valeur persistée diffère, pour éviter des écritures
  // inutiles (applyModeToSession est aussi appelé pour re-appliquer le mode courant).
  try {
    const persistedMode = getProjectModeConfig(library, projectId).activeMode || "code";
    if (persistedMode !== mode) {
      setProjectActiveMode(projectId, mode);
    }
  } catch (e: any) {
    console.warn(`[mode] Failed to persist activeMode for ${projectId}:`, e?.message || e);
  }

  emitModeChange(projectId, mode, false);
  emitSessionUpdate(projectId);
}

/**
 * Switch to a different mode.
 */
export async function switchMode(mode: AgentMode, projectId: string): Promise<void> {
  const library = loadModelLibrary();
  const pm = getProjectModeConfig(library, projectId);

  // Check mode is enabled (code is always enabled)
  if (mode !== "code") {
    const modeCfg = pm[mode];
    if (!modeCfg?.enabled) {
      throw new Error(`Mode ${mode} is not enabled`);
    }
  }

  await applyModeToSession(mode, projectId);
}

/**
 * Return to CODE mode (restore all tools, remove mode instructions).
 */
export async function restoreCodeMode(projectId: string): Promise<void> {
  const state = sessionsByProject.get(projectId);
  if (!state?.session) return;

  const session = state.session;
  const library = loadModelLibrary();
  const model = getModeModel(library, projectId, "code");

  // Apply the code-mode model
  if (model) {
    try {
      const piModel = sharedModelRegistry!.find(model.providerId, model.modelId);
      if (piModel) {
        await session.setModel(piModel);
      }
      await setThinkingLevel(model.thinkingLevel || "medium", projectId);
    } catch (e: any) {
      console.error("[mode] Failed to restore code model:", e.message);
    }
  }

  // Restore all tools (base + extension), hors tools d'orchestration (BUG-71)
  (session as any).setActiveToolsByName(activeToolsForMode(session, "code"));

  // Le prompt (instructions + bannière CODE) est réassemblé automatiquement par
  // l'extension inline au prochain run (l'état ci-dessous suffit).
  state.activeMode = "code";

  // Persiste le retour au mode code sur disque.
  try {
    const persistedMode = getProjectModeConfig(library, projectId).activeMode || "code";
    if (persistedMode !== "code") {
      setProjectActiveMode(projectId, "code");
    }
  } catch (e: any) {
    console.warn(`[mode] Failed to persist activeMode for ${projectId}:`, e?.message || e);
  }

  emitModeChange(projectId, "code", false);
  emitSessionUpdate(projectId);
}

/**
 * Mode EFFECTIF d'une session — source de vérité = les outils RÉELLEMENT
 * appliqués à la session SDK, pas le flag in-memory `state.activeMode` qui peut
 * être désynchronisé (session créée avant la persistance du mode, reprise d'une
 * session legacy, migration, etc.).
 *
 * Le tool `delegate` est enregistré par l'extension harness-orchestrator et n'est
 * actif que lorsque la session est configurée en mode ROUTING (en mode CODE,
 * applyModeToSession l'exclut via HARNESS_EXCLUDE). Sa présence dans les outils
 * actifs est donc la signature fiable que le routage est réellement actif.
 */
export function getEffectiveActiveMode(projectId: string): AgentMode {
  const state = sessionsByProject.get(projectId);
  // Pas de session active (ex: post-restart, sessions créées lazily) : la source
  // de vérité est la CONFIG PERSISTÉE du projet — JAMAIS "code" par défaut,
  // sinon reconcileActiveMode écrasait un mode harness persisté au simple
  // affichage de l'UI (INFRA-02).
  if (!state?.session) {
    try {
      const pm = getProjectModeConfig(loadModelLibrary(), projectId);
      return (pm.activeMode as AgentMode) || "code";
    } catch {
      return "code";
    }
  }
  try {
    const activeTools = state.session.getActiveToolNames?.() ?? [];
    if (activeTools.includes("delegate")) return "harness";
  } catch {}
  return state.activeMode || "code";
}

/**
 * Réconcilie le flag in-memory `state.activeMode` (et la persistance disque) avec
 * le mode EFFECTIF dérivé des outils de la session, puis renvoie ce mode.
 *
 * Utilisé par GET /mode (source de vérité du frontend) : quand une session legacy
 * tourne en ROUTING (delegate actif) avec un flag resté à "code", cette réconciliation
 * met à jour le flag ET persiste le mode sur disque → l'UI affiche ROUTING et le mode
 * survit au restart. N'écrit sur disque que si la valeur persistée diffère (idempotent).
 */
export function reconcileActiveMode(projectId: string): AgentMode {
  const effective = getEffectiveActiveMode(projectId);
  const state = sessionsByProject.get(projectId);
  if (state && state.activeMode !== effective) {
    state.activeMode = effective;
  }
  try {
    const library = loadModelLibrary();
    const persisted = getProjectModeConfig(library, projectId).activeMode || "code";
    // Écrire SUR DISQUE seulement quand une session existe : sans session, il
    // n'y a rien à réconcilier — et écrire "code" (state par défaut absent)
    // écrasait un mode harness persisté au simple chargement de l'UI (INFRA-02).
    if (state && persisted !== effective) {
      setProjectActiveMode(projectId, effective);
    }
  } catch (e: any) {
    console.warn(`[mode] Failed to persist reconciled activeMode for ${projectId}:`, e?.message || e);
  }
  return effective;
}

/** Get the current active mode for a project (réconcilié avec l'état réel de la session) */
export function getActiveMode(projectId: string): AgentMode {
  return reconcileActiveMode(projectId);
}

/** Enable or disable firecrawl web search tools for a project session */
export async function setAllowWebSearch(projectId: string, allowed: boolean): Promise<void> {
  const state = sessionsByProject.get(projectId);
  if (!state) return;
  state.allowWebSearch = allowed;
  // Re-apply current mode to update the active tool list
  if (state.session) {
    try {
      await applyModeToSession(state.activeMode || "code", projectId);
    } catch (e: any) {
      console.warn(`[setAllowWebSearch] Failed to re-apply mode:`, e.message);
    }
  }
}

/** Get the current allowWebSearch setting for a project */
export function getAllowWebSearch(projectId: string): boolean {
  const state = sessionsByProject.get(projectId);
  return state?.allowWebSearch ?? false;
}

function emitModeChange(projectId: string, mode: AgentMode, auto: boolean): void {
  emitToSubscribers({ type: "mode_change", mode, auto } as any, projectId);
}


// Commit message instructions (hardcoded)
const COMMIT_INSTRUCTIONS = `You generate commit messages from git diffs. You must be concise, specific, and descriptive.

Rules:
- First line: type(scope): short description (max 72 chars)
- Types: feat, fix, refactor, chore, docs, style, test, perf, ci, build
- Body: 2-4 bullet points explaining WHAT changed and WHY
- Describe the INTENT of the change, not just list file names
- Use verb infinitive ("add", "fix", "refactor") not gerundive ("adding", "fixing")
- No markdown, no code blocks, plain text only
- If the diff is unclear, focus on the most significant change`;

/**
 * Return info about which model would be used for commit AI generation,
 * without actually calling the model. Used by the UI to display model details.
 */
export async function getCommitModelInfo(): Promise<{
  provider: string;
  modelId: string;
  source: "default-model" | "session" | "registry" | "none";
  thinkingLevel?: string;
}> {
  const library = loadModelLibrary();

  // 1. Default model from library
  const defaultModel = getDefaultModel(library);
  if (defaultModel) {
    return {
      provider: defaultModel.providerId,
      modelId: defaultModel.modelId,
      source: "default-model",
      thinkingLevel: defaultModel.thinkingLevel || "medium",
    };
  }

  // 2. Any session model
  for (const [, state] of sessionsByProject) {
    if (state?.session?.model) {
      const m = state.session.model as any;
      return {
        provider: m.provider || "unknown",
        modelId: m.modelId || "unknown",
        source: "session" as const,
      };
    }
  }

  // 3. Registry
  await reloadModelRegistry();
  const availableModels = sharedModelRegistry!.getAvailable();
  if (availableModels.length > 0) {
    const m = availableModels[0];
    return {
      provider: (m as any).provider || "unknown",
      modelId: (m as any).modelId || "unknown",
      source: "registry",
    };
  }

  return { provider: "none", modelId: "none", source: "none" };
}

/**
 * Generate a descriptive commit message using the current Pi model.
 *
 * Uses the shared ModelRuntime for LLM calls (handles auth internally).
 *
 * Returns { subject, body } or null if no model is available.
 */
export async function generateAiCommitMessage(
  diff: string,
  projectId: string
): Promise<{ subject: string; body: string } | null> {
  console.log(`[commit] === Starting commit message generation ===`);

  const library = loadModelLibrary();

  let model: any = null;

  // Ensure registry is loaded
  await reloadModelRegistry();

  // 1. Use the commit model (or default) from the library
  const commitModel = getCommitModel(library);
  if (commitModel) {
    model = sharedModelRegistry!.find(commitModel.providerId, commitModel.modelId);
  }

  // 2. Fallback: use the session model (if available)
  if (!model?.id) {
    const state = sessionsByProject.get(projectId);
    if (state?.session?.model) {
      model = state.session.model;
    }
  }

  // 3. Last resort: first available model from the registry
  if (!model?.id) {
    const availableModels = sharedModelRegistry!.getAvailable();
    if (availableModels.length > 0) {
      model = availableModels[0];
    }
  }

  // 4. Absolute last resort: scan all library models
  if (!model?.id) {
    for (const m of library.models) {
      model = sharedModelRegistry!.find(m.providerId, m.modelId);
      if (model) break;
    }
  }

  if (!model?.id) {
    console.warn("[commit] === No model available at all ===");
    return null;
  }

  console.log(`[commit] === Using model: ${model.provider}/${model.modelId || model.id} ===`);

  const systemPrompt = COMMIT_INSTRUCTIONS;

  const context = {
    systemPrompt,
    messages: [
      {
        role: "user" as const,
        content: `Here is the git diff for this commit:\n\n${diff.slice(0, 8000)}`,
        timestamp: Date.now(),
      },
    ],
  };

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);

    // Concurrency par provider : utiliser le provider du modèle réellement
    // sélectionné (fallback commitModel.providerId, puis défaut global).
    const provider = model?.provider ?? commitModel?.providerId ?? "__default__";
    const commitSlotKey = `${provider}::${projectId}::commit`;

    // Acquire LLM slot for the provider call (limite par provider)
    await concurrencyManager.acquireLLMSlot(commitSlotKey, "commit", provider);

    let commitResult: { subject: string; body: string } | null = null;
    try {
      const response = await sharedModelRuntime!.completeSimple(model, context, {
        temperature: 0.2,
        maxTokens: 400,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = response.content
        ?.filter((c: any) => c.type === "text")
        ?.map((c: any) => c.text || "")
        ?.join("\n")
        ?.trim() || "";

      if (!text) {
        console.warn("[commit] Empty response from model");
        commitResult = null;
      } else {
        const lines = text.split("\n");
        const subject = lines[0].trim();
        const body = lines.slice(1).join("\n").trim();
        commitResult = { subject: subject || text, body };
      }
    } finally {
      concurrencyManager.releaseLLMSlot(commitSlotKey);
    }
    return commitResult;
  } catch (error: any) {
    console.error("[commit] === completeSimple FAILED ===", error?.message || error);
    return null;
  }
}

// ── Commit draft incrémental : nettoyage LLM du draft ───────────────
// Prompt spécifique : on donne au modèle le draft de travail accumulé
// (intention réelle du LLM) ET le diff git courant, pour produire un
// message conventionnel propre (fusion des entrées du même fichier,
// suppression des fichiers absents du diff, structure conventional commits).
const CLEAN_COMMIT_INSTRUCTIONS = `You clean up an incremental work draft into a conventional commit message.

You receive:
1. A work draft accumulated during the coding session (lines prefixed with timestamps and [intent]/[auto] tags) — this reflects the real intent.
2. The current git diff.

Rules:
- Merge entries about the same file into a single coherent point
- Remove entries for files that are absent from the git diff
- Structure the result as a conventional commit message
- First line: type(scope): short description (max 72 chars)
- Types: feat, fix, refactor, chore, docs, style, test, perf, ci, build
- Body: 2-4 bullet points explaining WHAT changed and WHY
- Describe the INTENT of the change, not just list file names
- Use verb infinitive ("add", "fix", "refactor") not gerundive ("adding", "fixing")
- No markdown, no code blocks, plain text only
- Return ONLY a JSON object with keys "subject" and "body" (e.g. {"subject":"feat: ...","body":"- ..."})`;

/**
 * Parse la réponse JSON {"subject","body"} du LLM.
 * Tolère les code fences markdown autour du JSON, et retombe sur
 * "première ligne = subject, reste = body" si le JSON est invalide.
 */
function parseCleanCommitJson(text: string): { subject: string; body: string } | null {
  const cleaned = text.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  try {
    const obj = JSON.parse(cleaned);
    if (obj && typeof obj.subject === "string" && obj.subject.trim()) {
      return {
        subject: obj.subject.trim(),
        body: typeof obj.body === "string" ? obj.body.trim() : "",
      };
    }
  } catch {}
  // Fallback : première ligne non vide = subject, reste = body
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  return { subject: lines[0].slice(0, 72), body: lines.slice(1).join("\n") };
}

/**
 * Nettoie le draft de travail incrémental en message de commit conventionnel.
 *
 * Même résolution de modèle que generateAiCommitMessage (commit model →
 * registry → session model), mais le prompt intègre à la fois le draft
 * (intention réelle du LLM) et le diff git courant pour vérifier la cohérence
 * (fusion des entrées du même fichier, suppression des fichiers absents).
 *
 * Returns { subject, body } or null if no model is available or the call fails.
 */
export async function generateCleanCommitMessage(
  projectId: string,
  draft: string,
  diff: string
): Promise<{ subject: string; body: string } | null> {
  console.log(`[commit] === Starting clean commit message generation (draft) ===`);

  const library = loadModelLibrary();

  let model: any = null;

  // Ensure registry is loaded
  await reloadModelRegistry();

  // 1. Use the commit model (or default) from the library
  const commitModel = getCommitModel(library);
  if (commitModel) {
    model = sharedModelRegistry!.find(commitModel.providerId, commitModel.modelId);
  }

  // 2. Fallback: use the session model (if available)
  if (!model?.id) {
    const state = sessionsByProject.get(projectId);
    if (state?.session?.model) {
      model = state.session.model;
    }
  }

  // 3. Last resort: first available model from the registry
  if (!model?.id) {
    const availableModels = sharedModelRegistry!.getAvailable();
    if (availableModels.length > 0) {
      model = availableModels[0];
    }
  }

  // 4. Absolute last resort: scan all library models
  if (!model?.id) {
    for (const m of library.models) {
      model = sharedModelRegistry!.find(m.providerId, m.modelId);
      if (model) break;
    }
  }

  if (!model?.id) {
    console.warn("[commit] === No model available at all ===");
    return null;
  }

  console.log(`[commit] === Using model: ${model.provider}/${model.modelId || model.id} ===`);

  const context = {
    systemPrompt: CLEAN_COMMIT_INSTRUCTIONS,
    messages: [
      {
        role: "user" as const,
        content: `Work draft (real intent):\n\n${draft.slice(0, 6000) || "(empty)"}\n\n---\n\nCurrent git diff:\n\n${diff.slice(0, 8000)}`,
        timestamp: Date.now(),
      },
    ],
  };

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);

    // Concurrency par provider : utiliser le provider du modèle réellement
    // sélectionné (fallback commitModel.providerId, puis défaut global).
    const provider = model?.provider ?? commitModel?.providerId ?? "__default__";
    const cleanSlotKey = `${provider}::${projectId}::commit-clean`;

    // Acquire LLM slot for the provider call (limite par provider)
    await concurrencyManager.acquireLLMSlot(cleanSlotKey, "commit-clean", provider);

    let commitResult: { subject: string; body: string } | null = null;
    try {
      const response = await sharedModelRuntime!.completeSimple(model, context, {
        temperature: 0.2,
        maxTokens: 400,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = response.content
        ?.filter((c: any) => c.type === "text")
        ?.map((c: any) => c.text || "")
        ?.join("\n")
        ?.trim() || "";

      if (!text) {
        console.warn("[commit] Empty response from model");
        commitResult = null;
      } else {
        commitResult = parseCleanCommitJson(text);
      }
    } finally {
      concurrencyManager.releaseLLMSlot(cleanSlotKey);
    }
    return commitResult;
  } catch (error: any) {
    console.error("[commit] === completeSimple FAILED ===", error?.message || error);
    return null;
  }
}
