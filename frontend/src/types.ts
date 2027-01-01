// ── Project ──────────────────────────────────────────

export interface Project {
  id: string;
  name: string;
  storage: "local" | "ssh" | "smb" | "linked";
  versioning: "git" | "standalone";
  cwd: string;
  // Projet LIÉ (storage === "linked") : ids des sous-projets regroupés
  // via un placeholder avec symlinks (1 niveau, locaux/SMB uniquement).
  linkedProjectIds?: string[];
  ssh?: {
    host: string;
    port: number;
    username: string;
    keyPath?: string;
    remotePath: string;
  };
  smb?: {
    share: string;
    mountPoint: string;
    username?: string;
    password?: string;
    domain?: string;
  };
  git?: {
    remote: string;
    branch: string;
    provider?: "github" | "gitlab" | "other";
    autoSync?: boolean;
    lastSync: string | null;
  };
  // Session persistence
  lastSessionId?: string;
  lastActiveAt?: string;
  createdAt: string;
  updatedAt: string;
}

// ── Events ────────────────────────────────────────────

export interface PiEvent {
  type: string;
  [key: string]: any;
}

// ── Activité en cours (StatusBar) ─────────────────────
// Décrit CE QUE l'agent fait pendant un run (dérivé des événements pi_event).
// - routing : une fonction de routage tourne (planning/execute/review/integrate)
// - thinking : le LLM réfléchit (thinking_delta)
// - tool     : un outil est exécuté (tool_execution_start hors delegate)
// - generating : le LLM produit la réponse visible (text_delta)
export type Activity =
  | { type: "routing"; routingFunction?: RoutingFunction }
  | { type: "thinking" }
  | { type: "tool"; toolName?: string }
  | { type: "generating" };

// ── Conversation passée (navigation LECTURE SEULE — LOT E1) ───────────────
// Métadonnées émises par le backend via `pi_sessions_list` (enrichies de
// sizeBytes ; dates sérialisées en ISO). Aucune donnée de session active :
// ces conversations sont consultables sans changer la session courante.
export interface PastSession {
  id: string;
  /** Premier message utilisateur (aperçu) — "(no messages)" si vide. */
  firstMessage: string;
  /** Nombre d'entrées `message` de la session. */
  messageCount: number;
  /** Date de création (ISO 8601). */
  created: string;
  /** Date de dernière activité (ISO 8601). */
  modified: string;
  /** Nom d'affichage éventuel (entrée session_info). */
  name?: string;
  /** Répertoire de travail d'origine de la session. */
  cwd?: string;
  /** Taille du fichier .jsonl en octets (métadonnée additive côté backend). */
  sizeBytes?: number;
}

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  category: "image" | "text" | "audio" | "video" | "pdf" | "binary";
  data: string; // base64 for images/binary, text content for text/code
  preview?: string; // data URL for images, first lines for text
  // Server-side attachment ID (after upload)
  attachmentId?: string;
  // Upload status
  uploadStatus?: "pending" | "uploading" | "done" | "error";
  uploadError?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  toolCalls?: ToolCallInfo[];
  thinking?: string;
  images?: { data: string; mimeType: string }[];
  usage?: {
    input: number;
    output: number;
    cost: { total: number };
  };
}

// ── LOT 3 : blocs de timeline de l'historique ─────────────────────────────
// Certaines entrées de l'historique pi étaient auparavant mal placées ou
// fusionnées (résultats d'outils orphelins, exécutions bash rendues en bulle
// utilisateur, compactions rendues en message assistant avec résumé dans la
// réflexion). Elles deviennent des DisplayMessage autonomes, rendus À LEUR
// DATE via un `kind` dédié (le regroupement des assistants reste inchangé).
// `role` reste "assistant" (ce ne sont pas des messages utilisateur) mais le
// `kind` les isole en groupes propres dans GroupedMessages.
export type DisplayMessageKind = "toolResult" | "bashExecution" | "compaction";

/** Exécution bash (entrée d'historique `bashExecution`). */
export interface BashExecutionInfo {
  command: string;
  output: string;
  exitCode?: number;
  cancelled?: boolean;
}

/** Compaction de conversation (entrée d'historique `compactionSummary`). */
export interface CompactionInfo {
  summary: string;
  /** Tokens présents dans le contexte AVANT compaction (libérés par celle-ci). */
  tokensBefore?: number;
}

// ── Ordre chronologique réel des blocs d'un message assistant ─────────────
// Le SDK Pi expose le contenu d'un message assistant comme un tableau ORDONNÉ
// de blocs (text / thinking / toolCall) : c'est l'ordre réel d'écriture (ex.
// texte → appel d'outil → texte). Le DisplayMessage historiquement APLATIT ces
// blocs (content: string, thinking: string, toolCalls[]) — l'ordre inter-types
// était donc perdu et le rendu regroupait par TYPE (réflexion → outils →
// texte), ce qui affichait un appel d'outil AVANT le texte qui l'a précédé.
// `blocks` préserve cette chronologie ; il est optionnel (les caches/historiques
// antérieurs en sont dépourvus → repli sur le rendu par type).
export type AssistantBlock =
  | { kind: "thinking"; text: string }
  | { kind: "text"; text: string }
  | { kind: "toolCall"; toolCallId: string };

export interface DisplayMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking: string;
  toolCalls: ToolCallInfo[];
  /** Ordre chronologique réel des blocs (assistant uniquement, si connu). */
  blocks?: AssistantBlock[];
  timestamp: number;
  // ── LOT 3 : timeline historique (bloc autonome si `kind` est défini) ──
  kind?: DisplayMessageKind;
  /** Résultat d'outil orphelin (non rattaché à un toolCall de groupe). */
  toolResult?: ToolCallInfo;
  /** Exécution bash hors groupe (commande + sortie complète + statut). */
  bashExecution?: BashExecutionInfo;
  /** Compaction de conversation (résumé + tokens libérés). */
  compaction?: CompactionInfo;
  _streaming?: boolean;
  usage?: {
    input: number;
    output: number;
    cost: { total: number };
  };
  // Custom message metadata (for git_notification, etc.)
  customType?: string;
  display?: boolean;
  // LOT 2 (orchestrateur interactif) : métadonnées STRUCTURÉES du message
  // `subagent_result` — extraites de `details.results` côté backend (jamais
  // envoyées au LLM). Elles alimentent l'EN-TÊTE toujours visible du message
  // (agent, statut, taille) quand le corps est replié, sans parser le texte.
  subagentResults?: SubAgentResultInfo[];
  // BUILDFARM : métadonnées du message `buildfarm_result` (rapport d'autotest),
  // extraites de `details.buildfarm` — alimentent l'EN-TÊTE du message
  // (verdict lisible + couleur) sans parser le texte du rapport.
  buildfarm?: BuildfarmResultInfo;
  // BUG-68 : métadonnées d'échec du turn LLM (stopReason:"error" + errorMessage)
  // Permettent d'afficher une bannière d'erreur au lieu d'un message vide.
  stopReason?: string;
  errorMessage?: string;
  // (C1/C2) Provider et modèle RÉELS du tour (AssistantMessage du SDK) :
  // alimentent le message pédagogique d'erreur (nom du modèle/fournisseur).
  provider?: string;
  // (C5) Nom LISIBLE du fournisseur résolu côté backend depuis la config des
  // providers (`provider_<id>` → « Ollama-Cloud ») : la carte d'erreur ne doit
  // JAMAIS afficher l'identifiant technique. Absent = repli sans nom.
  providerName?: string;
  model?: string;
  // Images attached to user message (server URLs or inline base64 for legacy messages)
  images?: { attachmentId?: string; data?: string; name: string; mimeType: string }[];
  // Text/code files attached to user message (legacy, kept for old messages)
  attachments?: { name: string; content: string; mimeType: string }[];
  // Message injecté par le système (ex. web_screenshot via inject-to-chat) —
  // rendu à gauche avec un style système distinct, pas en bulle utilisateur.
  injected?: boolean;
  // Lot C : timing de la réflexion — sert à l'auto-repli du ThinkingBlock
  // quand la réponse commence à arriver (info consommée) et à l'affichage
  // de la durée de réflexion dans l'en-tête replié.
  thinkingStartedAt?: number;
  thinkingDurationMs?: number;
  // Attachment references (uploaded file IDs)
  // `url` (LOT 5) : URL d'affichage EXPLICITE du fichier — les images générées
  // dans le projet (assets/images/) pointent ainsi sur `/api/preview/...`,
  // SANS copie en pièce jointe. Absent → `/api/attachments/<id>/file`.
  attachmentRefs?: { id: string; name: string; category: string; size: number; url?: string }[];
  // LOT 2 : identifiant CLIENT du message utilisateur (UUID généré à l'envoi).
  // Porté par la bulle optimiste ET par sa copie commitée (pi_history le
  // renvoie quand le backend l'a associé à l'entrée de session) : la dédup
  // devient une ÉGALITÉ D'ID, sans fenêtre de temps ni comparaison de contenu.
  // Absent = message antérieur au lot 2 (ou client qui n'en envoie pas) →
  // repli sur l'heuristique historique.
  clientMsgId?: string;
}

export interface ToolCallInfo {
  id: string;
  name: string;
  args: any;
  output: string;
  isError: boolean;
  isStreaming: boolean;
  startTime?: number;
  // Timestamp (ms) de début du tool call — sert au chrono de streaming
  // (ToolCallTimer) et à l'aperçu d'output dépliable dans ChatView.
  startedAt?: number;
  // LOT 1 : timestamp (ms) de fin (tool_execution_end) — sert à figer la durée
  // dans les résumés d'outils (en historique, absent → durée omise).
  endedAt?: number;
  // LOT 1 : details du toolResult (diff de l'edit, truncation read/bash…),
  // utilisés par les résumés d'outils (utils/toolSummaries.ts).
  details?: any;
}

// ── Sous-agent (LOT 2) ────────────────────────────────────────────────────
// Décrit une exécution déléguée via le tool `delegate` (harness-orchestrator).
// LOT 1 : le bloc dérivait du toolCall seul (args.function + aperçu
// buildProgressText dans output). LOT 2 : les événements de streaming réels du
// sous-agent (canal WS pi_event, enveloppes {type:"subagent", …}) alimentent
// ce run via le store isolé frontend/src/stores/subagentRuns.ts — jamais le
// tableau `messages` (sinon le fil re-rend à chaque event).

/** Statut d'affichage d'un run (vue synthétique). */
export type SubAgentRunStatus = "running" | "done" | "failed";

/** Statut de fin de vie émis par subagent_end (spec LOT 2a). */
export type SubAgentEndStatus =
  | "success"
  | "error"
  | "timeout-inactivity"
  | "timeout-global"
  | "aborted"
  // LOT 1 (orchestrateur interactif) : arrêt CIBLÉ par l'utilisateur (bouton
  // Stop d'un sous-agent / commande à l'orchestrateur). Les AUTRES runs du
  // projet continuent ; le travail partiel est récupéré.
  | "cancelled";

/**
 * Résumé STRUCTURÉ d'un RAPPORT D'AUTOTEST (customType `buildfarm_result`).
 * Miroir côté UI de `BuildfarmReport` (backend/src/pi/buildfarm.ts), extrait de
 * `details.buildfarm`. `verdict` reste une chaîne (valeur inconnue → affichée brute).
 */
export interface BuildfarmResultInfo {
  /** VERT | ROUGE | ERREUR (ou valeur brute). */
  verdict: string;
  /** Durée du job (secondes). */
  durationS?: number;
  /** Numéro du job (1, 2, …). */
  runNumber?: number;
  /** Snapshot conservé après un rouge, sinon absent. */
  snapshot?: string;
}

/**
 * Résumé STRUCTURÉ d'un résultat de sous-agent réinjecté dans la conversation
 * (customType `subagent_result`). Miroir côté UI de `SubagentResultPayload`
 * (backend/src/pi/harness-result-delivery.ts), extrait de `details.results`.
 * `status` reste une chaîne : le champ traverse la persistance JSON et une
 * valeur inconnue doit s'afficher telle quelle plutôt que disparaître.
 */
export interface SubAgentResultInfo {
  /** Identifiant de la délégation (makeDelegateRunId). */
  delegateRunId: string;
  /** Fonction de routage effective (execute, planning, review…). */
  delegateFunction?: string;
  /** Libellé humain (« Exécution », …). */
  label?: string;
  /** Statut de fin de vie (SubAgentEndStatus, ou valeur brute si inconnu). */
  status: string;
  /** Cause d'arrêt éventuelle (courte). */
  cause?: string;
  /** Message d'erreur éventuel. */
  errorMessage?: string;
  /** Durée effective (ms). */
  durationMs?: number;
  /** Nombre d'actions d'outils. */
  actionCount?: number;
}

/** Action d'outil du sous-agent (live : alimentée par les events tool_*). */
export interface SubAgentAction {
  /** Numéro séquentiel (1..N) — ordre chronologique. */
  seq: number;
  /** Id du tool call du sous-agent (rattache les updates/ends). */
  toolCallId?: string;
  toolName: string;
  /** Résumé court des arguments (chemin, commande, pattern…). */
  argSummary: string;
  /** Résumé final (« 42 lignes », « exit 0 »…) — vide tant que l'outil tourne. */
  summary: string;
  durationMs?: number;
  isError: boolean;
  outputChars?: number;
  truncated?: boolean;
  /** Output courant (live, déjà tronqué côté backend ≤2000 chars). */
  output?: string;
  /** Args bruts (live uniquement — sert au résumé final, non persisté). */
  args?: any;
  startedAt?: number;
  endedAt?: number;
}

/** Message assistant tronqué du sous-agent (subagent message_end). */
export interface SubAgentRunMessage {
  id?: string;
  /** Texte de réponse (≤4000 chars). */
  text?: string;
  /** Réflexion (≤1000 chars). */
  thinking?: string;
  textTruncated?: boolean;
  thinkingTruncated?: boolean;
  usage?: { input: number; output: number; cost: { total: number } };
  timestamp: number;
}

/** Résumé final d'un run (subagent_end / activité persistée). */
export interface SubAgentEndInfo {
  status: SubAgentEndStatus;
  attemptsMade: number;
  durationMs: number;
  actionCount: number;
  eventCount: number;
  thinkingChars: number;
  model: string;
  cause: string | null;
  errorMessage: string | null;
  responsePreview: string;
  droppedEvents: number;
}

export interface SubAgentRun {
  id: string;
  /** Fonction de routage déléguée (planning / execute / review / integrate). */
  function: string;
  /** Libellé humain (« Exécution », …). */
  label: string;
  /** Extrait de la tâche transmise au sous-agent. */
  task: string;
  /** Modèle résolu pour le sous-agent, si connu. */
  modelId?: string;
  /** Statut d'affichage. */
  status: SubAgentRunStatus;
  /** Timestamp de démarrage (live). */
  startedAt?: number;
  /** Timestamp du DERNIER événement streamé (live) — sert à la détection de
   *  blocage par SILENCE (et non par durée). */
  lastEventAt?: number;
  /** Timestamp de fin (live). */
  endedAt?: number;
  isError: boolean;
  /** Tentative en cours (1..2). */
  attempt: number;
  /** Actions d'outils (live, ordre chronologique). */
  actions: SubAgentAction[];
  /** Messages assistant du sous-agent (texte/réflexion tronqués). */
  messages: SubAgentRunMessage[];
  /** Aperçu d'activité courant (dernier output d'outil, live). */
  currentOutput?: string;
  /**
   * LOT 5.1 : le sous-agent attend un SLOT LLM (file du limiteur de concurrence)
   * — événement `subagent_queue` émis par l'extension autour de l'acquisition.
   * Permet à l'UI d'afficher « file LLM » au lieu de laisser croire à tort que
   * le run travaille (ou qu'il est bloqué) pendant l'attente de slot.
   */
  queued?: boolean;
  /** Résumé final (subagent_end) — absent tant que le run tourne. */
  end?: SubAgentEndInfo;
  /** Run reconstruit depuis une entrée persistée subagent_activity (historique). */
  archived?: boolean;
  /** Tool call `delegate` rattaché (résolu par le store, absent = orphelin). */
  toolCallId?: string;
  /**
   * ÉTANCHÉITÉ inter-projets : projet auquel CE run appartient (UUID), porté
   * par l'enveloppe (backend LOT 2a) ou assigné à l'enregistrement (runs
   * archivés). Le store n'expose jamais un run à une conversation d'un autre
   * projet : sans ce champ, le mur des sous-agents simultanés et les orphelins
   * mélangeaient les runs de projets émettant en parallèle.
   */
  projectId?: string;
}

// ── Providers ─────────────────────────────────────────

export type ProviderType = "ollama" | "openai-compatible" | "openai-responses" | "anthropic" | "google";

export interface ProviderConfig {
  id: string;
  name: string;           // custom display name
  type: ProviderType;
  baseUrl: string;
  /**
   * ⚠️ Jamais renvoyée par l'API : `toPublicProvider()` (backend) retire la clé
   * et expose seulement `hasApiKey`. Champ conservé pour le payload d'écriture.
   */
  apiKey?: string;
  /** Une clé est-elle enregistrée côté serveur ? (seule information exposée) */
  hasApiKey?: boolean;
  /** Nombre max d'appels LLM simultanés vers ce provider (défaut 3). */
  maxConcurrentCalls?: number;
  discoveredModels?: DiscoveredModel[];
  connectionStatus?: "ok" | "error" | "untested";
  connectionError?: string;
  lastTestedAt?: string;
}

export interface DiscoveredModel {
  id: string;
  name: string;
  size?: number;
  quantization?: string;
  family?: string;
  /** Detected from provider API – takes precedence over heuristics */
  contextWindow?: number;
  /** Plafond de tokens en sortie déclaré par le provider (`max_completion_tokens`). */
  maxTokens?: number;
  reasoning?: boolean;
  vision?: boolean;
  /** Niveaux de réflexion supportés / défaut (Ollama /api/show → objet `thinking`). */
  reasoningLevels?: string[];
  reasoningDefault?: string;
}

export const PROVIDER_PRESETS: Record<ProviderType, {
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  description: string;
}> = {
  ollama: {
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresApiKey: false,
    description: "Local/self-hosted Ollama server",
  },
  "openai-compatible": {
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    description: "OpenAI-compatible API (DeepSeek, Groq, etc.)",
  },
  // API « Responses » : même hôte, contrat HTTP différent (`POST /responses`).
  // Miroir du preset backend (l'`apiType` SDK n'est écrit que côté serveur).
  "openai-responses": {
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    description: "OpenAI Responses API (POST /responses, e.g. Switchy)",
  },
  anthropic: {
    defaultBaseUrl: "https://api.anthropic.com",
    requiresApiKey: true,
    description: "Anthropic Claude API",
  },
  google: {
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresApiKey: true,
    description: "Google Gemini API",
  },
};

// ── Model Library ─────────────────────────────────────

export type AgentMode = "code" | "harness";

export interface RegisteredModel {
  id: string;                  // unique internal ID
  providerId: string;          // references ProviderConfig.id
  modelId: string;             // the model's id on the provider
  name: string;                // display name
  isDefault: boolean;          // default model for modes without a specific model
  reasoning: boolean;
  vision: boolean;             // supports image/vision input (inféré — voir overrides)
  audio?: boolean;             // supports audio input (inféré)
  contextWindow: number;       // tokens
  maxTokens: number;           // max output tokens
  thinkingLevel?: string;      // absent = « défaut » (niveau de réflexion du mode)

  // Overrides manuels (UI) : prime sur la détection "auto"
  visionOverride?: "auto" | "yes" | "no";
  audioOverride?: "auto" | "yes" | "no";
  reasoningOverride?: "auto" | "yes" | "no";
  // Niveaux de réflexion supportés / défaut (Ollama /api/show → objet `thinking`)
  reasoningLevels?: string[];
  reasoningDefault?: string;
}

/** Capacité résolue : override manuel d'abord, champ inféré sinon. */
export function resolveModelCapability(
  m: RegisteredModel,
  cap: "vision" | "audio" | "reasoning"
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
    return m.reasoning === true;
  }
  return false;
}

export interface ModeConfig {
  modelId: string | null;     // RegisteredModel.id to use for this mode (null = default)
}

/**
 * Champs ADDITIFS (optionnels) de `getSessionInfo()` / de l'événement
 * `session_update` (backend : `backend/src/pi/session.ts`, `getSessionInfo`) :
 * l'état de RÉSOLUTION du modèle de la session.
 *
 * `modelResolved: false` ⇒ le modèle de la session n'est pas utilisable
 * (absent, fournisseur sentinelle `unknown`, ou retiré de la bibliothèque) :
 * l'interface doit le DIRE (`StatusBar` : « Modèle introuvable — choisir un
 * modèle ») au lieu d'afficher un nom opaque ou rien. `modelError` porte
 * l'explication lisible fournie par le backend.
 */
export interface SessionModelResolution {
  modelResolved?: boolean;
  modelError?: string;
}

// ── Harness types ────────────────────────────────────

export interface HarnessAgentConfig {
  role: string;
  description: string;          // what this agent specializes in
  modelId: string | null;
  enabled: boolean;
  systemPrompt?: string;
  tools?: string[];
}

export interface HarnessConfig {
  agents: HarnessAgentConfig[];
  synthesize: boolean;
  agentTimeout?: number;       // per-agent timeout in seconds (default: 300)
  maxTasks?: number;           // safety limit (default: 20)
}

// ── Routing types (R6) ─────────────────────────────────
// Alignés sur backend/src/pi/routing-types.ts. Le routage remplace
// la liste d'experts HARNESS par 4 catégories configurables.

export type RoutingFunction = "planning" | "execute" | "review" | "integrate";

export type TaskCategory = "trivial" | "standard" | "complex" | "review";

/**
 * Niveau de réflexion (reasoning effort) — aligné sur le type EXACT
 * `ThinkingLevel` du SDK pi-coding-agent 0.87.1
 * (`@earendil-works/pi-agent-core`).
 */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const THINKING_LEVELS: readonly ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * Niveaux de réflexion PROPOSABLES dans les sélecteurs pour un modèle donné.
 *
 * Source de vérité : les niveaux DÉCLARÉS par le provider (Ollama /api/show →
 * `thinking.values`, persistés en `reasoningLevels`). On n'expose pas de niveau
 * « inventé » (minimal/medium/xhigh) auquel le provider donnerait un sens
 * arbitraire. Le défaut du provider est toujours proposé.
 *
 * ⚠️ « off » (désactivée) est TOUJOURS proposé pour un modèle raisonneur, MÊME
 * quand le provider ne le déclare pas : mesuré sur Ollama Cloud `/v1/chat/…` ET
 * DeepSeek, `reasoning_effort: "none"` coupe réellement la réflexion sans
 * provoquer de 400. Ne pas l'exposer retirait à l'utilisateur le seul moyen
 * d'éteindre la réflexion (DeepSeek déclare `[low, high, max]`, sans « off »).
 *
 * Information INCONNUE (`reasoningLevels` absent) → TOUS les niveaux : on conserve
 * le comportement historique pour ne rien casser.
 */
export function thinkingLevelsForModel(m: RegisteredModel): readonly ThinkingLevel[] {
  const declared = Array.isArray(m.reasoningLevels)
    ? m.reasoningLevels.map(l => String(l).trim().toLowerCase())
    : [];
  if (declared.length === 0) return THINKING_LEVELS;
  const allowed = new Set(declared);
  const known = THINKING_LEVELS.filter(l => allowed.has(l));
  // Niveaux déclarés tous inconnus du SDK → repli historique sur tous les niveaux
  // (on ne réduit pas la liste à « off » sur une donnée non comprise).
  if (known.length === 0) return THINKING_LEVELS;
  // Un modèle raisonneur accepte toujours l'extinction « none » (mesuré) ; un
  // modèle non-raisonneur n'a de toute façon que « off ». Dans les deux cas,
  // « off » reste proposable.
  const allowOff = m.reasoning !== false;
  const levels = THINKING_LEVELS.filter(l => known.includes(l) || (allowOff && l === "off"));
  // Défaut du provider : l'inclure s'il est un niveau SDK valide et absent de la
  // liste déclarée (le provider le documente légitimement via `thinking.default`).
  const def = typeof m.reasoningDefault === "string" ? (m.reasoningDefault.trim().toLowerCase() as ThinkingLevel) : ("" as ThinkingLevel);
  if (def && (THINKING_LEVELS as readonly string[]).includes(def) && !levels.includes(def)) {
    return [...levels, def];
  }
  return levels.length > 0 ? levels : THINKING_LEVELS;
}

/**
 * Ramène un niveau de réflexion enregistré sur `null` (« défaut » du mode) s'il
 * n'est plus PROPOSÉ par le modèle — ex. le provider ne le déclare plus après une
 * mise à jour. Évite qu'un sélecteur affiche un niveau fantôme (ou envoie une
 * valeur non supportée) et aligne l'UI sur les niveaux réellement acceptés.
 */
export function clampThinkingLevel(
  level: string | null | undefined,
  levels: readonly ThinkingLevel[],
): ThinkingLevel | null {
  if (!level) return null;
  return (levels as readonly string[]).includes(level) ? (level as ThinkingLevel) : null;
}

export interface CategoryConfig {
  modelId: string | null;
  /** Absent/undefined = « défaut » : niveau de réflexion du MODE conservé. */
  thinkingLevel?: ThinkingLevel;
}

export interface RoutingConfig {
  /** Active/désactive le routage (false = mode basic sans triage). */
  enabled: boolean;
  trivial: CategoryConfig;
  standard: CategoryConfig;
  complex: CategoryConfig;
  review: CategoryConfig;
  /** riskScore >= ce seuil force la catégorie review. */
  reviewRiskThreshold: number;
  /** Confiance minimale pour accepter une décision (sinon repli standard/execute). */
  confidenceThreshold: number;
  /**
   * Confiance minimale du classifieur `system-one` (défaut 0.35).
   * ⚠️ Seuil SÉPARÉ de `confidenceThreshold` (chat) : la confiance d'un `choice`
   * à 4 options plafonne bas ; le seuil de risque protège indépendamment.
   * Absent = défaut (configs antérieures à ce champ).
   */
  systemOneConfidenceThreshold?: number;
  /** Modèle cheap optionnel pour le classifieur LLM de type `chat` (null = off). */
  classifierModelId: string | null;
  /**
   * Type de classifieur de triage :
   *   - `chat` : appel chat classique (modèle `classifierModelId`) qui doit
   *     répondre un JSON `{category,riskScore,confidence}` ;
   *   - `system-one` : API de DÉCISION native (`systemOneModelId`) — le modèle
   *     renvoie une décision typée (choix + probabilité + confiance), sans
   *     générer de texte.
   * Absent = `chat` (rétro-compatibilité).
   */
  classifierType?: ClassifierType;
  /**
   * Modèle (id de la bibliothèque) du classifieur `system-one` (ex. `clef` chez
   * Ollama Cloud, directement ou via Switchy). `null`/absent = désactivé.
   * ⚠️ Champ DISTINCT de `classifierModelId`. 
   */
  systemOneModelId?: string | null;
}

/** Types de classifieur de triage admis. */
export type ClassifierType = "chat" | "system-one";

/** Seuil de confiance par défaut du classifieur `system-one` (cf. backend). */
export const DEFAULT_SYSTEM_ONE_CONFIDENCE_THRESHOLD = 0.35;

export const DEFAULT_ROUTING_CONFIG: RoutingConfig = {
  enabled: true,
  trivial: { modelId: null },
  standard: { modelId: null },
  complex: { modelId: null },
  review: { modelId: null },
  reviewRiskThreshold: 0.5,
  confidenceThreshold: 0.6,
  systemOneConfidenceThreshold: DEFAULT_SYSTEM_ONE_CONFIDENCE_THRESHOLD,
  classifierModelId: null,
  classifierType: "chat",
  systemOneModelId: null,
};

export interface ProjectModeConfig {
  code: ModeConfig;
  harness: ModeConfig & { enabled: boolean; config: HarnessConfig; routing?: RoutingConfig };
}

/**
 * État EFFECTIF du routage d'un projet — les TROIS conditions que le moteur
 * applique réellement (`isRoutingActive` + garde de mode `harness`) :
 *   - `configEnabled` : `harness.routing.enabled` du projet ;
 *   - `globalEnabled` : kill switch serveur `ROUTING_ENABLED` ;
 *   - mode effectif `harness`.
 * `active` est la conjonction des trois, calculée par le backend
 * (`GET /api/model-library/projects/:id/mode` → `routingState`) : l'interface
 * ne la recalcule pas, elle l'affiche.
 */
export interface RoutingState {
  configEnabled: boolean;
  globalEnabled: boolean;
  activeMode: AgentMode;
  active: boolean;
  /** Routage coupé par la configuration du SERVEUR (l'utilisateur n'y peut rien). */
  blockedByServerConfig: boolean;
}

/** Réponse de `GET /api/model-library/projects/:id/mode`. */
export interface ProjectModeState extends ProjectModeConfig {
  activeMode?: AgentMode;
  routingState?: RoutingState;
}

/**
 * Indication du PLAFOND DE SORTIE d'un modèle — miroir EXACT de la réponse de
 * `GET /api/model-library/output-cap`. Le calcul est fait par le SERVEUR
 * (`backend/src/pi/output-cap.ts#indicationPlafond`, la formule du clamp par
 * requête) : le frontend ne la réimplémente jamais (source unique).
 */
export interface OutputCapIndication {
  /** Fenêtre de contexte du modèle (`null` = inconnue → aucun plafond). */
  fenetre: number | null;
  /** Marge retirée de la fenêtre (`null` si la fenêtre est inconnue). */
  marge: number | null;
  /** Origine de la marge : réglage global ou calcul automatique. */
  margeSource: "auto" | "reglee" | null;
  /** Plafond = `fenêtre − marge` (entrée vide), jamais < 1. */
  plafond: number | null;
  /** Maximum EFFECTIF = `min(valeur saisie, plafond)`. */
  sortieEffective: number | null;
  /** Vrai quand la valeur saisie est abaissée par le plafond. */
  plafonne: boolean;
}

export interface ModelLibrary {
  models: RegisteredModel[];
  defaultModelId: string | null;
  commitModelId: string | null;
  visionModelId: string | null;     // model for image analysis fallback
  audioModelId: string | null;      // model for audio transcription
  librarianModelId: string | null;   // model for librarian doc synthesis
  projectModes: Record<string, ProjectModeConfig>;  // projectId → mode config
}

// ── Layout ─────────────────────────────────────────────

export type LayoutType =
  | "single"
  | "horizontal-2" | "vertical-2"
  | "horizontal-3" | "vertical-3"
  | "top-2-bottom-1" | "top-1-bottom-2"
  | "left-2-right-1" | "left-1-right-2";

export type PanelId = "pi" | "terminal" | "files" | "skills";

export interface LayoutConfig {
  layout2: "horizontal-2" | "vertical-2";
  layout3: LayoutType & ("horizontal-3" | "vertical-3" | "top-2-bottom-1" | "top-1-bottom-2" | "left-2-right-1" | "left-1-right-2");
  slotOrder: PanelId[];               // ["pi", "terminal", "files", "skills"] — order of panels in slots
  sizes: Record<string, number[]>;    // per-layout-type sizes (e.g. { "horizontal-2": [0.6,0.4] })
}

// Clés i18n des libellés LONGS des panneaux (sélecteur de slot de
// LayoutRenderer + onglet Disposition des réglages). Les libellés eux-mêmes
// vivent dans fr.ts / en.ts sous `panels.labels.*` : une constante partagée ne
// peut pas être traduite (pas d'accès au `t()` courant) → on partage les CLÉS.
export const PANEL_LABEL_KEYS: Record<PanelId, string> = {
  pi: "panels.labels.pi",
  terminal: "panels.labels.terminal",
  files: "panels.labels.files",
  skills: "panels.labels.skills",
};

// ── Design Tool Types ──────────────────────────────────────
export interface DesignTypography {
  fontFamily: string;
  headings: Record<string, { fontSize: string; fontWeight: string; lineHeight: string }>;
  body: { fontSize: string; fontWeight: string; lineHeight: string };
}

export interface DesignSystem {
  colors: Record<string, string>;
  typography: DesignTypography;
  spacing: number[];
  borderRadius: string;
  shadows: string[];
  tokens: DesignToken[];
}

export interface DesignToken {
  name: string;
  value: string;
  category: "color" | "font" | "spacing" | "border-radius" | "shadow";
  type?: string;
}

export interface DesignComponent {
  id: string;
  name: string;
  html: string;
  css?: string;
  tailwindClasses?: string[];
  thumbnail?: string;
  metadata: {
    version: number;
    createdAt: string;
    updatedAt: string;
  };
}

export interface DesignPage {
  id: string;
  name: string;
  html: string;
  css?: string;
  thumbnail?: string;
}

export interface DesignProject {
  id: string;
  name: string;
  projectId?: string;
  createdAt: string;
  updatedAt: string;
  designSystem: DesignSystem | null;
  components: DesignComponent[];
  pages: DesignPage[];
}

export const DEFAULT_LAYOUT_CONFIG: LayoutConfig = {
  layout2: "horizontal-2",
  layout3: "horizontal-3",
  slotOrder: ["pi", "terminal", "files", "skills"],
  sizes: {},
};