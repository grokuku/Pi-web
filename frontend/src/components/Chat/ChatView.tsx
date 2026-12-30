import { useState, useRef, useEffect, useLayoutEffect, useCallback, memo, useMemo, useDeferredValue, type RefObject } from "react";
import { HolafIcon } from "../icons/HolafIcon";
import { MarkdownContent } from "../Markdown/markdown";
import type { PiEvent, ToolCallInfo, Attachment, DisplayMessage, AssistantBlock, Activity } from "../../types";
import { PiLogo } from "../common/PiLogo";
import { ModalDialog } from "../common/ModalDialog";
import { NewChatConfirmModal } from "../Modals/NewChatConfirmModal";
import { ThinkingBlock } from "./ThinkingBlock";
import { ChatStatusLine } from "./ChatStatusLine";
import { CollapsibleBlock, CollapseProvider, useCollapsible } from "./CollapsibleBlock";
import { ProviderErrorCard, RetriedSuccessNote } from "./ProviderErrorCard";
import { RetryBanner } from "./RetryBanner";
import { SubAgentBlock } from "./SubAgentBlock";
import { ParallelSubAgents } from "./ParallelSubAgents";
import { ToolCallTimer } from "./ToolCallTimer";
import { buildToolSummaryFromCall, formatToolDuration, type UnavailableToolKind, type ToolSummaryLabels } from "../../utils/toolSummaries";
import { countContentLines, extractSubagentResults, firstResultHeading, isSubagentResultFailed, resultBodyForMarkdown, subagentStatusLabelKey } from "../../utils/subagent-result";
import { buildfarmVerdictLabelKey, extractBuildfarmResult, isBuildfarmResultFailed } from "../../utils/buildfarm-result";
import { readDisplayDetailExpanded, writeDisplayDetailExpanded, subscribeDisplayDetail } from "../../utils/display-detail";
import { attachmentLabelParts, buildUserMessageText } from "../../utils/attachment-message";
import { useTranslation } from "../../i18n";
import { pushOverlay, popOverlay, isTopOverlay } from "../../hooks/useOverlayStack";
import { useIsMobile } from "../../hooks/useMediaQuery";
// Briques holaf-lib — copies pinnées dans vendor/holaf.
//  - HolafViewport (v0.1.3) : zoom/pan/fit de l'image plein écran ;
//  - HolafLightbox (v0.2.0) : visionneuse d'image du fil (machine à états de
//    vue, garde de rendu périmé, clavier, délégation zoom/pan au viewport).
import { HolafViewport } from "../../vendor/holaf/holaf-viewport.js";
import { HolafLightbox } from "../../vendor/holaf/holaf-lightbox.js";
import type { HolafLightboxHandle } from "../../vendor/holaf/holaf-lightbox.js";
import { toast } from "../../utils/holaf-toast";
import { getPreviewMode, openImagePopup } from "../../utils/preview-mode";
import type { Project } from "../../types";
import { useChatHistory, convertHistoryToDisplayMessages } from "../../hooks/useChatHistory";
import { applyPiEvent, appendMessageDedup, findPendingUserMessages, mergeHistoryWithPending, prependHistoryBatch, isSnapshotOlderThanLocalUser, mergeSnapshotWithLocalInFlight, PENDING_WINDOW_SKEW_MS } from "../../utils/pi-events";
import { routeSubagentEnvelope, resetSubagentRuns, insertDatedRuns, delegateAnchorTimestamp, useDatedDetachedRuns, useConcurrentWallAnchor, useHasActiveSubAgentRun, SubAgentControlsProvider, type SubagentEnvelope } from "../../stores/subagentRuns";
import { DatedSubAgentBlock } from "./SubAgentBlock";
import { DaySeparator } from "./DaySeparator";
import { withDaySeparators } from "../../utils/day-separator";
import { groupToolCalls, indexToolCallGroups } from "../../utils/tool-call-groups";
import { loadChatCache, saveChatCache } from "../../utils/chat-local-cache";
import { resolveScrollAction } from "../../utils/chat-scroll";
import { promptMessageType, clientTimeZone, newClientMsgId } from "../../utils/session-sync";
import { buildProviderErrorRun, groupProviderFailures } from "../../utils/llm-errors";
import { retryStateFromEvent, type RetryBannerState } from "../../utils/retry-banner";
import { buildRetrySendArgs } from "../../utils/retry-message";

// ── (perf) Throttle de valeur (re-parse markdown) ────────────────────────
// Retarde la propagation d'une valeur qui change très souvent (contenu
// markdown du message en streaming) : le re-parse ReactMarkdown n'a lieu qu'au
// plus toutes les `delay` ms. setTimeout + cleanup (pas de fuite de timer).
function useThrottledValue<T>(value: T, delay = 45): T {
  const [throttled, setThrottled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setThrottled(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return throttled;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// Construit la source d'une image utilisateur : URL serveur si attachmentId,
// sinon data URL à partir du base64 legacy.
function getImageSrc(img: NonNullable<DisplayMessage["images"]>[number]): string {
  if (img.attachmentId) return `/api/attachments/${img.attachmentId}/file`;
  if (img.data) {
    return img.data.startsWith("data:")
      ? img.data
      : `data:${img.mimeType || "image/png"};base64,${img.data}`;
  }
  return "";
}

// Convertit un Blob en base64 brut (sans préfixe `data:...;base64,`).
// Utilisé pour envoyer l'image directement au modèle courant (vision dans le
// contexte) au lieu de passer par une transcription via analyze_file.
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.split(",")[1] || "");
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// ── File helpers (unchanged) ──
const TEXT_MIME_TYPES = new Set([
  "text/plain", "text/csv", "text/markdown", "text/html", "text/css",
  "text/xml", "text/yaml", "text/x-yaml", "application/json",
  "application/xml", "application/yaml", "application/x-yaml",
  "application/javascript", "application/typescript", "application/x-shellscript",
]);
const CODE_EXTENSIONS: Record<string, string> = {
  js: "javascript", ts: "typescript", tsx: "typescript", jsx: "javascript",
  py: "python", rb: "ruby", rs: "rust", go: "go", java: "java",
  kt: "kotlin", swift: "swift", c: "c", cpp: "cpp", h: "c",
  hpp: "cpp", cs: "csharp", php: "php", sh: "bash", bash: "bash",
  zsh: "bash", sql: "sql", r: "r", scala: "scala", vim: "vim",
  dockerfile: "dockerfile", yaml: "yaml", yml: "yaml",
  json: "json", xml: "xml", html: "html", css: "css", scss: "scss",
  less: "less", md: "markdown", txt: "text", log: "text",
  env: "text", gitignore: "text", dockerignore: "text",
  toml: "toml", ini: "ini", cfg: "ini", conf: "nginx",
};
function categorizeFile(mimeType: string, fileName: string): Attachment["category"] {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType === "application/pdf" || fileName.toLowerCase().endsWith(".pdf")) return "pdf";
  if (mimeType.startsWith("text/") || TEXT_MIME_TYPES.has(mimeType)) return "text";
  const ext = fileName.split(".").pop()?.toLowerCase() || "";
  if (CODE_EXTENSIONS[ext]) return "text";
  return "binary";
}
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function getFileExtensionIcon(category: Attachment["category"], fileName: string) {
  switch (category) { case "image": return <HolafIcon name="image" size={14} />; case "text": return <HolafIcon name="file-text" size={14} />; case "audio": return <HolafIcon name="alert-triangle" size={14} />; case "binary": return <HolafIcon name="file" size={14} />; }
}

interface Props {
  // Lot B : retourne true si le message a été envoyé, false s'il a été mis en
  // file d'attente (hors connexion) ou refusé — voir hooks/useWebSocket.ts.
  send: (msg: any) => boolean;
  on: (type: string, cb: (msg: any) => void) => () => void;
  activeProject: Project | null;
  isStreaming: boolean;
  streamingStalled?: boolean;
  session: any;
  projectId: string;
  activeMode?: string;
  // Activité fine du run principal (App.tsx : routage/réflexion/outil/
  // génération) — affichée par la ligne d'état du composer.
  activity?: Activity | null;
  // Lot B : état connexion WS + taille de la file d'attente d'envoi,
  // pour la bannière « connexion perdue » en haut des messages.
  connected: boolean;
  pendingMessages: number;
  onQuit?: () => void;
}

// ── (perf) Events de finalisation ─────────────────────────────────────
// Seuls ces events déclenchent une écriture immédiate du store chatHistory
// dans le handler pi_event : pendant le streaming (message_start, *_delta,
// toolcall_*, tool_execution_*), on n'écrit plus le store à chaque chunk.
// Les remplacements pi_history sont écrits par l'effet pi_history dédié.
const FINALIZE_EVENT_TYPES = new Set<string>(["message_end", "session_reloaded"]);

// ── Bannière « connexion perdue » (Lot B — visibilité déconnexion WS) ──────
// Discrète et persistante : affichée en haut de la zone de messages tant que
// le WebSocket est déconnecté (reconnexion automatique en arrière-plan).
// Style calqué sur la bannière d'erreur existante mais en ton warning/info.
// Mentionne le nombre de messages en attente dans la file d'envoi le cas échéant.
const WsOfflineBanner = memo(function WsOfflineBanner({ pendingMessages }: { pendingMessages: number }) {
  const { t } = useTranslation();
  return (
    <div className="sticky top-0 z-20 flex items-center gap-2 px-4 py-1.5 mb-2 text-xs text-hacker-warn bg-hacker-bg/95 backdrop-blur-sm border border-hacker-warn/30 rounded-sm">
      <span className="w-1.5 h-1.5 rounded-full bg-hacker-warn animate-pulse shrink-0" />
      <span className="truncate">
        {t('chat.wsOffline')}
        {pendingMessages > 0 && (
          <span className="text-hacker-text-dim"> · {t('chat.wsPendingMessages', pendingMessages)}</span>
        )}
      </span>
    </div>
  );
});

// ── Bannière « affichage depuis un cache local » (filet de secours 6210d1c) ─
// Le fallback localStorage peut fournir un contenu qui n'est PAS la vérité
// backend (snapshot tronqué à 200 messages, figé à la dernière session). Tant
// qu'aucun pi_history n'a été appliqué pour le projet, un bandeau discret le
// signale — il disparaît dès la première resync backend.
const LocalCacheBanner = memo(function LocalCacheBanner() {
  const { t } = useTranslation();
  return (
    <div className="sticky top-0 z-20 flex items-center gap-2 px-4 py-1.5 mb-2 text-xs text-hacker-text-dim bg-hacker-bg/95 backdrop-blur-sm border border-hacker-border rounded-sm">
      <span className="w-1.5 h-1.5 rounded-full bg-hacker-text-dim animate-pulse shrink-0" />
      <span className="truncate">{t('chat.localCache')}</span>
    </div>
  );
});

// Cache local inutilisable (stockage indisponible ou écriture refusée) : les
// écritures suivantes sont désactivées pour éviter des exceptions répétées.
// Le bandeau est HONNÊTE : le fil n'est PAS perdu (au rechargement il est
// relu depuis le serveur, seule source de vérité) — seul l'affichage immédiat
// au montage est dégradé.
const LocalCacheWriteFailedBanner = memo(function LocalCacheWriteFailedBanner() {
  const { t } = useTranslation();
  return (
    <div role="status" className="shrink-0 mx-4 mb-2 px-3 py-1.5 text-xs text-hacker-warn bg-hacker-bg/95 border border-hacker-warn/30 rounded-sm">
      {t('chat.localCacheWriteFailed')}
    </div>
  );
});

// ── Ajustement 2 : feedback « Historique resynchronisé » ──────────────────
// Après une coupure WS (ou un changement d'état backend), la resync renvoie
// l'historique COMPLET (buildFullUiHistory — cas réel : 2228 messages bruts /
// 644 groupes affichables) qui remplace le chat d'un coup, sans explication :
// l'utilisateur a cru à un bug et a aborté (incident « chat figé puis
// rattrapage massif »). Un pi_history massif arrivant dans la fenêtre qui
// suit une RECONNEXION affiche donc un toast discret. Le chargement initial
// (montage / activation de projet → pi_history_request de activateProject)
// reste silencieux : un historique complet y est NORMAL.
// ── (fix trou d'historique) Péremption d'un message local resté `_streaming` ─
// Un message assistant n'est `_streaming` que le temps de SA génération (le SDK
// le commite à `message_end`) : une poignée de secondes, quelques minutes au
// pire pour un très long bloc de texte. Passé ce délai, le `message_end` a été
// manqué (coupure WS) et le drapeau est orphelin — il ne doit plus figer
// l'affichage sur un instantané ancien (bug du 2026-12-17 : 07:10 → 18:50).
const STALE_STREAMING_MS = 300_000;       // 5 min
const RESYNC_FEEDBACK_WINDOW_MS = 10_000; // pi_history de resync attendu < 1 s après le _ws_reconnect
const RESYNC_MASSIVE_MIN = 100;           // seuil « massif en soi » : > 100 messages affichables reçus
const RESYNC_MASSIVE_DELTA = 50;          // seuil « rattrapage » : > 50 de plus que l'affiché actuel
const RESYNC_TOAST_DURATION_MS = 4500;

// ── ② ÉTANCHÉITÉ inter-projets : état VIVANT du fil d'un projet ──────────
// `messages` / `messagesRef` est un SLOT UNIQUE : le tableau qu'il porte
// appartient à un seul projet (`owner`). L'état vivant ne peut donc servir de
// base pour un `pid` que s'il est le projet AFFICHÉ **et** que son
// propriétaire est bien ce `pid` ; sinon la seule source sûre est le store du
// projet visé (`chatHistory.getMessagesFor(pid)`).
// Sans cette vérification, un `pi_history(B)` — ou un `pi_event(B)` — reçu
// pendant la bascule de projet partait du tableau de A et y ré-attachait la
// bulle en vol et le `_streaming` de A, puis les écrivait dans B.
export function liveThreadFor(
  pid: string,
  currentProjectId: string,
  liveMessages: DisplayMessage[],
  liveOwner: string | null,
  storedMessages: DisplayMessage[],
): DisplayMessage[] {
  return pid === currentProjectId && liveOwner === pid ? liveMessages : storedMessages;
}

export function ChatView({ send, on, activeProject, isStreaming, streamingStalled, session, projectId, activeMode, connected, pendingMessages, onQuit, activity = null }: Props) {
  const { t } = useTranslation();
  // `t` est recréé à chaque rendu du fournisseur d'i18n : la visionneuse le lit
  // par référence pour ne PAS recréer la brique (et recharger l'image) quand
  // seul le rendu du chat change.
  const tRef = useRef(t);
  tRef.current = t;

  // ── State ──
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  // ── Réglage « détail d'affichage déplié par défaut » (LOT 1) ──
  // Renommé depuis thinkDefaultExpanded (pi-web-thinking-expand →
  // pi-web-display-detail, migration one-shot dans utils/display-detail).
  // Pilote le repli de TOUS les blocs de détail (réflexion, sorties d'outils,
  // sous-agent) via CollapseProvider — y compris les blocs DÉJÀ MONTÉS.
  const [displayDetailExpanded, setDisplayDetailExpanded] = useState(() => readDisplayDetailExpanded());
  // Synchronisation SettingsModal → chat : le modal écrit via
  // writeDisplayDetailExpanded (localStorage + notification) → on suit ici.
  // (Ctrl+T passe par le même canal : write notifie, setState fait doublon
  // sans effet — React baille si la valeur est identique.)
  useEffect(() => subscribeDisplayDetail(setDisplayDetailExpanded), []);
  const [viewerFile, setViewerFile] = useState<{ type: "image"; src: string; name?: string } | { type: "text"; content: string; name?: string; language?: string } | null>(null);
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(null);
  const [error, setError] = useState("");
  // (C4) Bandeau « Nouvelle tentative n/N » pendant les reprises automatiques
  // du SDK : état dérivé des événements auto_retry_start/auto_retry_end (ref
  // miroir pour évaluer dans le handler pi_event sans dépendance React).
  const [retryState, setRetryState] = useState<RetryBannerState | null>(null);
  const retryStateRef = useRef<RetryBannerState | null>(null);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [confirmNewChat, setConfirmNewChat] = useState(false);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatContainerRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const messagesWrapperRef = useRef<HTMLDivElement | null>(null);
  const currentAssistantIdRef = useRef<string | null>(null);
  const messagesRef = useRef<DisplayMessage[]>([]);
  // ── ② ÉTANCHÉITÉ INTER-PROJETS : PROPRIÉTAIRE du contenu du fil affiché ──
  // `messages` / `messagesRef` est un SLOT UNIQUE : le tableau qu'il porte
  // appartient à UN seul projet. Cette ref dit LEQUEL, et elle est posée EN
  // MÊME TEMPS que le contenu (bascule de projet, pi_history, restauration du
  // cache). Les handlers qui ont besoin de l'état VIVANT d'un projet ne lisent
  // donc `messagesRef.current` que si `messagesOwnerRef.current === pid` ;
  // sinon ils repartent du store du bon projet (`chatHistory.getMessagesFor`).
  // Sans elle : un `pi_history(B)` reçu entre le commit qui affiche B et
  // l'échange du fil lisait le tableau de A comme « état vivant de B » et y
  // ré-attachait la bulle en vol + le `_streaming` de A → poison durable
  // (setMessages + saveMessagesFor + cache de B).
  const messagesOwnerRef = useRef<string | null>(projectId);
  // BUG-21 fix: flag pour ignorer le pi_history qui arrive après un /new ou /clear
  const justClearedRef = useRef(false);
  // Horodate du /clear ou /new : le pi_history n'est avalé que s'il arrive
  // dans la fenêtre qui suit la commande. Avant ce fix, le flag restait vrai
  // pour toujours quand aucun pi_history ne suivait la commande (le backend ne
  // en push PAS après /clear//new, et un pi_history vide sortait avant le
  // reset du flag) → la PROCHAINE resync légitime (reconnexion WS, changement
  // de projet) était avalée elle aussi : l'historique affiché restait
  // tronqué/périmé jusqu'à un reload complet (« les récents manquent »).
  const clearedAtRef = useRef(0);
  // (③ étanchéité) PROJET du /new ou /clear : la fenêtre d'ignorance du
  // pi_history ne vaut que pour CE projet (avant, le premier pi_history de
  // n'importe quel projet — y compris un projet qu'on venait d'ouvrir — était
  // avalé pendant les 10 s qui suivaient une commande lancée ailleurs).
  const clearedProjectRef = useRef<string | null>(null);
  // Ajustement 2 : horodate de la dernière reconnexion WS (_ws_reconnect — émis
  // par useWebSocket à CHAQUE reconnexion, JAMAIS à la première connexion).
  // Un pi_history arrivant dans RESYNC_FEEDBACK_WINDOW_MS après ce signal est
  // une resync post-coupure → éligible au toast « Historique resynchronisé »
  // s'il est massif. Le chargement initial / l'activation de projet (hors
  // fenêtre) restent silencieux.
  const lastWsReconnectAtRef = useRef(0);
  // Ajustement 2 : anti-doublon du toast de resync (pi_start rejoué de la file
  // + pi_history_request renvoyé par App peuvent provoquer deux pi_history
  // rapprochés dans la même fenêtre de reconnexion).
  const lastResyncToastAtRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatHistory = useChatHistory(projectId);
  // Travail délégué EN COURS (tool `delegate`) : source honnête quand la
  // session principale est MUETTE (bloquée sur l'appel delegate, aucun texte /
  // réflexion) ou pas en streaming (batch harness). Snapshot STABLE : les
  // events LIVE des sous-agents ne re-rendent pas le fil.
  const subAgentActive = useHasActiveSubAgentRun(projectId);

  // ── Chargement par lots (fix de fond « messages récents manquants ») ──
  // Le backend n'envoie plus l'historique COMPLET dans pi_history (un payload
  // de 10 Mo / 2321 messages faisait flapper le WS → historique perdu en
  // route) mais les N derniers messages + un curseur :
  //   { from: index du 1er message envoyé dans la liste complète,
  //     total, hasMore }
  // serverHistoryMeta suit ce curseur pour que « charger les antérieurs »
  // puisse demander le lot précédent (pi_history_page) au bon endroit.
  // null = historique complet reçu (ancien format sans métadonnées) → pas de
  // pagination serveur nécessaire, comportement legacy inchangé.
  const [serverHistoryMeta, setServerHistoryMeta] = useState<{ from: number; total: number; hasMore: boolean } | null>(null);
  const serverHistoryMetaRef = useRef<{ from: number; total: number; hasMore: boolean } | null>(null);
  // Lot serveur en cours de chargement (anti double-clic + feedback bouton).
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadingEarlierRef = useRef(false);
  // Timeout de sécurité : si la réponse ne vient jamais (replay file perdu),
  // le bouton est réarmé pour permettre une nouvelle tentative.
  const loadingEarlierTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Signal d'arrivée d'un lot (séquentiel) + flag « all » du dernier lot :
  // consommé par GroupedMessages pour étendre sa fenêtre visible APRÈS le
  // préfixage (sinon le lot fraîchement chargé resterait masqué au-dessus du
  // viewport). Séquentiel : un remount (changement de projet) part de la seq
  // courante, sans re-déclencher les anciens lots.
  const [serverBatch, setServerBatch] = useState<{ seq: number; all: boolean }>({ seq: 0, all: false });
  const armLoadingTimer = useCallback(() => {
    if (loadingEarlierTimerRef.current) clearTimeout(loadingEarlierTimerRef.current);
    loadingEarlierTimerRef.current = setTimeout(() => {
      loadingEarlierRef.current = false;
      setLoadingEarlier(false);
    }, 15_000);
  }, []);
  // Filet de secours « needsHistory » (régression 6210d1c) : projets pour
  // lesquels un pi_history NON VIDE a été appliqué depuis le chargement de la
  // page. Le premier prompt d'un projet absent de cet ensemble porte le
  // marqueur needsHistory → le backend renvoie l'historique (fenêtre serveur,
  // plafonnée au lot initial). Le cache
  // localStorage NE compte PAS (snapshot tronqué, pas la vérité backend).
  const historyReceivedRef = useRef<Set<string>>(new Set());
  // Bandeau « affichage depuis un cache local » : vrai tant que l'affichage
  // courant vient du fallback localStorage sans confirmation backend.
  const [localCacheOnly, setLocalCacheOnly] = useState(false);
  const [localCacheWriteFailed, setLocalCacheWriteFailed] = useState(false);
  const localCacheDisabledRef = useRef(false);
  // Séquençage des restaurations depuis le cache local (lecture asynchrone) :
  // seule la dernière demande pour le projet affiché peut s'appliquer.
  const cacheRestoreSeqRef = useRef(0);
  // Éviction d'autres fils notifiée UNE fois (jamais de purge silencieuse ni
  // de spam de toasts).
  const cacheEvictionNotifiedRef = useRef(false);

  // Écriture du snapshot local du fil (asynchrone, jamais d'exception).
  // Traduction HONNÊTE du résultat :
  //  - le cache est un simple confort d'affichage ; le backend étant la source
  //    de vérité, un échec d'écriture ne perd AUCUN message ;
  //  - « unavailable »/« error » → un bandeau unique + arrêt des tentatives ;
  //  - éviction d'AUTRES fils pour tenir dans le budget global → toast (jamais
  //    de purge silencieuse des données d'un autre projet) ;
  //  - « too-large » → silence (fil trop gros : la resync serveur s'en charge).
  const writeThreadCache = useCallback(async (pid: string, msgs: DisplayMessage[]) => {
    const res = await saveChatCache(pid, msgs);
    if (res.status === "unavailable" || res.status === "error") {
      localCacheDisabledRef.current = true;
      setLocalCacheWriteFailed(true);
      return;
    }
    if (res.evicted.length > 0 && !cacheEvictionNotifiedRef.current) {
      cacheEvictionNotifiedRef.current = true;
      toast(t("chat.localCacheEvicted", res.evicted.length), "info", 6000);
    }
  }, [t]);

  const hasContent = messages.length > 0;
  const prevProjectIdRef = useRef(projectId);
  // ── ① ÉTANCHÉITÉ INTER-PROJETS : projet AFFICHÉ à cet instant ──
  // Mis à jour PENDANT le render (donc avant tout effet) : c'est la seule
  // vérité disponible pour les écritures DIFFÉRÉES (debounce 500 ms) et pour
  // les handlers d'événements dont la fermeture peut être en retard d'un render
  // sur le nouveau projet (un handler abonné pour A peut recevoir un frame
  // entre le commit qui affiche B et le ré-abonnement des effets).
  // Avant, ces chemins comparaient au `projectId` de la fermeture : un frame de
  // A traité après le passage à B était `pid === projectId` → écrit / affiché
  // dans B (puis le debounce 500 ms recopiait le fil de A dans le cache de B).
  const currentProjectIdRef = useRef(projectId);
  currentProjectIdRef.current = projectId;

  // ── ① Miroir SYNCHRONE du fil dans `messagesRef` ──
  // Posé dans la phase de COMMIT (useLayoutEffect) : aucune tâche — donc
  // aucune frame WebSocket — ne peut s'exécuter entre le render et cette
  // écriture. Déclaré AVANT l'effet de bascule pour s'exécuter avant lui sur un
  // changement de projet : à cet instant `messages` porte encore le fil du
  // projet QUITTÉ, ce que la bascule lit pour le sauvegarder sous sa clé.
  useLayoutEffect(() => { messagesRef.current = messages; }, [messages]);

  // ── Project switching ──
  // ⚠️ ① ÉTANCHÉITÉ : la bascule du fil est un `useLayoutEffect` (et non un
  // `useEffect`). Un `useEffect` s'exécute APRÈS le paint, dans une tâche
  // ULTÉRIEURE : entre le commit qui affiche le projet B et cet effet,
  // `currentProjectIdRef` valait déjà B alors que `messagesRef` portait encore
  // le fil de A (fenêtre d'un rendu). Une frame WS traitée dans cette fenêtre
  // (pi_history de B, pi_event de B) travaillait alors sur le fil de A. Le
  // `useLayoutEffect` s'exécute SYNCHRONEMENT à la fin du commit : aucune frame
  // WS ne peut s'intercaler entre « le projet affiché devient B » et « le fil
  // devient celui de B ».
  useLayoutEffect(() => {
    // (C4) Le bandeau de reprise est propre au run du projet affiché : on le
    // retire au changement de projet (les événements d'un autre projet ne
    // doivent jamais laisser un bandeau orphelin).
    retryStateRef.current = null;
    setRetryState(null);
    // (④ nettoyage) La confirmation « /new : effacer la conversation ? » est
    // propre au projet où elle a été demandée : elle ne reste pas ouverte
    // après un changement de projet.
    setConfirmNewChat(false);
    // (③ étanchéité) La fenêtre « pi_history à ignorer après /new ou /clear »
    // est propre au projet où la commande a été lancée : elle est refermée au
    // changement de projet (sinon le premier pi_history du projet qu'on ouvre
    // dans les 10 s était écarté, et son fil restait périmé).
    justClearedRef.current = false;
    clearedAtRef.current = 0;
    clearedProjectRef.current = null;
    const prevId = prevProjectIdRef.current;
    if (prevId && prevId !== projectId) {
      // (② étanchéité) Instantané FIGÉ du fil affiché, écrit sous la clé du
      // projet QUITTÉ (`prevId`, pas le `projectId` du render) : la bascule de
      // l'état `messages` vers le projet suivant a lieu APRÈS (setMessages
      // ci-dessous), donc ce que porte `messagesRef` à cet instant est bien le
      // fil de `prevId`. Le garde `prevId !== projectId` ci-dessus interdit
      // d'écrire le fil d'un projet sous la clé de l'autre.
      const leaving = messagesRef.current;
      chatHistory.saveMessagesFor(leaving, prevId);
      // Snapshot du fil QUITTÉ : écrit AVANT de vider le ref (sinon un
      // changement de projet rapide — avant le debounce de 500 ms — laissait
      // le fil précédent sans cache).
      void writeThreadCache(prevId, leaving);
      // Also persist assistantId for the project we're leaving
      chatHistory.setAssistantIdFor(prevId, currentAssistantIdRef.current);
      // LOT 2b (étanchéité) : on purge les runs TERMINÉS du projet QUITTÉ (les
      // archivés reviendront par la resync pi_history) mais on PRÉSERVE ses runs
      // encore actifs (le projet peut continuer à déléguer en arrière-plan —
      // à son retour, l'utilisateur retrouve son sous-agent en cours). Les runs
      // des autres projets ne sont jamais touchés : le store est scopé par
      // projectId et chaque conversation n'expose que SES sous-agents.
      resetSubagentRuns(prevId);
    }
    prevProjectIdRef.current = projectId;

    // Restore from chatHistory store (now kept up-to-date by pi_event routing)
    const stored = chatHistory.getMessages();
    if (stored.length > 0) {
      // Une restauration asynchrone encore en vol est invalidée : la mémoire du
      // hook est la vérité vivante du fil.
      cacheRestoreSeqRef.current += 1;
      // (② étanchéité) Le contenu affiché et son PROPRIÉTAIRE sont posés
      // ENSEMBLE : `messagesRef` ne porte jamais le fil d'un autre projet que
      // `messagesOwnerRef`.
      messagesOwnerRef.current = projectId;
      messagesRef.current = stored;
      setMessages(stored);
      // Contenu tenu à jour par les events/pi_history backend : vérité vivante.
      setLocalCacheOnly(false);
      // Restore the assistantId for in-progress streaming reconciliation
      currentAssistantIdRef.current = chatHistory.getAssistantIdFor(projectId);
    } else {
      // Fallback : cache local (IndexedDB, repli localStorage) pour les
      // sessions qui précèdent le correctif de routage, et pour peindre le fil
      // sans attendre le tour réseau de la resync backend.
      // Garde d'ancienneté (24 h) : un snapshot plus vieux ne doit JAMAIS être
      // présenté comme l'état courant → chat vide, la resync backend fera foi.
      // LECTURE ASYNCHRONE : elle ne s'applique que si, entre-temps, aucune
      // autre source (events live, pi_history) n'a rempli le fil — sinon on
      // écraserait la vérité backend par un snapshot périmé.
      // (②) Bascule vers un fil VIDE : il appartient désormais à CE projet.
      messagesOwnerRef.current = projectId;
      messagesRef.current = [];
      setMessages([]);
      setLocalCacheOnly(false);
      const requestedProject = projectId;
      cacheRestoreSeqRef.current += 1;
      const seq = cacheRestoreSeqRef.current;
      void loadChatCache(requestedProject).then((snap) => {
        // Un changement de projet (ou une seconde restauration) a eu lieu depuis.
        if (seq !== cacheRestoreSeqRef.current) return;
        if (!snap) return;
        if (historyReceivedRef.current.has(requestedProject)) return;
        if (messagesRef.current.length > 0) return;
        if (!snap.fresh) {
          console.log(`[Chat] Cache local de ${requestedProject} périmé (${snap.ageMs === Infinity ? "sans horodatage" : Math.round(snap.ageMs / 3_600_000) + " h"}) — ignoré, en attente de resync backend`);
          return;
        }
        chatHistory.saveMessages(snap.messages);
        // (②) Propriétaire + miroir posés avec le contenu restauré.
        messagesOwnerRef.current = requestedProject;
        messagesRef.current = snap.messages;
        setMessages(snap.messages);
        // Contenu issu du CACHE (pas du backend) : bandeau discret jusqu'à
        // la première resync pi_history.
        setLocalCacheOnly(true);
      }).catch(() => { /* cache indisponible : le backend fera foi */ });
      currentAssistantIdRef.current = null;
    }
    setError("");
    // Chargement par lots : le curseur serveur est propre au projet — réinit.
    // La resync pi_history déclenchée à l'activation du projet re-pose un
    // curseur frais, aligné sur la liste rechargée.
    setServerHistoryMeta(null);
    serverHistoryMetaRef.current = null;
    setLoadingEarlier(false);
    loadingEarlierRef.current = false;
  }, [projectId]);

  // Instant ref sync (cheap) — les deux refs miroir restantes sont des effets
  // PASSIFS : elles ne portent pas de contenu de fil (aucun risque de
  // contamination inter-projets).
  useEffect(() => { serverHistoryMetaRef.current = serverHistoryMeta; }, [serverHistoryMeta]);
  useEffect(() => { loadingEarlierRef.current = loadingEarlier; }, [loadingEarlier]);

  // Debounced persistence — l'écriture du cache est ASYNCHRONE (IndexedDB) :
  // elle ne bloque plus le thread principal pendant le streaming, et le
  // plafonnement se compte en OCTETS (plafond global + éviction LRU des autres
  // fils), plus en nombre de messages.
  //
  // ⚠️ ① ÉTANCHÉITÉ : le timer est armé POUR le projet affiché à CE render
  // (`pid`) avec l'instantané `messages` de CE render, et l'écriture n'a lieu
  // que si ce projet est TOUJOURS celui qui est affiché quand le timer se
  // déclenche. Avant : le timer écrivait `messagesRef.current` (état VIVANT,
  // qui peut déjà appartenir au projet suivant) sous le `projectId` du render →
  // un changement de projet dans la fenêtre de 500 ms recopiait le fil de A dans
  // la case de B (store + cache).
  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const pid = projectId;
    const snapshot = messages;
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      if (!pid || currentProjectIdRef.current !== pid) return;
      chatHistory.saveMessagesFor(snapshot, pid);
      if (!localCacheDisabledRef.current) void writeThreadCache(pid, snapshot);
    }, 500);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [messages, projectId]);

  // ── Ajustement 2 : toast « Historique resynchronisé : N messages » ───────
  // Appelé aux points où un pi_history est réellement APPLIQUÉ au projet
  // actif (seul cas où le chat visible change). Décision = contexte ET
  // massivité :
  //  1. dans la fenêtre qui suit une reconnexion WS (_ws_reconnect) — c'est
  //     ce qui distingue la resync post-coupure du chargement initial (la
  //     première connexion n'émet pas _ws_reconnect) et du changement de
  //     projet (pi_history_request de activateProject, hors fenêtre) ;
  //  2. massivité : historique reçu > RESYNC_MASSIVE_MIN messages affichables,
  //     OU apporte > RESYNC_MASSIVE_DELTA de plus que l'affiché (store local
  //     vide/tronqué — le « rattrapage massif » de l'incident) ;
  //  3. anti-doublon : un seul toast par fenêtre de resync.
  // Compte affiché = nombre de messages/groupes DisplayMessage (les tool
  // results sont foldés), c'est ce que l'utilisateur voit à l'écran.
  const notifyHistoryResync = useCallback((before: number, after: number) => {
    const now = Date.now();
    if (lastWsReconnectAtRef.current === 0 ||
        now - lastWsReconnectAtRef.current >= RESYNC_FEEDBACK_WINDOW_MS) return;
    if (after <= RESYNC_MASSIVE_MIN && after - before <= RESYNC_MASSIVE_DELTA) return;
    if (now - lastResyncToastAtRef.current < RESYNC_FEEDBACK_WINDOW_MS) return;
    lastResyncToastAtRef.current = now;
    toast(t("chat.historyResynced", after), "info", RESYNC_TOAST_DURATION_MS);
  }, [t]);

  // ── History restoration ──
  // pi_history is the backend's full state sync. Route to the correct
  // project's store, not just the active one, so that switching project
  // shows the latest state even after a session reload.
  //
  // ⚠️  CRITICAL: pi_history does NOT include the in-progress streaming message
  // (Pi SDK commits messages only on message_end). Overwriting the store
  // with pi_history while streaming is active would corrupt the streaming
  // state and break assistantId tracking. Preserve _streaming messages UNLESS
  // the backend has more finalized data (agent finished during disconnect).
  useEffect(() => {
    const unsub = on("pi_history", (msg: any) => {
      const pid = msg.projectId;
      if (!pid || !msg.messages || !Array.isArray(msg.messages)) return;
      // Historique VIDE : ce n'est PAS « rien à dire », c'est une VÉRITÉ du
      // backend (« ce projet n'a aucun message » — sendPiHistory est appelé
      // aussi pour une session vierge). Traité plus bas : le cache local ne
      // doit plus gagner contre elle (purge des entrées polluées).
      const historyEmpty = msg.messages.length === 0;
      // BUG-21 fix: ignorer le pi_history qui arrive juste après un /new ou /clear
      // (fenêtre de 10 s : au-delà, c'est une resync légitime — reconnect,
      // changement de projet — qui ne doit PAS être avalée, sinon l'UI reste
      // bloquée sur un état périmé et les derniers messages disparaissent).
      if (justClearedRef.current) {
        // (③ étanchéité) Le /new ou /clear ne concerne QUE son projet : un
        // pi_history d'un AUTRE projet n'est jamais écarté (avant, le premier
        // pi_history de n'importe quel projet dans les 10 s était jeté).
        const clearedPid = clearedProjectRef.current;
        if (clearedPid !== null && clearedPid !== pid) {
          console.warn(`[history] pi_history pour ${pid} : fenêtre /new//clear encore ouverte pour ${clearedPid} — non concerné, appliqué`);
        } else {
          if (Date.now() - clearedAtRef.current < 10_000) {
            // (fix silence) Une resync ÉCARTÉE n'est jamais silencieuse.
            console.warn(`[history] resync ignorée pour ${pid}: pi_history reçu ${Date.now() - clearedAtRef.current} ms après un /new ou /clear (fenêtre de 10 s) — ${msg.messages.length} message(s)`);
            justClearedRef.current = false;
            clearedAtRef.current = 0;
            clearedProjectRef.current = null;
            return;
          }
          // Resync tardive (> 10 s après le clear) : c'est un vrai état backend,
          // on l'applique et on nettoie le flag.
          justClearedRef.current = false;
          clearedAtRef.current = 0;
          clearedProjectRef.current = null;
        }
      }

      // État de RÉFÉRENCE pour la préservation des messages en vol.
      // PROJET AFFICHÉ : l'état VIVANT (`messagesRef`) est la seule source
      // fiable — le store `useChatHistory` n'est écrit qu'après un debounce de
      // 500 ms (et aux finalisations), donc en RETARD pendant un stream. Le
      // lire ici donnait `pending = []` alors que la bulle optimiste était bien
      // affichée → `setMessages(mergedDisplay)` écrasait le fil (pi_history est
      // émis ~2 ms après pi_prompt, AVANT le commit du message).
      // PROJET NON AFFICHÉ : le store est la seule source (pas de state React).
      // (① étanchéité) le projet AFFICHÉ est lu dans la ref synchrone, pas dans
      // la fermeture de l'effet : un pi_history pour A traité juste après le
      // passage à B ne doit pas écrire le fil de A dans l'affichage de B.
      const existing = liveThreadFor(
        pid,
        currentProjectIdRef.current,
        messagesRef.current,
        messagesOwnerRef.current,
        chatHistory.getMessagesFor(pid),
      );
      // (③ étanchéité) Les `_streaming` candidats au ré-attachement sont pris
      // UNIQUEMENT dans `existing`, c'est-à-dire le fil du BON projet (état
      // vivant s'il est affiché ET que le slot lui appartient, sinon son store) :
      // un `_streaming` d'un autre projet ne peut plus être ré-attaché ici.
      const streamingMsgs = existing.filter(m => m._streaming);

      // needsHistory (filet de secours, régression 6210d1c) : un pi_history
      // appliqué (ou au moins reçu non avalé — VIDE compris : le backend a
      // répondu, il ne faut pas le re-solliciter) marque le projet comme
      // « historique reçu » → les prompts suivants ne porteront plus le
      // marqueur : l'historique n'est renvoyé par le backend qu'UNE fois.
      // Effet de bord voulu : la restauration asynchrone du cache local teste
      // ce Set → un pi_history VIDE arrivé avant la lecture du cache empêche
      // le snapshot local de s'afficher (et de se ré-écrire).
      historyReceivedRef.current.add(pid);

      // Chargement par lots : mémoriser le curseur serveur joint au payload
      // (from/total/hasMore). Absent → historique complet (ancien format ou
      // session courte) : pas de pagination serveur nécessaire (null).
      // Posé ICI (pi_history APPLIQUÉ ou au moins reçu non avalé) — la liste
      // locale devient la fenêtre [from, from+messages.length[ de la liste
      // complète backend.
      const applyHistoryWindowMeta = (m: any) => {
        // Réservé au projet AFFICHÉ : la méta est l'état du chat courant (les
        // projets en arrière-plan re-synchroniseront leur curseur à l'activation
        // via pi_history_request).
        if (pid !== currentProjectIdRef.current) return;
        const meta =
          typeof m.from === "number" && typeof m.total === "number"
            ? { from: m.from, total: m.total, hasMore: !!m.hasMore }
            : null;
        setServerHistoryMeta(meta);
        serverHistoryMetaRef.current = meta;
      };

      // ── Historique VIDE : le cache local ne gagne plus (purge du poison) ──
      // Incident 2026-12-22 : un fil d'un AUTRE projet, resté dans le cache
      // local (écrit avant le correctif de routage), s'affichait encore — et
      // ne s'expirait jamais, la garde de 24 h se recalculant sur le message le
      // plus récent (donc « frais » dès qu'on écrit). Ici le backend affirme
      // qu'il n'y a AUCUN message : on jette l'affichage local et on
      // SUPPRIME l'entrée de cache (saveChatCache(pid, []) retire
      // l'enregistrement).
      // ⚠️ On ne tue pas un message LÉGITIME en vol :
      //   - bulle user non confirmée : mêmes bornes que la resync normale
      //     (findPendingUserMessages avec un historique vide → 15 s de fenêtre
      //     courte, `clientMsgId` exigé au-delà, 5 min d'âge maximum) ;
      //   - `_streaming` encore VIVANT (< STALE_STREAMING_MS) : en cours de
      //     stream, le SDK ne l'a pas encore commité (donc absent de
      //     l'historique, vide compris). Un `_streaming` PÉRIMÉ (message_end
      //     manqué) n'est PAS conservé : le backend dit qu'il n'a rien.
      if (historyEmpty) {
        const nowTs = Date.now();
        const keptPending = findPendingUserMessages(existing, [], nowTs, undefined, { windowFrom: 0 });
        const liveStreaming = streamingMsgs.filter((s) => {
          const ts = typeof s.timestamp === "number" && Number.isFinite(s.timestamp) ? s.timestamp : null;
          return ts !== null && nowTs - ts <= STALE_STREAMING_MS;
        });
        const keptEmpty = [...mergeHistoryWithPending([], keptPending), ...liveStreaming];
        chatHistory.saveMessagesFor(keptEmpty, pid);
        // kept=[] → suppression de l'entrée ; sinon remplacement par le seul
        // contenu légitime (le poison ne survit pas à l'écriture).
        if (!localCacheDisabledRef.current) void writeThreadCache(pid, keptEmpty);
        if (pid === currentProjectIdRef.current) {
          // (②) contenu + propriétaire + miroir posés ensemble.
          messagesOwnerRef.current = pid;
          messagesRef.current = keptEmpty;
          setMessages(keptEmpty);
          setLocalCacheOnly(false);
          if (streamingMsgs.length > 0) {
            const lastStreaming = [...liveStreaming].reverse().find((m) => m.role === "assistant");
            currentAssistantIdRef.current = lastStreaming ? lastStreaming.id : null;
            chatHistory.setAssistantIdFor(pid, currentAssistantIdRef.current);
          }
        }
        if (existing.length > 0) {
          // (fix silence) aucune décision d'affichage n'est prise en cachette.
          console.warn(`[history] pi_history VIDE pour ${pid} : ${existing.length} message(s) affiché(s) écarté(s) (cache local périmé / autre projet), ${keptEmpty.length} conservé(s) en vol`);
        }
        applyHistoryWindowMeta(msg);
        return;
      }

      // ── (fix trou d'historique) L'historique reçu est TOUJOURS appliqué ──
      // Avant : dès qu'un message local portait `_streaming`, on n'appliquait le
      // snapshot QUE s'il était strictement plus long que la liste locale
      // (`if (display.length > nonStreamingCount)`) et on `return`ait sinon —
      // une resynchronisation jetée EN SILENCE. Un `_streaming` orphelin
      // (`message_end` manqué pendant une coupure WS) + une liste locale ≥ à la
      // fenêtre serveur (HISTORY_PAGE_SIZE = 300) ⇒ plus AUCUNE resync
      // appliquée ⇒ fil figé sur un instantané ancien, puis trou à l'écran au
      // message suivant (incident 2026-12-17 : 07:10 → 18:50).
      // Désormais la partie finalisée est toujours remplacée par la vérité
      // backend ; seuls les `_streaming` encore LÉGITIMES sont ré-attachés (et
      // les `_streaming` PÉRIMÉS sont clos, cf. plus bas).
      const display = convertHistoryToDisplayMessages(msg.messages, pid);
      // Préservation des messages user en vol (envoi NON confirmé dans
      // l'historique reçu, quel que soit l'âge — correctif « question
      // disparue », incident Yuki). windowFrom : l'historique reçu peut être
      // une fenêtre (lots antérieurs via pi_history_page).
      const pending = findPendingUserMessages(existing, display, Date.now(), undefined, {
        windowFrom: typeof msg.from === "number" ? msg.from : 0,
      });
      // Fusion idempotente + ordre chronologique (cf. mergeHistoryWithPending).
      const mergedDisplay = mergeHistoryWithPending(display, pending);
      // Filet « instantané plus ancien » : si l'instantané ne contient AUCUN
      // message aussi récent que la dernière bulle user locale en vol, il est
      // plus ancien que ce qui est affiché (cas mesuré : historique construit
      // AVANT le commit du message) → on FUSIONNE (dédup existante) au lieu de
      // remplacer, plutôt que d'effacer la question à l'écran.
      const finalDisplay = isSnapshotOlderThanLocalUser(display, existing)
        ? mergeSnapshotWithLocalInFlight(mergedDisplay, existing)
        : mergedDisplay;

      // ── (fix « récents manquants ») Messages locaux marqués « en streaming » ──
      // Les messages EN COURS ne sont pas dans pi_history (le SDK ne commite
      // qu'à `message_end`) : au lieu de les jeter (l'id en cours était perdu,
      // les deltas suivants ne trouvaient plus leur message → le tour
      // disparaissait de l'écran), on les RÉATTACHE à la fin de l'historique
      // finalisé et on garde l'`assistantId` actif.
      // ⚠️ Un `_streaming` PÉRIMÉ ne doit plus jamais figer l'affichage :
      // critère = le snapshot contient un message POSTÉRIEUR au sien (au-delà de
      // la marge d'horloges client/serveur PENDING_WINDOW_SKEW_MS : la vérité
      // backend a dépassé ce message, il n'est plus la queue du fil) OU il
      // « stream » depuis plus de STALE_STREAMING_MS (5 min) — un `message_end`
      // manqué. Un vrai stream qui vient de démarrer (timestamp ≈ maintenant,
      // snapshot au plus au même instant) reste donc protégé.
      let snapshotLatestTs: number | null = null;
      for (const d of display) {
        const t = d.timestamp;
        if (typeof t === "number" && Number.isFinite(t) && (snapshotLatestTs === null || t > snapshotLatestTs)) {
          snapshotLatestTs = t;
        }
      }
      const nowTs = Date.now();
      const liveStreaming: DisplayMessage[] = [];
      const staleFinished: DisplayMessage[] = [];
      const staleLog: string[] = [];
      for (const s of streamingMsgs) {
        const ts = typeof s.timestamp === "number" && Number.isFinite(s.timestamp) ? s.timestamp : null;
        const exceededBySnapshot =
          ts !== null && snapshotLatestTs !== null && snapshotLatestTs > ts + PENDING_WINDOW_SKEW_MS;
        const tooOld = ts !== null && nowTs - ts > STALE_STREAMING_MS;
        if (!exceededBySnapshot && !tooOld) {
          liveStreaming.push(s);
          continue;
        }
        // Périmé. Si le `message_end` a été manqué pendant la coupure, le
        // message est DÉJÀ finalisé dans l'historique (avec un autre id — id
        // d'entrée ≠ id live) → dédup par contenu (le streamé est un préfixe du
        // finalisé) sur TOUT le snapshot.
        const probe = (s.content || "").trim();
        const alreadyCommitted =
          probe !== "" && display.some(d => d.role === "assistant" && (d.content || "").includes(probe));
        if (alreadyCommitted || probe === "") {
          staleLog.push(`${s.id}(age=${ts === null ? "?" : Math.round((nowTs - ts) / 1000) + "s"},${alreadyCommitted ? "déjà commité" : "vide"})`);
          continue;
        }
        // Contenu non commité : on CLÔT le message (plus de `_streaming`) et on
        // le replace à sa date — il ne bloque plus la resynchronisation.
        staleFinished.push({ ...s, _streaming: false });
      }
      let finalMerged = finalDisplay;
      if (staleFinished.length > 0) {
        // Fusion idempotente + ordre chronologique (cf. mergeHistoryWithPending).
        finalMerged = mergeHistoryWithPending(finalMerged, staleFinished);
      }
      if (liveStreaming.length > 0) finalMerged = [...finalMerged, ...liveStreaming];
      // (fix silence) Toute décision sur des `_streaming` est TRACÉE — plus
      // aucune resynchronisation n'est jetée sans log.
      if (streamingMsgs.length > 0) {
        console.warn(
          `[history] resync ${pid}: ${streamingMsgs.length} message(s) _streaming local — ` +
            `${liveStreaming.length} conservé(s) en cours, ${staleFinished.length} clos (périmé, non commité), ` +
            `${staleLog.length} écarté(s) [${staleLog.join(", ")}] — snapshot: ${display.length} msg, dernier=${snapshotLatestTs ?? "?"}`,
        );
      }
      chatHistory.saveMessagesFor(finalMerged, pid);

      if (pid === currentProjectIdRef.current) {
        // (②) contenu + propriétaire + miroir posés ensemble.
        messagesOwnerRef.current = pid;
        messagesRef.current = finalMerged;
        setMessages(finalMerged);
        // La vérité backend est affichée : le bandeau cache local tombe.
        setLocalCacheOnly(false);
        // Ajustement 2 : feedback si cette resync post-coupure est massive.
        notifyHistoryResync(existing.length, finalMerged.length);
        // L'assistant en cours est le dernier message `_streaming` conservé
        // (null si le stream local était périmé : plus de cible pour les deltas).
        if (streamingMsgs.length > 0) {
          const lastStreaming = [...liveStreaming].reverse().find(m => m.role === "assistant");
          currentAssistantIdRef.current = lastStreaming ? lastStreaming.id : null;
          chatHistory.setAssistantIdFor(pid, currentAssistantIdRef.current);
        }
      }
      applyHistoryWindowMeta(msg);
    });
    return () => unsub();
  }, [on, projectId, notifyHistoryResync]);

  // ── Chargement par lots : lot antérieur (pi_history_page) ─────────────
  // Réponse à une demande « charger les antérieurs » quand la fenêtre locale
  // est épuisée : le lot est PRÉFIXÉ à la liste (helper pur prependHistoryBatch),
  // le curseur avance (from du lot) et le signal seq déclenche l'extension de
  // la fenêtre visible dans GroupedMessages avec ancrage scroll (sinon le lot
  // fraîchement chargé resterait masqué au-dessus du viewport).
  useEffect(() => {
    const unsub = on("pi_history_page", (msg: any) => {
      const pid = msg.projectId;
      if (!pid || !Array.isArray(msg.messages)) return;
      // Réservé au projet AFFICHÉ (seul lui a pu demander un lot). Une réponse
      // arrivant après un changement de projet est ignorée : appliquer son
      // curseur au nouveau projet affiché mélangerait deux listes distinctes
      // (la resync à l'activation re-pose un curseur frais de toute façon).
      // (① étanchéité) projet affiché lu dans la ref synchrone.
      // (② étanchéité) et le contenu du slot affiché doit APPARTENIR à ce
      // projet : sinon `prependHistoryBatch(prev, …)` préfixerait le fil d'un
      // autre projet.
      if (pid !== currentProjectIdRef.current || messagesOwnerRef.current !== pid) {
        console.warn(`[history] pi_history_page ignoré : projectId=${pid}, affiché=${currentProjectIdRef.current}, propriétaire du fil=${messagesOwnerRef.current ?? "aucun"}`);
        return;
      }
      // Désarmement du loader + timeout de sécurité.
      if (loadingEarlierTimerRef.current) clearTimeout(loadingEarlierTimerRef.current);
      loadingEarlierRef.current = false;
      setLoadingEarlier(false);
      const batch = convertHistoryToDisplayMessages(msg.messages, pid);
      if (batch.length > 0) {
        setMessages((prev) => prependHistoryBatch(prev, batch));
        // La vérité backend est affichée : le bandeau cache local tombe.
        setLocalCacheOnly(false);
        // Extension de la fenêtre visible pour rendre le lot (avec ancrage).
        setServerBatch((b) => ({ seq: b.seq + 1, all: !!msg.all }));
      }
      // Le curseur avance : le premier message chargé est celui du lot reçu
      // (même sans message actif — un lot vide confirme hasMore=false).
      const meta = {
        from: typeof msg.from === "number" ? msg.from : 0,
        total: typeof msg.total === "number" ? msg.total : 0,
        hasMore: !!msg.hasMore,
      };
      setServerHistoryMeta(meta);
      serverHistoryMetaRef.current = meta;
    });
    return () => {
      unsub();
      // Timeout de sécurité du loader : nettoyé au démontage (pas de fuite).
      if (loadingEarlierTimerRef.current) clearTimeout(loadingEarlierTimerRef.current);
    };
  }, [on, projectId]);

  // ── Chargement par lots : demande du lot antérieur au backend ──────────
  // before = curseur serveur courant (index du 1er message chargé dans la
  // liste complète) ; beforeId = id de ce premier message (résolution robuste
  // côté backend si l'index a glissé). all=true = « Tout afficher » : tout ce
  // qui précède le curseur en un seul lot (payload plus gros, choix explicite).
  const fetchEarlierFromServer = useCallback((all: boolean) => {
    const meta = serverHistoryMetaRef.current;
    if (!meta || !meta.hasMore || !projectId) return;
    if (loadingEarlierRef.current) return; // anti double-clic
    if (messagesOwnerRef.current !== projectId) return; // (②) fil d'un autre projet
    const first = messagesRef.current[0];
    loadingEarlierRef.current = true;
    setLoadingEarlier(true);
    // NB : send renvoie true SEULEMENT en envoi immédiat ; socket fermée →
    // message mis en file (rejoué à la reconnexion) ou refusé (file pleine),
    // les deux renvoyant false. Le timeout de sécurité (15 s) réarme le
    // bouton dans tous les cas ; une réponse qui arrive plus tard est appliquée
    // normalement (dédup par id).
    send({
      type: "pi_history_page",
      projectId,
      before: meta.from,
      beforeId: first?.id,
      all,
    });
    armLoadingTimer();
  }, [send, projectId, armLoadingTimer]);

  // ── (sécurité #5) Abonnement WS par projet ────────────────────────────
  // Le serveur ne route les events pi_event QUE vers les sockets abonnés au
  // projet concerné (Set<projectId> par socket). On s'abonne donc au projet
  // actif : à l'ouverture (via la file d'attente si la socket n'est pas encore
  // ouverte), à chaque changement de projet, et à chaque reconnexion
  // (_ws_reconnect).
  //
  // ⚠️ ① ÉTANCHÉITÉ : on se DÉSABONNE du projet QUITTÉ (cleanup de l'effet).
  // Avant, la socket restait abonnée à TOUS les projets visités (le backend
  // gère pourtant `unsubscribe`, index.ts) : l'étanchéité ne tenait plus qu'aux
  // gardes `currentProjectIdRef` côté client, et le serveur continuait à
  // pousser les events d'un projet dont ce client n'affichait plus rien. Le
  // cleanup s'exécute AVANT l'effet du nouveau projet → ordre garanti
  // unsubscribe(quitté) puis subscribe(nouveau). Conséquence assumée : le fil
  // d'un projet quitté n'est plus mis à jour en arrière-plan ; à son retour, la
  // resync pi_history (répondue par le backend sur CE socket, sans abonnement)
  // rétablit l'état, puis l'abonnement reprend le flux live.
  useEffect(() => {
    if (!projectId) return;
    send({ type: "subscribe", projectId });
    return () => {
      send({ type: "unsubscribe", projectId });
    };
  }, [projectId, send]);

  useEffect(() => {
    const unsub = on("_ws_reconnect", () => {
      // Ajustement 2 : noter la reconnexion — le pi_history de resync qui suit
      // (pi_history_request renvoyé par App) devient alors éligible au toast
      // « Historique resynchronisé » s'il est massif. La première connexion
      // n'émet pas _ws_reconnect : le chargement initial reste silencieux.
      lastWsReconnectAtRef.current = Date.now();
      if (projectId) send({ type: "subscribe", projectId });
    });
    return () => unsub();
  }, [on, projectId, send]);

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey; const shift = e.shiftKey;
      const tag = (e.target as HTMLElement).tagName;
      const inInput = tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT";
      // LOT 1 : Ctrl+T bascule le réglage « détail d'affichage » (blocs de
      // détail : réflexion, sorties d'outils, sous-agent). NE PAS toucher
      // Shift+Tab (niveau de raisonnement envoyé au LLM, réglage séparé).
      if (mod && e.key === "t" && !shift) { e.preventDefault(); setDisplayDetailExpanded(p => { const next = !p; writeDisplayDetailExpanded(next); return next; }); return; }
      if (shift && e.key === "Tab" && !mod && !inInput) {
        e.preventDefault();
        fetch("/api/settings/thinking").then(r => r.json()).then(data => {
          const levels = ["off","minimal","low","medium","high"];
          const idx = levels.indexOf(data.level||"medium");
          const next = levels[(idx+1)%levels.length];
          setThinkingLevel(next);
          // Retour visuel du changement de niveau : toast GLOBAL (réglage
          // applicatif) plutôt que la bannière inline historique dans le flux
          // du chat — 1500 ms, cohérent avec l'ancien timeout.
          toast(`THINKING: ${next.toUpperCase()}`, "info", 1500);
          fetch("/api/settings/thinking", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({level:next}) });
        }).catch(()=>{});
        return;
      }
      // Visionneuse d'image : les touches de ZOOM (+ / - / 0) sont déléguées à
      // la brique HolafLightbox — uniquement quand la visionneuse est au sommet
      // de la pile d'overlays (sinon un modal plus récent a la priorité).
      if (isTopOverlay(viewerTokenRef.current)) {
        const lb = viewerLightboxRef.current;
        if (lb && lb.handleKey(e)) return;
      }
      // Lot B : la visionneuse ne réagit à Échap que si elle est au sommet de
      // la pile d'overlays (voir hooks/useOverlayStack.ts) — sinon un autre
      // modal plus récent doit être fermé en priorité.
      if (e.key === "Escape") {
        if (isTopOverlay(viewerTokenRef.current)) setViewerFile(null);
        return;
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  // ── Lot B : la visionneuse de pièces jointes est un overlay à part entière ──
  // Elle s'enregistre dans la pile centralisée pendant son ouverture : le
  // handler global de App.tsx consulte cette pile pour ne PAS envoyer pi_abort
  // tant qu'elle est affichée (priorité au modal).
  const viewerTokenRef = useRef<symbol | null>(null);
  // ── Plein écran natif du viewer d'images ──
  const viewerContainerRef = useRef<HTMLDivElement | null>(null);
  // ── Visionneuse d'image : brique HolafLightbox (holaf-lib v0.2.0) ──
  const viewerImageWrapRef = useRef<HTMLDivElement | null>(null);
  const viewerLightboxRef = useRef<HolafLightboxHandle | null>(null);
  const viewerVpRef = useRef<ReturnType<typeof HolafViewport.create> | null>(null);
  const [viewerZoom, setViewerZoom] = useState(100);
  // Mobile (<768px) : la brique est souris-only (pas de touch/pinch) → on
  // désactive le drag pour ne pas casser le défilement tactile natif.
  const isMobile = useIsMobile();
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else viewerContainerRef.current?.requestFullscreen?.().catch(() => {});
  }, []);
  // Fermeture du viewer : sortir du fullscreen natif si encore actif.
  useEffect(() => {
    if (!viewerFile && document.fullscreenElement === viewerContainerRef.current) document.exitFullscreen().catch(() => {});
  }, [viewerFile]);
  useEffect(() => {
    if (!viewerFile) return;
    const token = pushOverlay();
    viewerTokenRef.current = token;
    return () => {
      popOverlay(token);
      if (viewerTokenRef.current === token) viewerTokenRef.current = null;
    };
  }, [viewerFile]);

  // ── Visionneuse d'image : la brique HolafLightbox ──
  // Ce que la BRIQUE porte : le rendu du média (renderMedia + AbortSignal +
  // garde de rendu périmé), la machine à états de vue, le clavier de zoom
  // (`handleKey`) et la délégation zoom/pan à HolafViewport (instance créée
  // par vue, restituée via `onViewport`).
  // Ce que l'HÔTE garde : sa modale (en-tête, badge de zoom, fit, +/-, plein
  // écran natif), les pièces jointes TEXTE et la pile d'overlays (Échap n'est
  // PAS délégué : `shouldHandleKey` ne laisse passer que les touches de zoom).
  useEffect(() => {
    if (!viewerFile || viewerFile.type !== "image") return;
    const container = viewerImageWrapRef.current;
    if (!container) return;
    const alt = viewerFile.name || tRef.current("viewer.image");
    setViewerZoom(100);

    const lb = HolafLightbox.create({
      // Conteneur FOURNI par l'hôte : la brique pilote sa visibilité et y rend
      // le média. `display: block` conserve exactement la mise en page d'avant.
      views: { zoom: { container, display: "block" } },
      getId: (item) => (item as { src: string }).src,
      urlFor: (item) => (item as { src: string }).src,
      viewport: HolafViewport,
      viewportOptions: (_mode, _container, element) => ({
        content: element,
        dragTarget: element,
        wheel: true,
        doubleClickZoom: true,
        drag: !isMobile,
        dragButton: 0,
        onChange: (vp: { getScale: () => number }) =>
          setViewerZoom(Math.round(vp.getScale() * 100)),
      }),
      // Clavier : seules les touches de ZOOM sont déléguées à la brique (Échap
      // et les flèches restent à Pi-Web : pile d'overlays, pas de galerie ici).
      shouldHandleKey: (e) =>
        ["+", "=", "Add", "-", "_", "Subtract", "0"].includes(e.key),
      renderMedia: ({ container: surface, item, onReady, signal }) => {
        const img = document.createElement("img");
        img.className = "max-w-full max-h-full object-contain mx-auto";
        img.style.userSelect = "none";
        img.draggable = false;
        img.alt = alt;
        const ready = () => {
          if (signal?.aborted) return; // rendu périmé : la brique l'ignore aussi
          onReady({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
        };
        img.addEventListener("load", ready);
        // Échec de chargement : on signale « prêt » à vide (comme le renderer
        // par défaut de la brique) pour ne jamais laisser la vue en attente.
        img.addEventListener("error", ready);
        img.src = (item as { src: string }).src;
        surface.appendChild(img);
        // Image déjà en cache : `load` ne repartira pas → on signale tout de suite.
        if (img.complete && img.naturalWidth > 0) ready();
        return {
          el: img,
          destroy: () => {
            img.removeEventListener("load", ready);
            img.removeEventListener("error", ready);
            if (img.parentNode) img.parentNode.removeChild(img);
          },
        };
      },
      onViewport: (_mode, instance, element) => {
        const vp = instance as unknown as ReturnType<typeof HolafViewport.create> | null;
        viewerVpRef.current = vp;
        const img = element as HTMLImageElement | null;
        // Image déjà chargée quand le viewport est créé : on lui donne sa taille
        // (sinon le `fit` partirait d'une taille inconnue).
        if (vp && img && img.naturalWidth > 0) vp.setImageSize(img.naturalWidth, img.naturalHeight);
      },
    });
    viewerLightboxRef.current = lb;
    lb.setItems([{ src: viewerFile.src, name: viewerFile.name }]);
    void lb.openZoom();

    return () => {
      viewerLightboxRef.current = null;
      viewerVpRef.current = null;
      lb.close();
      lb.destroy();
    };
  }, [viewerFile, isMobile]);

  // ── Ouverture d'un fichier depuis le chat (image ou texte) ──
  // En mode popup, les IMAGES s'ouvrent dans une popup PAR image
  // (window.open nommée par hash de la source — la même image réutilise sa
  // fenêtre). Les sources non navigables (data: non convertible) retombent sur
  // la visionneuse modale interne. Le texte garde toujours la modale.
  const handleFileClick = useCallback((f: { type: "image"; src: string; name?: string } | { type: "text"; content: string; name?: string; language?: string }) => {
    if (f.type === "image" && getPreviewMode() === "popup" && openImagePopup(f.src)) return;
    setViewerFile(f);
  }, []);

  // ── Scroll : suivi auto du bas (source de vérité UNIQUE : pinnedToBottomRef) ──
  // La DÉCISION vit dans une fonction pure testable (utils/chat-scroll) ; ce
  // composant ne fait qu'appliquer la décision au DOM (aucune règle métier ici).
  /**
   * Pin SYNCHRONE. `behavior:"instant"` est indispensable : le conteneur porte
   * `.chat-messages { scroll-behavior: smooth }`, et une simple affectation de
   * `scrollTop` hériterait de ce smooth (vérifié : directAssign=0 vs
   * instantBehavior=500 en Chromium headless). L'ancien code croyait l'assignation
   * instantanée — c'était FAUX : l'animation n'atteignait jamais le bas pendant le
   * streaming rapide, d'où le décrochage.
   */
  const scrollToBottomInstant = useCallback(() => {
    const el = chatContainerRef.current;
    if (el) { el.scrollTo({ top: el.scrollHeight, behavior: "instant" }); return; }
    chatEndRef.current?.scrollIntoView(false);
  }, []);
  /** Smooth scroll (user-initiated only) */
  const scrollToBottomSmooth = useCallback(() => {
    const el = chatContainerRef.current;
    if (el) { el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); return; }
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);
  /** Distance courante au bas (px, clampée >= 0). */
  const distanceFromBottom = useCallback((el: HTMLElement) =>
    Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight), []);
  /**
   * Applique la décision de pin sur un ÉVÉNEMENT DE CROISSANCE (hauteur RÉELLE
   * du contenu modifiée, quelle qu'en soit la source) : streaming du texte,
   * blocs d'outils, sous-agents (store isolé + mur de colonnes), dépliages/
   * replis automatiques, images, compactions passent TOUS par une variation de
   * hauteur de la boîte observée.
   */
  const followBottomOnGrowth = useCallback(() => {
    const el = chatContainerRef.current;
    if (!el) return;
    const decision = resolveScrollAction(
      { distanceFromBottom: distanceFromBottom(el), scrollDelta: 0, wasPinned: pinnedToBottomRef.current },
      "growth",
    );
    pinnedToBottomRef.current = decision.pinned;
    if (decision.follow) scrollToBottomInstant();
  }, [distanceFromBottom, scrollToBottomInstant]);
  const handleScroll = useCallback(() => {
    const el = chatContainerRef.current; if (!el) return;
    const decision = resolveScrollAction(
      { distanceFromBottom: distanceFromBottom(el), scrollDelta: lastScrollTopRef.current - el.scrollTop, wasPinned: pinnedToBottomRef.current },
      "scroll",
    );
    pinnedToBottomRef.current = decision.pinned;
    lastScrollTopRef.current = el.scrollTop;
    setShowScrollBtn(prev => prev === decision.showButton ? prev : decision.showButton);
    if (decision.clearUnread) setUnreadCount(prev => prev === 0 ? prev : 0);
  }, [distanceFromBottom]);
  const prevMsgCountRef = useRef(messages.length);
  useEffect(() => { if (!pinnedToBottomRef.current && messages.length > prevMsgCountRef.current) setUnreadCount(p => p + messages.length - prevMsgCountRef.current); prevMsgCountRef.current = messages.length; }, [messages.length]);

  // ── Suivi de croissance : on raisonne sur la BOÎTE RÉELLE, pas sur un event ──
  // métier, pour couvrir uniformément toute source de croissance :
  //  - wrapper  : contenu du fil (messages, murs de sous-agents isolés, images…) ;
  //  - container: redimension fenêtre / bouton sticky / bannière WS.
  // ResizeObserver → pin SYNCHRONE (avant le paint, pas de frame perdue).
  // MutationObserver → filet pour les mutations de texte sans variation de boîte.
  // Re-vérification rAF APRÈS observation → couvre les croissances asynchrones
  // tardives (image décodée, coloration syntaxique, repli/dépli animé).
  useEffect(() => {
    const wrapper = messagesWrapperRef.current;
    const container = chatContainerRef.current;
    if (!wrapper || !container) return;
    let recheckRaf: number | null = null;
    const scheduleRecheck = () => {
      if (recheckRaf !== null) return; // throttle to rAF
      recheckRaf = requestAnimationFrame(() => {
        recheckRaf = null;
        followBottomOnGrowth();
      });
    };
    const ro = new ResizeObserver(() => {
      followBottomOnGrowth(); // synchrone : pin avant le paint
      scheduleRecheck();      // + rAF : croissance tardive après le pin
    });
    ro.observe(wrapper);
    ro.observe(container);
    const mo = new MutationObserver(scheduleRecheck);
    mo.observe(wrapper, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      if (recheckRaf !== null) cancelAnimationFrame(recheckRaf);
    };
  }, [hasContent, followBottomOnGrowth]);

  // ── Détection d'un geste UTILISATEUR vers le haut ──
  // Les événements `scroll` sont dispatchés dans les « scroll steps », APRÈS les
  // callbacks ResizeObserver : pendant un streaming, un pin de croissance peut
  // s'intercaler avant que le scroll de l'utilisateur ne soit traité et « voler »
  // le défilement. On décroche donc IMMÉDIATEMENT sur l'intention EXPLICITE
  // (molette, geste tactile, clavier), sans attendre l'événement scroll.
  useEffect(() => {
    const el = chatContainerRef.current;
    if (!el) return;
    const unpin = () => { pinnedToBottomRef.current = false; };
    // Molette vers le haut (deltaY < 0).
    const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) unpin(); };
    // Geste tactile : le contenu suit le doigt, donc descendre le doigt =
    // remonter dans le fil.
    let touchStartY = 0;
    const onTouchStart = (e: TouchEvent) => { touchStartY = e.touches[0]?.clientY ?? 0; };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? touchStartY;
      if (y - touchStartY > 8) unpin(); // doigt vers le bas → fil vers le haut
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // Uniquement hors champ de saisie (sinon on décrocherait le chat en
      // tapant au clavier dans le composer).
      const tgt = e.target as HTMLElement | null;
      const inField = !!tgt && (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.isContentEditable);
      if (!inField && (e.key === "PageUp" || e.key === "Home" || e.key === "ArrowUp")) unpin();
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [hasContent]);

  // ── Pi event handling ──
  // Extracted as a pure function so it can be applied to ANY project's messages,
  // not just the currently visible one. This prevents losing streaming updates
  // when the user switches projects during a long-running LLM task.
  useEffect(() => {
    const unsub = on("pi_event", (msg: any) => {
      const evt: PiEvent = msg.event;
      const pid = msg.projectId;
      if (!pid) return;

      // ── LOT 2b : activité des sous-agents (canal pi_event, enveloppe
      // {type:"subagent", …}). Routée vers le store ISOLÉ (subagentRuns) —
      // JAMAIS appliquée à `messages` (le fil ne doit pas re-rendre à chaque
      // event). Le run est rattaché au toolCall `delegate` (FIFO + fonction).
      if (evt.type === "subagent") {
        const env = evt as unknown as SubagentEnvelope;
        const msgs = liveThreadFor(
          pid,
          currentProjectIdRef.current,
          messagesRef.current,
          messagesOwnerRef.current,
          chatHistory.getMessagesFor(pid),
        );
        // ÉTANCHÉITÉ inter-projets : le pid de la frame borne le run — le store
        // ignore les enveloppes incohérentes, marque chaque run de son projet
        // et ne le rattachera qu'aux toolCalls `delegate` du même projet. Un
        // socket abonné à plusieurs projets (arrière-plan) ne peut plus faire
        // apparaître un sous-agent d'un autre projet dans cette conversation.
        routeSubagentEnvelope(env, msgs, Date.now(), pid);
        return;
      }

      // ── Message content updates — route to the correct project's store ──
      // (① étanchéité) projet AFFICHÉ lu dans la ref synchrone : la fermeture de
      // cet effet peut être en retard d'un render sur le nouveau projet.
      // (② étanchéité) DOUBLE condition : la frame doit viser le projet affiché
      // **et** le contenu du slot affiché doit lui APPARTENIR
      // (`messagesOwnerRef`). Si le propriétaire est un autre projet, l'event
      // n'est pas appliqué au tableau affiché (celui de l'autre projet) : il
      // part dans le store du projet visé (branche « autre projet » ci-dessous),
      // que la bascule relira.
      if (pid === currentProjectIdRef.current && messagesOwnerRef.current === pid) {
        // (C4) Reprises automatiques (auto_retry_start/auto_retry_end, relayés
        // par le backend) : bandeau discret pendant le backoff ; retiré à la
        // fin de la reprise (succès, échec définitif, annulation).
        const nextRetry = retryStateFromEvent(retryStateRef.current, evt);
        if (nextRetry !== retryStateRef.current) {
          retryStateRef.current = nextRetry;
          setRetryState(nextRetry);
        }
        // BUG-18 fix: gérer les custom messages ici au lieu d'un listener séparé
        if (evt.type === "message_start" && evt.message?.role === "custom" && evt.message?.display) {
          const cm = evt.message;
          // Miniatures injectées par le backend (ex. web_screenshot) — ref
          // {id,name,category,size} dans details, rendues par UserBubble.
          const injectedRefs = Array.isArray(cm.details?.attachmentRefs) ? cm.details.attachmentRefs : undefined;
          // Les messages customType "screenshot" (injectés via inject-to-chat)
          // sont système : rendus à gauche, pas en bulle utilisateur.
          const injected = cm.customType === "screenshot" || undefined;
          // `subagent_result` : métadonnées structurées (details.results) pour
          // l'en-tête repliable du message de résultat (cf. SubAgentResultMessage).
          const subagentResults = extractSubagentResults(cm.customType, cm.details);
          // `buildfarm_result` : verdict + durée du rapport d'autotest.
          const buildfarm = extractBuildfarmResult(cm.customType, cm.details);
          // (dédup) append avec déduplication par id (cf. appendMessageDedup)
          setMessages(prev => appendMessageDedup(prev, { id:cm.id||`c-${Date.now()}`, role:"user", content:cm.content||"", thinking:"", toolCalls:[], timestamp:cm.timestamp||Date.now(), customType:cm.customType, display:cm.display, injected, attachmentRefs: injectedRefs, subagentResults, buildfarm }));
          return;
        }
        // BUG-18 fix: gérer session_reloaded ici au lieu d'un listener séparé
        if (evt.type === "session_reloaded") {
          // (perf) session_reloaded = event de finalisation : on dé-flag le
          // streaming ET on synchronise le store immédiatement (une des seules
          // écritures store restantes dans ce handler, cf. FINALIZE_EVENT_TYPES).
          setMessages(prev => {
            const next = prev.map(m => m._streaming ? { ...m, _streaming: false } : m);
            chatHistory.saveMessagesFor(next, pid);
            return next;
          });
          currentAssistantIdRef.current = null;
          // (cohérence) plus de streaming en cours → assistantId du store reset.
          chatHistory.setAssistantIdFor(pid, null);
          return;
        }

        // Current project → update React state (visible in UI)
        setMessages(prev => {
          const result = applyPiEvent(prev, evt, currentAssistantIdRef.current, t);
          currentAssistantIdRef.current = result.assistantId;
          // (perf) Écriture store UNIQUEMENT sur les events de finalisation
          // (message_end, session_reloaded ; les remplacements pi_history sont
          // écrits par leur effet dédié). Pendant le streaming (message_start,
          // *_delta, toolcall_*, tool_execution_*), plus aucune écriture store
          // à chaque chunk : la persistance continue du projet actif reste
          // assurée par le debounce 500ms, et le save sur message_end maintient
          // la protection anti-pi_history périmé (message_end précède pi_history).
          if (FINALIZE_EVENT_TYPES.has(evt.type)) {
            chatHistory.saveMessagesFor(result.messages, pid);
          }
          chatHistory.setAssistantIdFor(pid, result.assistantId);
          return result.messages;
        });
      } else {
        // Other project → update its store in chatHistory so we never lose
        // streaming progress while the user is on another project.
        const otherMsgs = chatHistory.getMessagesFor(pid);
        const otherAsstId = chatHistory.getAssistantIdFor(pid);
        const result = applyPiEvent(otherMsgs, evt, otherAsstId, t);
        // (perf) même règle de finalisation pour les projets en arrière-plan.
        if (FINALIZE_EVENT_TYPES.has(evt.type)) {
          chatHistory.saveMessagesFor(result.messages, pid);
        }
        chatHistory.setAssistantIdFor(pid, result.assistantId);
      }
    });
    return () => unsub();
  }, [on, projectId]);

  // ── Commands ──
  useEffect(() => {
    const unsub = on("pi_command_result", (msg: any) => {
      // (① étanchéité) projet AFFICHÉ lu dans la ref synchrone : la fermeture
      // de cet effet peut être en retard d'un render sur le nouveau projet (un
      // résultat de commande du projet quitté s'écrirait sinon dans le fil
      // affiché).
      // (①③ étanchéité) `projectId` EXIGÉ : un résultat de commande sans
      // projectId (ou d'un autre projet) n'entre pas dans le fil affiché —
      // avant, un `msg.projectId` ABSENT passait la garde.
      // (② étanchéité) le contenu du slot affiché doit aussi APPARTENIR à ce
      // projet (sinon on ajouterait la ligne de commande au fil d'un autre).
      if (!msg.projectId || msg.projectId !== currentProjectIdRef.current || messagesOwnerRef.current !== msg.projectId) {
        console.warn(`[chat] pi_command_result ignoré : projectId=${msg.projectId ?? "absent"}, projet affiché=${currentProjectIdRef.current}, propriétaire du fil=${messagesOwnerRef.current ?? "aucun"}`);
        return;
      }
      if (msg.result) setMessages(prev => [...prev, { id:`cmd-${Date.now()}`, role:"user", content:msg.result, thinking:"", toolCalls:[], timestamp:Date.now(), customType:"pi_command", display:true }]);
      if (msg.command === "clear" || msg.command === "new") {
        setMessages([]);
        justClearedRef.current = true;
        clearedAtRef.current = Date.now();
        clearedProjectRef.current = msg.projectId;
      }
      if (msg.command === "quit") onQuit?.();
    });
    return () => unsub();
  }, [on, projectId, onQuit]);

  // ── Erreurs WS : une SEULE représentation, le bandeau d'erreur ──
  // Ne pas injecter l'erreur dans le fil : un évènement technique n'est pas un
  // message utilisateur et ne doit ni fausser l'historique ni être affiché deux fois.
  useEffect(() => {
    const unsub = on("error", (msg: any) => {
      // (① étanchéité) projet AFFICHÉ lu dans la ref synchrone (cf. commentaire
      // de `pi_command_result`) : l'erreur d'un autre projet ne s'affiche pas.
      // (①③ étanchéité) `projectId` EXIGÉ (idem pi_command_result) : une
      // erreur sans projet ne s'affiche pas dans le bandeau du projet affiché.
      if (!msg.projectId || msg.projectId !== currentProjectIdRef.current || messagesOwnerRef.current !== msg.projectId) {
        console.warn(`[chat] erreur WS ignorée : projectId=${msg.projectId ?? "absent"}, projet affiché=${currentProjectIdRef.current}, propriétaire du fil=${messagesOwnerRef.current ?? "aucun"}`);
        return;
      }
      const text = typeof msg.error === "string" ? msg.error : t('chat.serverError');
      setError(text);
    });
    return () => unsub();
  }, [on, projectId, t]);

  // ── Lot B : signalement visible quand la file d'attente WS est pleine ──
  // Le hook useWebSocket refuse les messages au-delà de QUEUE_MAX au lieu de
  // les dropper en silence et émet l'évènement interne "_ws_queue_full".
  useEffect(() => {
    const unsub = on("_ws_queue_full", () => setError(t("chat.wsQueueFull")));
    return () => unsub();
  }, [on, t]);

  // ── Stable onAbort callback to avoid breaking ChatInputArea's memo ──
  // pi_abort n'est JAMAIS mis en file (voir QUEUEABLE_TYPES dans useWebSocket) :
  // hors connexion il est simplement ignoré, évitant un abort fantôme.
  const onAbort = useCallback(() => {
    send({ type: "pi_abort", projectId });
  }, [send, projectId]);

  // ── LOT 1 : arrêt CIBLÉ/GLOBAL des sous-agents ──
  // `pi_subagent_stop` n'est JAMAIS mis en file (comme pi_abort, cf.
  // QUEUEABLE_TYPES) : un arrêt hors connexion est ignoré, sans replay fantôme.
  // runId fourni → arrête CE run ; absent → « Tout arrêter » (tous les runs du
  // projet). Exposé aux blocs via contexte (sans prop-drilling du fil).
  const onStopSubAgent = useCallback((runId?: string) => {
    send({ type: "pi_subagent_stop", projectId, ...(runId ? { runId } : {}) });
  }, [send, projectId]);
  const subAgentControls = useMemo(() => ({ stop: onStopSubAgent }), [onStopSubAgent]);

  // ── Send ──
  const handleSend = useCallback(async (text: string, attachments: Attachment[]) => {
    // (② étanchéité) L'envoi appartient au projet dont ce composer dépend : si
    // le projet AFFICHÉ a changé depuis (fermeture périmée), on n'ajoute rien
    // au fil affiché et on n'envoie rien.
    if (projectId !== currentProjectIdRef.current) {
      console.warn(`[chat] envoi ignoré : projet affiché=${currentProjectIdRef.current}, envoi destiné à ${projectId}`);
      return;
    }
    const uploadErrors = attachments.filter(a => a.uploadStatus === "error");
    if (uploadErrors.length > 0) { setError(t('upload.failedWith', uploadErrors.map(a => a.name).join(", "))); return; }
    const uploading = attachments.filter(a => a.uploadStatus === "uploading");
    if (uploading.length > 0) { setError(t('upload.waiting', uploading.length)); return; }

    const done = attachments.filter(a => a.attachmentId && a.uploadStatus === "done");
    const imageAttachments = done.filter(a => a.category === "image").map(a => ({ attachmentId: a.attachmentId!, name: a.name, mimeType: a.mimeType, size: a.size }));
    const attachmentRefs = done.map(a => ({ id: a.attachmentId!, name: a.name, category: a.category, size: a.size }));

    // BUG-4 : limite de taille avant conversion base64 (alignée sur le backend
    // analyze, 20 MB). On refuse ici pour éviter d'envoyer une image trop grosse
    // qui ferait échouer l'analyse vision ou saturerait le WebSocket.
    const MAX_IMAGE_SIZE = 20 * 1024 * 1024; // 20 MB
    const oversizedImages = imageAttachments.filter(a => a.size > MAX_IMAGE_SIZE);
    if (oversizedImages.length > 0) {
      setError(t('upload.imageTooLarge', oversizedImages.map(a => a.name).join(", ")));
      return;
    }

    // Message transmis au MODÈLE (cf. utils/attachment-message.ts) :
    //  - texte + pièces jointes → `<refs>\n\n<texte>` (inchangé) ;
    //  - pièces jointes SANS texte → `<libellé explicite>\n<refs>` : sans ce
    //    libellé, le seul texte du message user était le bloc de références
    //    techniques, que le modèle lit comme un message vide et commente avant
    //    de traiter le fichier. Les `id` des refs sont conservés (analyze_file).
    //    Le libellé est traduit ICI (le module attachment-message est pur et ne
    //    peut pas appeler useTranslation) : on lui injecte le `t` résolu.
    const fullMessage = buildUserMessageText(
      text,
      attachmentRefs,
      formatFileSize,
      attachmentLabelParts(t),
    );
    if (!fullMessage) return;
    if (!text.trim() && attachmentRefs.length === 0) return;
    setError("");

    // Confirmation avant d'effacer la conversation en cours via la commande /new
    if (fullMessage.trim() === "/new") {
      setConfirmNewChat(true);
      return;
    }

    const isSlash = fullMessage.trim().startsWith("/");
    // LOT 2 : identifiant UNIQUE de cet envoi, généré AVANT l'affichage de la
    // bulle optimiste. Il est : (1) l'`id` de la bulle optimiste, (2) envoyé au
    // backend (pi_prompt/pi_steer) qui l'associe à l'entrée de session créée,
    // (3) renvoyé dans pi_history → la confirmation est une ÉGALITÉ D'ID (plus
    // de comparaison contenu + horodatage). Aucun code ne dépend d'un id
    // NUMÉRIQUE (clés React, blockId, curseur beforeId sont des chaînes) : un
    // id opaque est sans effet de bord.
    const clientMsgId = newClientMsgId();
    if (!isSlash) {
      const display = text || (attachmentRefs.length > 0 ? attachmentRefs.map(a => `📎 ${a.name}`).join(", ") : "");
      // (dédup) append avec déduplication par id : évite le doublon message
      // user optimiste / version backend (cf. appendMessageDedup)
      // (correctif « question disparue ») Le store est écrit DANS LE MÊME
      // passage que l'affichage : pi_history peut arriver ~2 ms après l'envoi
      // (construit AVANT le commit backend) et c'est le store qui sert de
      // source pour préserver les messages en vol — avec le seul debounce de
      // 500 ms il était encore vide ⇒ bulle effacée. Écriture MÉMOIRE (Map en
      // ref, cf. useChatHistory.saveMessagesFor) : aucune I/O, aucun coût.
      const optimisticTs = Date.now();
      setMessages(prev => {
        // (② étanchéité) Garde RE-VÉRIFIÉE ici : cet updater peut s'exécuter
        // dans un render ULTÉRIEUR (celui de la bascule de projet) → on
        // n'ajoute alors rien au fil affiché et on n'écrit pas le store.
        if (projectId !== currentProjectIdRef.current || messagesOwnerRef.current !== projectId) return prev;
        const next = appendMessageDedup(prev, { id: clientMsgId, clientMsgId, role:"user", content:display, thinking:"", toolCalls:[], timestamp: optimisticTs, images:imageAttachments.length>0?imageAttachments:undefined, attachmentRefs:attachmentRefs.length>0?attachmentRefs:undefined });
        chatHistory.saveMessagesFor(next, projectId);
        return next;
      });
    }

    // ── Vision dans le contexte (Feature) ──
    // On récupère le contenu binaire (base64) de chaque image attachée pour
    // l'envoyer directement au modèle courant via le paramètre `images` de
    // pi_prompt. sendPrompt (backend) route alors l'image vers le modèle courant
    // s'il supporte la vision (override vision=Oui compris), sinon il retombe sur
    // le modèle vision séparé (transcription). Sans ce fetch, l'image n'était
    // transmise que comme référence texte → le LLM appelait analyze_file qui
    // transcrivait via le modèle vision (pas de vision dans le contexte).
    let imagesData: { data: string; mimeType: string }[] = [];
    if (imageAttachments.length > 0) {
      for (const img of imageAttachments) {
        try {
          const resp = await fetch(`/api/attachments/${img.attachmentId}/file`);
          if (resp.ok) {
            const blob = await resp.blob();
            const data = await blobToBase64(blob);
            if (data) imagesData.push({ data, mimeType: img.mimeType });
          }
        } catch (e) {
          console.error("[Chat] Échec de récupération de l'image pour le contexte:", e);
        }
      }
    }

    // (② étanchéité) Les `await` ci-dessus (lecture des images jointes) peuvent
    // durer : si le projet AFFICHÉ a changé entre-temps, l'envoi est ABANDONNÉ
    // (choix : l'utilisateur regarde un autre projet, aucun message ne doit
    // partir dans celui qu'il a quitté) et la bulle optimiste est retirée du
    // store du projet d'origine (sinon elle réapparaîtrait à son retour).
    if (projectId !== currentProjectIdRef.current) {
      console.warn(`[chat] envoi abandonné : projet affiché=${currentProjectIdRef.current}, envoi destiné à ${projectId}`);
      if (!isSlash) {
        const own = chatHistory.getMessagesFor(projectId);
        const kept = own.filter(m => m.id !== clientMsgId && m.clientMsgId !== clientMsgId);
        if (kept.length !== own.length) {
          chatHistory.saveMessagesFor(kept, projectId);
          // Le snapshot de cache du projet quitté a été écrit À LA BASCULE
          // (donc avec la bulle optimiste) : on le réécrit sans elle, sinon
          // elle réapparaîtrait au retour sur ce projet.
          if (!localCacheDisabledRef.current) void writeThreadCache(projectId, kept);
        }
      }
      return;
    }

    // Pendant le streaming, envoyer comme steer au lieu de prompt
    // Le steer est injecté par le Pi SDK entre les appels d'outils.
    // P4 : le choix dépend de l'état de streaming RE-QUALIFIÉ depuis le backend
    // (cf. App.tsx / mergeServerSessionState) — un flag front resté bloqué à
    // true (crash backend) faisait partir un pi_steer vers une session idle.
    const msgType = promptMessageType(isStreaming);
    // ── Filet de secours « needsHistory » (régression 6210d1c) ──
    // Si aucun pi_history n'a été appliqué pour ce projet depuis le chargement
    // (resync perdue dans une coupure WS — l'écran peut afficher le cache
    // localStorage, qui n'est PAS la vérité backend), on marque le prompt : le
    // backend renverra l'historique (la fenêtre serveur plafonnée) avec ce
    // prompt. UNE SEULE FOIS :
    // dès qu'un premier pi_history est appliqué, le marqueur disparaît (pas
    // de renvoi systématique à chaque prompt). Pas de marqueur sur les steers
    // (streaming actif = état live déjà en main) ni sur les slash commands.
    const needsHistory = msgType === "pi_prompt" && !fullMessage.trim().startsWith("/") && !historyReceivedRef.current.has(projectId);
    // `timeZone` : zone IANA du navigateur → le backend formate le repère
    // `[horodatage]` injecté au modèle dans la MÊME zone que l'heure affichée
    // dans le fil (sans quoi le repère suivait l'UTC du conteneur).
    send({ type:msgType, projectId, message:fullMessage, images: imagesData.length > 0 ? imagesData : undefined, needsHistory: needsHistory || undefined, timeZone: clientTimeZone(), clientMsgId });
    // Force-scroll to bottom after sending (instant — critical for streaming)
    // Uses direct scrollTop assignment which is synchronous with DOM layout,
    // unlike smooth scrolling which conflicts with ResizeObserver.
    requestAnimationFrame(() => {
      pinnedToBottomRef.current = true;
      scrollToBottomInstant();
    });
  }, [send, projectId, activeMode, isStreaming, t, writeThreadCache]);

  // ── (C2) Bouton « Réessayer » des erreurs fournisseur ──
  // Renvoie le message utilisateur d'origine via le canal d'envoi EXISTANT
  // (handleSend) : aucun nouveau canal, mêmes contrôles (pièces jointes,
  // images, steer vs prompt). Les pièces jointes sont reconstruites depuis le
  // message affiché (vignettes + ids d'attachement).
  const handleRetryMessage = useCallback((anchorId: string) => {
    // (② étanchéité) ancre cherchée dans le fil du projet de l'envoi (état
    // vivant s'il lui appartient, sinon son store) — jamais dans celui d'un
    // autre projet.
    const own = liveThreadFor(
      projectId,
      currentProjectIdRef.current,
      messagesRef.current,
      messagesOwnerRef.current,
      chatHistory.getMessagesFor(projectId),
    );
    const args = buildRetrySendArgs(own, anchorId);
    if (!args) {
      setError(t("chat.providerErrorRetryNoMessage"));
      return;
    }
    void handleSend(args.text, args.attachments);
  }, [handleSend, t]);

  // ── Commande /new confirmée : envoi réel de la commande ──
  const handleConfirmNewChat = useCallback(() => {
    setConfirmNewChat(false);
    send({ type: "pi_prompt", projectId, message: "/new" });
    requestAnimationFrame(() => {
      pinnedToBottomRef.current = true;
      scrollToBottomInstant();
    });
  }, [send, projectId, scrollToBottomInstant]);

  if (!activeProject) {
    return <div className="h-full flex items-center justify-center text-hacker-text-dim"><div className="text-center"><div className="text-hacker-accent mb-4 glitch"><PiLogo className="w-16 h-16" /></div><p className="text-lg mb-2">{t('chat.emptyTitle')}</p><p className="text-sm">{t('chat.emptySubtitle')}</p></div></div>;
  }



  // ── Deferred messages: input stays responsive even during heavy streaming ──
  const deferredMessages = useDeferredValue(messages);
  const isMessagesStale = deferredMessages !== messages;

  // ── Debug overlay ──
  const [showDebug, setShowDebug] = useState(() => new URLSearchParams(window.location.search).has("debug"));
  const perfRef = useRef({ renders: 0, lastRender: 0, msgUpdates: 0, lastMsgUpdate: 0, keystrokeLatency: [] as number[] });
  perfRef.current.renders++;
  perfRef.current.lastRender = performance.now();

  // Toggle debug with Ctrl+Shift+D
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "D") {
        e.preventDefault();
        setShowDebug(p => !p);
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, []);

  // Track message update timing
  const msgUpdateTimingRef = useRef(0);

  return (
    <SubAgentControlsProvider value={subAgentControls}>
    <div className="h-full flex flex-col">
      {/* Debug overlay */}
      {showDebug && (
        <DebugOverlay
          getStats={() => ({
            renderCount: perfRef.current.renders,
            msgUpdates: perfRef.current.msgUpdates,
            msgUpdateInterval: msgUpdateTimingRef.current,
            isMessagesStale,
            messagesCount: messages.length,
            isStreaming,
            keystrokeLatency: perfRef.current.keystrokeLatency,
          })}
        />
      )}
      {hasContent ? (
        <div ref={chatContainerRef} className="flex-1 overflow-y-auto px-4 pt-4 pb-8 chat-messages chat-autoscroll relative" onScroll={handleScroll}>
          {/* Bannière WS déconnecté (Lot B) — sticky : reste visible pendant le scroll */}
          {!connected && <WsOfflineBanner pendingMessages={pendingMessages} />}
          {/* Bannière « cache local » : contenu affiché non confirmé par le backend */}
          {localCacheOnly && <LocalCacheBanner />}

          {/* Messages */}
          <div ref={messagesWrapperRef}>
            <GroupedMessages
              key={projectId}
              messages={deferredMessages}
              displayDetailExpanded={displayDetailExpanded}
              onFileClick={handleFileClick}
              scrollContainerRef={chatContainerRef}
              // ÉTANCHÉITÉ : borné le mur des sous-agents simultanés et les
              // orphelins aux runs du projet affiché (les projets émettant en
              // parallèle sur le même socket restent invisibles ici).
              projectId={projectId}
              // Chargement par lots : le backend n'envoie que les N derniers
              // messages (pi_history) — au-delà, le lot antérieur est demandé
              // via pi_history_page (curseur serverHistoryMeta).
              serverHasMore={!!serverHistoryMeta?.hasMore}
              serverRemaining={serverHistoryMeta ? Math.max(0, serverHistoryMeta.from) : 0}
              loadingEarlier={loadingEarlier}
              onLoadEarlierFromServer={fetchEarlierFromServer}
              serverBatchSeq={serverBatch.seq}
              serverBatchAll={serverBatch.all}
              // (C2) Renvoi du message d'origine depuis la carte d'erreur.
              onRetry={handleRetryMessage}
            />
          </div>
          <div ref={chatEndRef} />

          {showScrollBtn && (
            <div className="sticky bottom-4 flex justify-end z-20">
              <button onClick={() => { scrollToBottomSmooth(); pinnedToBottomRef.current=true; setShowScrollBtn(false); setUnreadCount(0); }}
                title={t('chat.scrollToBottom')}
                aria-label={t('chat.scrollToBottom')}
                className="scroll-to-bottom-btn flex items-center gap-2 px-3 py-1.5 rounded-full border border-hacker-accent/30 bg-hacker-surface/95 backdrop-blur-sm text-hacker-accent text-xs font-medium shadow-lg shadow-hacker-accent/5 hover:bg-hacker-accent/10 hover:border-hacker-accent/50 transition-all animate-fade-in-up">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6l4 4 4-4" /></svg>
                {unreadCount > 0 && <span className="bg-hacker-accent/20 text-hacker-accent text-[10px] font-bold px-1.5 py-0.5 rounded-full leading-none min-w-[18px] text-center">{unreadCount}</span>}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col">
          {/* Bannière WS déconnecté (Lot B) — aussi visible sans messages */}
          {!connected && <WsOfflineBanner pendingMessages={pendingMessages} />}
          {/* Bannière « cache local » : contenu affiché non confirmé par le backend */}
          {localCacheOnly && <LocalCacheBanner />}
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="text-hacker-accent mb-4 flex justify-center"><PiLogo className="w-[25vmin] h-[25vmin]" /></div>
              <p className="text-hacker-text-dim text-sm">{t('chat.sessionActive')}</p>
              <p className="text-hacker-text-dim text-xs mt-2">{activeProject?.git?.branch && `git:${activeProject.git.branch} · `}{session?.model?.name || t('chat.noModelSelected')}</p>
            </div>
          </div>
        </div>
      )}



      {/* Bandeau de reprise automatique (C4) — discret, au-dessus de la
          bannière d'erreur : l'écran n'est plus muet pendant le backoff. */}
      {retryState && <RetryBanner state={retryState} />}

      {/* Bannière d'erreur — rendue hors du conditionnel hasContent pour rester
          visible même sans messages (échec d'upload, trop de fichiers, etc.) */}
      {error && (
        <div className="shrink-0 mx-4 mb-2 text-hacker-error text-xs border border-hacker-error/30 p-2 pr-1.5 flex items-start gap-2">
          {/* break-words : évite le débordement horizontal sur les longs messages d'erreur */}
          <span className="break-words min-w-0 flex-1">{error}</span>
          <button onClick={() => setError("")} className="shrink-0 hover:text-hacker-text-bright transition-colors" title={t('viewer.close')} aria-label={t('viewer.close')}>
            <HolafIcon name="x" size={12} />
          </button>
        </div>
      )}

      {localCacheWriteFailed && <LocalCacheWriteFailedBanner />}

      {/* (① étanchéité) `key={projectId}` : le composer (texte + pièces jointes
          en cours de téléversement) est RECRÉÉ au changement de projet. Sans
          clé, le brouillon tapé dans A partait dans B, et une pièce jointe
          téléversée pour A était envoyée à B. Choix assumé : le brouillon
          d'un projet est perdu quand on change de projet (jamais mélangé). */}
      <ChatInputArea
        key={projectId}
        onSend={handleSend}
        onAbort={onAbort}
        projectId={projectId}
        isStreaming={isStreaming}
        streamingStalled={streamingStalled}
        subAgentActive={subAgentActive}
        activity={activity}
        gitBranch={activeProject?.git?.branch}
        setError={setError}
        onKeystroke={(latency: number) => {
          // DO NOT trigger a ChatView re-render on every keystroke!
          // Writing to perfRef is enough — the DebugOverlay polls it.
          const p = perfRef.current;
          p.keystrokeLatency.push(latency);
          if (p.keystrokeLatency.length > 50) p.keystrokeLatency.shift();
        }}
      />

      {viewerFile && (
        <ModalDialog id="file-viewer" onClose={() => setViewerFile(null)}>
          <div ref={viewerContainerRef} className="flex flex-col h-full bg-hacker-surface">
            <div className="flex items-center justify-between px-4 py-2 border-b border-hacker-border shrink-0">
              <span className="text-sm text-hacker-text-bright truncate flex-1">{viewerFile.name || t('viewer.attachment')}</span>
              {viewerFile.type === "image" && (
                <>
                  {/* Badge zoom % + contrôles HolafViewport (design hacker existant) */}
                  <span className="text-hacker-text-dim text-xs tabular-nums ml-2 shrink-0">{viewerZoom}%</span>
                  <button onClick={() => viewerVpRef.current?.fit()} className="text-hacker-text-dim hover:text-hacker-accent ml-2 shrink-0" title={t('viewer.fit')} aria-label={t('viewer.fit')}>⤢</button>
                  <button onClick={() => viewerVpRef.current?.zoomBy(1.1)} className="text-hacker-text-dim hover:text-hacker-accent ml-2 shrink-0" title={t('viewer.zoomIn')} aria-label={t('viewer.zoomIn')}><HolafIcon name="zoom-in" size={16} /></button>
                  <button onClick={() => viewerVpRef.current?.zoomBy(1 / 1.1)} className="text-hacker-text-dim hover:text-hacker-accent ml-2 shrink-0" title={t('viewer.zoomOut')} aria-label={t('viewer.zoomOut')}><HolafIcon name="zoom-out" size={16} /></button>
                  <button onClick={toggleFullscreen} className="text-hacker-text-dim hover:text-hacker-accent ml-2 shrink-0" title={isFullscreen ? t('chat.exitFullscreen') : t('chat.fullscreen')} aria-label={isFullscreen ? t('chat.exitFullscreen') : t('chat.fullscreen')}>
                    {isFullscreen ? <HolafIcon name="minimize" size={16} /> : <HolafIcon name="maximize" size={16} />}
                  </button>
                </>
              )}
              <button onClick={() => setViewerFile(null)} className="text-hacker-text-dim hover:text-hacker-error ml-2 shrink-0" aria-label={t('viewer.close')}><HolafIcon name="x" size={16} /></button>
            </div>
            <div className="flex-1 overflow-auto p-4">
              {viewerFile.type === "image" ? (
                <div ref={viewerImageWrapRef} className="w-full h-full overflow-hidden relative select-none" style={{ userSelect: "none", WebkitUserSelect: "none" }} />
              ) : <pre className="text-xs text-hacker-text-bright font-mono whitespace-pre-wrap">{viewerFile.content}</pre>}
            </div>
          </div>
        </ModalDialog>
      )}

      {/* Confirmation avant nouvelle conversation (/new) */}
      <NewChatConfirmModal
        open={confirmNewChat}
        onClose={() => setConfirmNewChat(false)}
        onConfirm={handleConfirmNewChat}
      />
    </div>
    </SubAgentControlsProvider>
  );
}

// ── Grouped Messages ──
// Fenêtre d'affichage paginée des messages : on ne rend que les N derniers
// groupes au départ, puis « charger les messages antérieurs » étend la fenêtre
// vers le haut. Avant, un slice(-200) définitif faisait disparaître pour
// toujours les messages plus anciens (l'indice « faites défiler » mentait :
// ils n'étaient pas dans le DOM). Objectif : tout l'historique reste
// accessible sans créer un DOM géant d'un coup.
const INITIAL_VISIBLE_GROUPS = 200;
const VISIBLE_GROUPS_STEP = 200;

// `hideLiveExtras` : la vue « conversation passée » (LOT E1) réutilise ce
// rendu mais ne doit PAS afficher les murs LIVE de sous-agents (ils
// s'abonnent au store courant, sans rapport avec une session passée).
export const GroupedMessages = memo(function GroupedMessages({ messages, displayDetailExpanded, onFileClick, scrollContainerRef, serverHasMore, serverRemaining, loadingEarlier, onLoadEarlierFromServer, serverBatchSeq, serverBatchAll, hideLiveExtras, projectId, onRetry }: { messages: DisplayMessage[]; displayDetailExpanded: boolean; onFileClick: (f: { type:"image"; src:string; name?:string } | { type:"text"; content:string; name?:string; language?:string }) => void; scrollContainerRef: RefObject<HTMLDivElement | null>; serverHasMore?: boolean; serverRemaining?: number; loadingEarlier?: boolean; onLoadEarlierFromServer?: (all: boolean) => void; serverBatchSeq?: number; serverBatchAll?: boolean; hideLiveExtras?: boolean; projectId?: string; onRetry?: (anchorId: string) => void }) {
  const { t } = useTranslation();
  // (perf) Regroupement mémoïsé (useMemo, dépendance = tableau de messages
  // déferé reçu en prop). Avant : tableaux de groupes reconstruits à CHAQUE
  // render → nouvelle identité pour chaque groupe → le memo(AssistantGroup)
  // était inutile, tous les groupes assistant re-rendaient à chaque chunk.
  // En plus, un groupe dont les messages sont exactement les mêmes objets
  // (mêmes références) que le groupe au même index du rendu précédent RÉUTILISE
  // ce dernier : les groupes inchangés gardent une identité stable d'une
  // version de `messages` à l'autre → pendant le streaming, seul le groupe en
  // cours (dernier message assistant) obtient une nouvelle référence et re-rend.
  const prevGroupsRef = useRef<{ src: DisplayMessage[]; groups: DisplayMessage[][] }>({ src: [], groups: [] });
  const groups = useMemo<DisplayMessage[][]>(() => {
    const prev = prevGroupsRef.current;
    // Mêmes références de messages → le cache est renvoyé tel quel (identité stable).
    if (prev.src === messages) return prev.groups;
    const next: DisplayMessage[][] = [];
    // LOT 3 : un bloc de timeline (résultat d'outil orphelin, commande bash,
    // compaction) est TOUJOURS un groupe autonome — il est rendu À SA DATE,
    // jamais fusionné dans le groupe assistant voisin.
    const isStandalone = (m: DisplayMessage) => !!m.kind;
    for (const msg of messages) {
      const last = next[next.length - 1];
      if (msg.role === "user" || isStandalone(msg) || next.length === 0 || last[0].role === "user" || isStandalone(last[0])) next.push([msg]);
      else last.push(msg);
    }
    // Réutilisation d'identité : contenu identique (refs) → même tableau.
    for (let i = 0; i < next.length; i++) {
      const g = next[i];
      const p = prev.groups[i];
      if (p && p.length === g.length && g.every((m, j) => m === p[j])) next[i] = p;
    }
    prevGroupsRef.current = { src: messages, groups: next };
    return next;
  }, [messages]);
  // Nombre de groupes effectivement rendus (fenêtre extensible vers le haut).
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_GROUPS);
  const visibleGroups = groups.length > visibleCount ? groups.slice(-visibleCount) : groups;
  const hiddenCount = groups.length - visibleGroups.length;

  // Insertion de contenu AU-DESSUS du viewport lors d'un « charger plus » :
  // on mémorise la distance vue↔bas avant le rendu puis on la restaure pour
  // éviter que l'écran saute.
  const scrollAnchorRef = useRef<number | null>(null);
  const adjustScrollBeforeRender = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) scrollAnchorRef.current = el.scrollHeight - el.scrollTop;
  }, [scrollContainerRef]);
  // ── Chargement par lots : deux sources de « messages antérieurs » ──
  //  1. locale : des messages déjà chargés mais masqués par la fenêtre de
  //     rendu (pagination DOM) → étendre la fenêtre localement ;
  //  2. serveur : la fenêtre locale est épuisée (le backend n'envoie plus que
  //     les N derniers dans pi_history — fix de fond du flapping WS) →
  //     demander le lot antérieur via pi_history_page (onLoadEarlierFromServer).
  const handleLoadEarlier = useCallback(() => {
    adjustScrollBeforeRender();
    if (hiddenCount > 0) {
      setVisibleCount((c) => c + VISIBLE_GROUPS_STEP);
    } else if (onLoadEarlierFromServer) {
      // Fenêtre locale épuisée : le lot antérieur doit venir du backend.
      onLoadEarlierFromServer(false);
    }
  }, [adjustScrollBeforeRender, hiddenCount, onLoadEarlierFromServer]);
  const handleLoadAll = useCallback(() => {
    adjustScrollBeforeRender();
    if (hiddenCount > 0) {
      // Tous les groupes locaux rendus de façon permanente : les messages qui
      // arrivent ensuite ne doivent pas re-masquer les plus anciens.
      setVisibleCount(Number.MAX_SAFE_INTEGER);
    } else if (onLoadEarlierFromServer) {
      // « Tout afficher » serveur : tout ce qui précède le curseur en un seul
      // appel (choix explicite de l'utilisateur, payload potentiellement gros
      // — le backend trace un WARN).
      onLoadEarlierFromServer(true);
    }
  }, [adjustScrollBeforeRender, hiddenCount, onLoadEarlierFromServer]);
  useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    if (el && scrollAnchorRef.current !== null) {
      el.scrollTop = el.scrollHeight - scrollAnchorRef.current;
      scrollAnchorRef.current = null;
    }
  }, [visibleCount, scrollContainerRef]);

  // ── Lot serveur reçu (pi_history_page préfixé dans messages) ──
  // La fenêtre visible est étendue POUR rendre le lot fraîchement préfixé
  // (sinon il resterait masqué au-dessus du viewport). L'ancrage scroll est
  // capturé ICI, pas au clic : le lot peut arriver longtemps après (latence
  // réseau, replay de file) et le DOM du clic ne reflète pas ce qui va être
  // préfixé. Séquence : capture (DOM inchangé, le lot est hors fenêtre) →
  // extension de la fenêtre → restauration par le useLayoutEffect [visibleCount]
  // ci-dessus → le viewport reste collé aux mêmes messages, le lot apparaît
  // au-dessus. all=true → tout rendre (l'utilisateur a demandé « Tout
  // afficher » : tout est désormais chargé). La seq est séquentielle et la
  // ref initialisée à la valeur COURANTE : un remount (changement de projet)
  // ne rejoue pas les lots déjà consommés.
  const lastBatchSeqRef = useRef(serverBatchSeq ?? 0);
  useLayoutEffect(() => {
    if ((serverBatchSeq ?? 0) > lastBatchSeqRef.current) {
      lastBatchSeqRef.current = serverBatchSeq ?? 0;
      adjustScrollBeforeRender();
      if (serverBatchAll) setVisibleCount(Number.MAX_SAFE_INTEGER);
      else setVisibleCount((c) => c + VISIBLE_GROUPS_STEP);
    }
  }, [serverBatchSeq, serverBatchAll, adjustScrollBeforeRender]);

  const showServerLoad = hiddenCount === 0 && !!serverHasMore && !!onLoadEarlierFromServer;
  const showServerAll = showServerLoad && (serverRemaining ?? 0) > VISIBLE_GROUPS_STEP;

  // ── (fix chronologie) Runs détachés insérés À LEUR DATE ──
  // Les runs de sous-agents non rattachables à un toolCall `delegate` (orphelins
  // archivés de l'historique, runs bloqués sans `subagent_end`) ne sont plus
  // rendus EN FIN DE FIL (après la réponse finale) : on les réinsère dans le fil
  // selon leur date, sans réordonner les groupes existants.
  // - le hook s'abonne au store avec un snapshot STABLE → aucun re-rendu du fil
  //   sur les events LIVE des sous-agents ;
  // - `hideLiveExtras` (conversation passée) → aucun run live inséré.
  const datedRuns = useDatedDetachedRuns(projectId);
  // Mur des colonnes : ancré à la date du PREMIER appel `delegate` du lot
  // concurrent (et non plus systématiquement en fin de fil). Snapshot STABLE :
  // le fil ne re-rend que si l'appartenance du groupe concurrent change.
  const wallAnchor = useConcurrentWallAnchor(projectId);
  const hasAnchoredWall = !hideLiveExtras && wallAnchor !== null;
  const threadEntries = useMemo(
    () =>
      insertDatedRuns(
        visibleGroups,
        hideLiveExtras ? [] : datedRuns,
        // Date d'un groupe = timestamp de son premier message (0 si absent).
        (group) => (typeof group[0]?.timestamp === "number" ? group[0].timestamp : 0),
        // Mur des sous-agents simultanés, placé À SA DATE.
        hasAnchoredWall && wallAnchor !== null ? [{ ts: wallAnchor, id: "parallel" }] : [],
        // Ancre chaque run à la POSITION DE SON APPEL `delegate` dans le fil
        // (repli sur sa propre date si le toolCall n'est pas résolvable).
        (run) => delegateAnchorTimestamp(run, visibleGroups),
      ),
    [visibleGroups, datedRuns, hideLiveExtras, hasAnchoredWall, wallAnchor],
  );

  // ── Repères de date (séparateurs de journée) ──
  // Insère un marqueur `day` AVANT la première entrée datée de chaque journée
  // (y compris la toute première : repère en haut de fil et à l'ouverture de
  // chaque lot d'historique). Logique de date PURE et testée (utils/day-separator),
  // appliquée à la liste RENDUE : le calcul est refait quand un lot antérieur est
  // préfixé, donc les séparateurs des messages plus anciens se réconcilient.
  // Les entrées elles-mêmes sont réutilisées TELLES QUELLES → l'identité des
  // groupes mémoïsés (perf streaming) n'est pas cassée, seul le tableau
  // enveloppe est reconstruit (déjà le cas pour threadEntries).
  const threadTimeline = useMemo(() => withDaySeparators(threadEntries), [threadEntries]);

  // ── CollapseProvider (LOT 1) ──
  // Porte le réglage global « détail d'affichage déplié » et la Map d'overrides
  // par bloc. Monté ICI (remonté par projet via key={projectId} → overrides
  // resettés au changement de projet). Changer le réglage (Ctrl+T, Paramètres)
  // change la valeur de contexte → les blocs DÉJÀ MONTÉS se re-rendent avec la
  // nouvelle règle (correctif du bug « réglage sans effet sur l'affichage »).
  return (
  <CollapseProvider defaultDetailExpanded={displayDetailExpanded}>
    <>
    {hiddenCount > 0 && (
      <div className="flex flex-col items-center gap-2 mb-3">
        <button
          type="button"
          onClick={handleLoadEarlier}
          className="text-xs px-3 py-1.5 rounded border border-hacker-border bg-hacker-surface/50 text-hacker-text-bright hover:border-hacker-accent hover:text-hacker-accent transition-colors"
        >
          ▲ {t('chat.loadEarlier', Math.min(VISIBLE_GROUPS_STEP, hiddenCount))}
        </button>
        {hiddenCount > VISIBLE_GROUPS_STEP && (
          <button
            type="button"
            onClick={handleLoadAll}
            className="text-[11px] px-2 py-1 rounded text-hacker-text-dim hover:text-hacker-accent transition-colors"
          >
            {t('chat.showAll')} ({hiddenCount})
          </button>
        )}
      </div>
    )}
    {showServerLoad && (
      <div className="flex flex-col items-center gap-2 mb-3">
        <button
          type="button"
          onClick={handleLoadEarlier}
          disabled={loadingEarlier}
          className="text-xs px-3 py-1.5 rounded border border-hacker-border bg-hacker-surface/50 text-hacker-text-bright hover:border-hacker-accent hover:text-hacker-accent transition-colors disabled:opacity-50 disabled:cursor-wait"
        >
          ▲ {loadingEarlier ? t('chat.loadingEarlier') : t('chat.loadEarlier', Math.min(VISIBLE_GROUPS_STEP, serverRemaining ?? 0))}
        </button>
        {showServerAll && (
          <button
            type="button"
            onClick={handleLoadAll}
            disabled={loadingEarlier}
            className="text-[11px] px-2 py-1 rounded text-hacker-text-dim hover:text-hacker-accent transition-colors disabled:opacity-50 disabled:cursor-wait"
          >
            {t('chat.showAll')} ({serverRemaining})
          </button>
        )}
      </div>
    )}
    {threadTimeline.map((entry) => {
      // Marqueur de jour : ligne fine avec la date centrée (jour courant/veille
      // en libellé court i18n, sinon date complète localisée). Jamais deux
      // marqueurs consécutifs ni entre deux messages du même jour.
      if (entry.kind === "day") {
        return <DaySeparator key={`day-${entry.ts}`} timestamp={entry.ts} />;
      }
      // Mur des colonnes (runs simultanés) → rendu À SA DATE.
      if (entry.kind === "wall") {
        return <ParallelSubAgents key="parallel-wall" projectId={projectId} />;
      }
      // Run détaché daté (orphelin archivé OU run bloqué) → rendu À SA DATE.
      if (entry.kind === "run") {
        return <DatedSubAgentBlock key={`run-${entry.run.id}`} run={entry.run} />;
      }
      const group = entry.group;
      const first = group[0];
      // LOT 3 : dispatch des blocs de timeline historique à leur place.
      if (first.kind === "toolResult") {
        // `toolResult` `delegate` ORPHELIN (toolCall absent de l'historique —
        // pagination/compaction) : c'est encore une trace de l'appel `delegate`
        // → on y rend le BLOC SOUS-AGENT (ancrage exact, AVANT la réponse finale)
        // plutôt qu'un simple résultat d'outil.
        if (first.toolResult?.name === "delegate") {
          return (
            <SubAgentBlock
              key={first.id}
              toolCall={first.toolResult}
              blockId={`orphan:delegate:${first.toolResult.id}`}
            />
          );
        }
        return <ToolResultRow key={first.id} message={first} />;
      }
      if (first.kind === "bashExecution") return <BashExecutionRow key={first.id} message={first} />;
      if (first.kind === "compaction") return <CompactionRow key={first.id} message={first} />;
      if (first.role === "user") return <UserBubble key={first.id} message={first} onFileClick={onFileClick} />;
      return <AssistantGroup key={first.id} messages={group} onRetry={onRetry} />;
    })}
    {/* LOT 4 : sous-agents simultanés — vue EN COLONNES. Rendue À LA DATE du
        premier `delegate` du lot quand elle est connue (cf. wallAnchor) ; en
        repli seulement (date inconnue), elle reste en fin de fil. Masqué en
        consultation d'une conversation passée (hideLiveExtras). */}
    {!hideLiveExtras && !hasAnchoredWall && <ParallelSubAgents projectId={projectId} />}
    </>
  </CollapseProvider>
  );
});

// ── Vignettes d'attachments (partagé bulle user / messages système injectés) ──
// LOT 5 : une ref peut porter `url` (images GÉNÉRÉES dans le projet : la
// miniature pointe DIRECTEMENT sur le fichier via /api/preview/<projet>/<chemin>,
// sans copie en pièce jointe). Sans `url` → /api/attachments/<id>/file.
const AttachmentRefsRow = memo(function AttachmentRefsRow({ refs, onFileClick }: { refs: { id: string; name: string; category: string; size: number; url?: string }[]; onFileClick: (f: { type:"image"; src:string; name?:string } | { type:"text"; content:string; name?:string; language?:string }) => void }) {
  const { t } = useTranslation();
  return <div className="flex flex-wrap gap-1.5 mt-2">{refs.map((ref,i) => { const icon = ref.category==="image"?"🖼️":ref.category==="pdf"?"📄":ref.category==="audio"?"🎵":ref.category==="video"?"🎬":ref.category==="text"?"📝":"📎"; const fu = ref.url || `/api/attachments/${ref.id}/file`; if(ref.category==="image") return <div key={i} className="relative group"><img src={fu} alt={ref.name} title={ref.name} className="w-28 h-20 object-cover rounded border border-hacker-border cursor-pointer hover:border-hacker-accent transition-colors" onClick={() => onFileClick({type:"image",src:fu,name:ref.name})} /><a href={fu} download={ref.name} className="absolute -top-1 -right-1 p-0.5 bg-hacker-bg/80 border border-hacker-border rounded text-hacker-text-dim hover:text-hacker-accent opacity-0 group-hover:opacity-100 transition-opacity" title={t('common.download')}><HolafIcon name="download" size={10} /></a></div>; return <div key={i} className="relative group"><button className="flex items-center gap-1.5 text-xs bg-hacker-bg/40 border border-hacker-border px-2 py-1 rounded hover:border-hacker-accent transition-colors text-hacker-text-bright" onClick={() => { if(ref.category==="pdf") window.open(fu,"_blank"); }}><span>{icon}</span><span>{ref.name}</span><span className="text-hacker-text-dim">{formatFileSize(ref.size)}</span></button><a href={fu} download={ref.name} className="absolute -top-1 -right-1 p-0.5 bg-hacker-bg/80 border border-hacker-border rounded text-hacker-text-dim hover:text-hacker-accent opacity-0 group-hover:opacity-100 transition-opacity" title={t('common.download')}><HolafIcon name="download" size={10} /></a></div>; })}</div>;
});

// ── Lot 2 (orchestrateur interactif) : message de RÉSULTAT de sous-agent ──────
// Le backend réinjecte le résultat d'un run détaché via un custom message
// conversationnel `subagent_result` (display:true) → l'orchestrateur en fait un
// NOUVEAU tour. Ici, on le rend comme un message système lisible à GAUCHE,
// distinct des bulles utilisateur (il n'est PAS de l'utilisateur).
//
// REPLI : ce message passe par le mécanisme commun (CollapsibleBlock → le
// réglage « Déplier le détail d'affichage par défaut » + override par bloc au
// clic). L'en-tête TOUJOURS visible porte : libellé, agent(s) (rôle/fonction)
// et statut(s) issus de `details.results`, taille du corps (lignes/chars) ; le
// corps (contenu conversationnel complet) n'est rendu que déplié. Échec d'un
// résultat (statut ≠ succès) → auto-dépli, comme partout ailleurs.
// Le message reste CONVERSATIONNEL (ni ajouté à NON_CONVERSATIONAL_CUSTOM_TYPES
// ni modifié côté backend) : on ne change QUE le rendu frontend.
export const SubAgentResultMessage = memo(function SubAgentResultMessage({ message }: { message: DisplayMessage }) {
  const { t } = useTranslation();
  const results = message.subagentResults;
  const failed = isSubagentResultFailed(results);
  const lines = countContentLines(message.content);
  // Repli : sans métadonnées structurées, la 1re ligne d'en-tête du contenu
  // backend (« ### Label (fn) — statut ») garde l'en-tête informatif.
  const headingFallback = results && results.length > 0 ? null : firstResultHeading(message.content);
  return (
    <div className="flex justify-start mb-3">
      <div className="max-w-[90%] min-w-0 border-l-2 border-hacker-accent bg-hacker-surface/40 rounded-r-lg px-3 py-2">
        {message.timestamp ? <div className="text-[9px] text-hacker-text-dim mb-0.5">{formatTime(message.timestamp)}</div> : null}
        <CollapsibleBlock
          blockId={`subagent-result:${message.id}`}
          isError={failed}
          className="min-w-0"
          headerClassName={`inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wide text-left min-w-0 flex-wrap ${failed ? "text-red-400" : "text-hacker-accent/80"}`}
          contentClassName="mt-1"
          header={
            <>
              <span>🤖 {t("chat.subAgentResultLabel")}</span>
              {results && results.length > 0 ? (
                <>
                  {results.length > 1 && (
                    <span className="text-hacker-text-dim/70">{t("chat.subAgentResultCount", results.length)}</span>
                  )}
                  {results.map((r) => {
                    const statusKey = subagentStatusLabelKey(r.status);
                    return (
                      <span key={r.delegateRunId} className="normal-case text-hacker-text-bright/80">
                        {r.label || r.delegateFunction || t("chat.subAgent")}
                        {r.delegateFunction && r.delegateFunction !== r.label ? ` (${r.delegateFunction})` : ""} — {statusKey ? t(statusKey) : r.status}
                      </span>
                    );
                  })}
                </>
              ) : headingFallback ? (
                <span className="normal-case text-hacker-text-bright/80">{headingFallback}</span>
              ) : null}
              <span className="text-hacker-text-dim/70">{t("chat.subAgentResultSize", lines, message.content.length)}</span>
            </>
          }
        >
          {/* Corps = le markdown du sous-agent, rendu par le composant PARTAGÉ
              (react-markdown + remark-gfm, cf. components/Markdown/markdown.tsx).
              Avant : `whitespace-pre-wrap` en texte brut → puces, italique,
              citations et tableaux GFM du sous-agent s'affichaient VERBATIM
              (markdown non rendu dans le fil). La ligne d'en-tête « ### … » est
              retirée : elle est déjà portée par l'en-tête du bloc. */}
          <div className="prose-hacker text-hacker-text-bright/90 text-xs break-words">
            <MarkdownContent content={resultBodyForMarkdown(message.content)} />
          </div>
        </CollapsibleBlock>
      </div>
    </div>
  );
});

// ── RAPPORT D'AUTOTEST (buildfarm) — bloc de gauche, hors bulle utilisateur ──
// Le backend livre le rapport comme un message conversationnel
// `buildfarm_result` (texte FR complet, VERDICT en tête). Ici : en-tête
// (libellé + verdict coloré + durée) puis le rapport en texte à chasse fixe
// (whitespace-pre-wrap : le rapport est du TEXTE aligné, pas du markdown).
const BuildfarmResultMessage = memo(function BuildfarmResultMessage({ message }: { message: DisplayMessage }) {
  const { t } = useTranslation();
  const info = message.buildfarm;
  const failed = isBuildfarmResultFailed(info);
  const verdictKey = info ? buildfarmVerdictLabelKey(info.verdict) : null;
  return (
    <div className="flex justify-start mb-3">
      <div className="max-w-[90%] min-w-0 border-l-2 border-hacker-accent bg-hacker-surface/40 rounded-r-lg px-3 py-2">
        {message.timestamp ? <div className="text-[9px] text-hacker-text-dim mb-0.5">{formatTime(message.timestamp)}</div> : null}
        <div className={`flex items-center gap-1.5 flex-wrap text-[10px] font-mono uppercase tracking-wide mb-1 ${failed ? "text-red-400" : "text-hacker-accent/80"}`}>
          <span>🧪 {t("chat.buildfarmResultLabel")}</span>
          {info && <span className="normal-case text-hacker-text-bright/80">{verdictKey ? t(verdictKey) : info.verdict}</span>}
          {info?.durationS ? <span className="text-hacker-text-dim/70">{t("chat.buildfarmResultDuration", info.durationS)}</span> : null}
        </div>
        <div className="text-xs font-mono text-hacker-text-bright/90 whitespace-pre-wrap break-words">{message.content}</div>
      </div>
    </div>
  );
});

// ── Message système injecté (ex. screenshot web_screenshot) — rendu à GAUCHE ──
const InjectedMessage = memo(function InjectedMessage({ message, onFileClick }: { message: DisplayMessage; onFileClick: (f: { type:"image"; src:string; name?:string } | { type:"text"; content:string; name?:string; language?:string }) => void }) {
  return (
    <div className="flex justify-start mb-3">
      <div className="max-w-[85%] border-l-2 border-hacker-accent bg-hacker-bg/20 rounded-r-lg px-3 py-2">
        {message.timestamp ? <div className="text-[9px] text-hacker-text-dim mb-0.5">{formatTime(message.timestamp)}</div> : null}
        {message.attachmentRefs && message.attachmentRefs.length > 0 && <AttachmentRefsRow refs={message.attachmentRefs} onFileClick={onFileClick} />}
        {message.content && <div className="text-hacker-text-dim italic text-xs mt-1">{message.content}</div>}
      </div>
    </div>
  );
});

// ── User Bubble (unchanged) ──
const UserBubble = memo(function UserBubble({ message, onFileClick }: { message: DisplayMessage; onFileClick: (f: { type:"image"; src:string; name?:string } | { type:"text"; content:string; name?:string; language?:string }) => void }) {
  const { t } = useTranslation();
  // BUG double miniature : quand on colle une image, le message est créé avec
  // l'image à la fois dans `images` (rendue INLINE via getImageSrc) ET dans
  // `attachmentRefs` (rendue en vignette par AttachmentRefsRow). On déduplique :
  // on exclut des refs celles dont l'id correspond à une image déjà rendue inline.
  // Les refs non représentées inline (pdf, audio, images sans inline) restent en vignettes.
  const inlineImageIds = new Set((message.images || []).map(img => img.attachmentId).filter(Boolean));
  const refsToShow = (message.attachmentRefs || []).filter(ref => !inlineImageIds.has(ref.id));
  if (message.injected) return <InjectedMessage message={message} onFileClick={onFileClick} />;
  if (message.customType === "subagent_result") return <SubAgentResultMessage message={message} />;
  if (message.customType === "buildfarm_result") return <BuildfarmResultMessage message={message} />;
  if (message.customType === "pi_command") return <div className="flex justify-center mb-3"><div className="max-w-[90%] bg-hacker-surface/80 border border-hacker-border rounded-lg px-4 py-2 text-xs text-hacker-text-dim text-left whitespace-pre-wrap font-mono">{message.content}</div></div>;
  if (message.customType === "git_notification") return <div className="flex justify-center mb-3"><div className="max-w-[90%] bg-hacker-surface/80 border border-hacker-border rounded-lg px-4 py-2 text-xs text-hacker-text-dim text-center whitespace-pre-wrap">{message.content}</div></div>;
  return (
    <div className="flex justify-end mb-3">
      <div className="max-w-[85%] bg-hacker-accent/10 border border-hacker-accent/30 rounded-l-lg rounded-br-lg px-3 py-2">
        {message.timestamp ? <div className="text-[9px] text-hacker-text-dim text-right mb-0.5">{formatTime(message.timestamp)}</div> : null}
        {message.content && <span className="text-hacker-text-bright whitespace-pre-wrap text-sm">{message.content}</span>}
        {message.images && message.images.length > 0 && <div className="flex flex-wrap gap-2 mt-2">{message.images.map((img,i) => { const src = getImageSrc(img); if (!src) return null; return <div key={i} className="relative group"><img src={src} alt={img.name} className="max-w-[200px] max-h-[200px] object-contain rounded border border-hacker-border cursor-pointer hover:border-hacker-accent transition-colors" onClick={() => onFileClick({type:"image",src,name:img.name})} /><a href={src} download={img.name} className="absolute top-1 right-1 p-1 bg-hacker-bg/80 border border-hacker-border rounded text-hacker-text-dim hover:text-hacker-accent opacity-0 group-hover:opacity-100 transition-opacity" title={t('common.download')}><HolafIcon name="download" size={12} /></a></div>; })}</div>}
        {refsToShow.length > 0 && <AttachmentRefsRow refs={refsToShow} onFileClick={onFileClick} />}
        {message.attachments && message.attachments.length > 0 && <div className="flex flex-wrap gap-2 mt-2">{message.attachments.map((att,i) => <div key={i} className="relative group"><button className="flex items-center gap-1.5 text-xs bg-hacker-bg/40 border border-hacker-border px-2 py-1 rounded hover:border-hacker-accent transition-colors text-hacker-text-bright" onClick={() => onFileClick({type:"text",content:att.content,name:att.name})}><HolafIcon name="file-text" size={12} />{att.name}</button><a href={`data:text/plain;charset=utf-8,${encodeURIComponent(att.content)}`} download={att.name} className="absolute -top-1 -right-1 p-0.5 bg-hacker-bg/80 border border-hacker-border rounded text-hacker-text-dim hover:text-hacker-accent opacity-0 group-hover:opacity-100 transition-opacity" title={t('common.download')}><HolafIcon name="download" size={10} /></a></div>)}</div>}
        {message.usage && <span className="text-[9px] text-hacker-text-dim shrink-0">{message.usage.input + message.usage.output}t</span>}
      </div>
    </div>
  );
});

// ── Assistant Group (redesigned) ──
// Renders each message in chronological order: thinking → tools → content, per message.
// ── Tool descriptions (short) ───────────────────────────────
const TOOL_BASE_NAME: Record<string, string> = {
  "analyze_file": "analyze",
  "git_status": "git",
  "git_log": "git",
  "git_diff": "git",
  "git_commit": "git",
  "git_push": "git",
  "git_pull": "git",
  "firecrawl_scrape": "firecrawl",
  "firecrawl_map": "firecrawl",
  "firecrawl_search": "firecrawl",
  "firecrawl_crawl": "firecrawl",
  "memory_store": "memory",
  "memory_search": "memory",
  "memory_list": "memory",
  "memory_delete": "memory",
};

function shortName(name: string): string {
  const s = (name || "tool").replace(/^(analyze_|git_|firecrawl_|memory_)/, "");
  return s.length > 16 ? s.slice(0, 14) + "…" : s;
}

// ── (LOT 1) L'aperçu d'args de 50 chars (argsPreview) est remplacé par les
// résumés d'outils de utils/toolSummaries.ts (formats par outil, ~100 chars,
// sans LLM). TOOL_BASE_NAME/shortName restent pour le libellé court de l'outil.

const toolName = (tc: ToolCallInfo) => shortName(tc.name || tc.id || "tool");

// ── Outil indisponible dans le mode courant (erreur SDK « Tool X not found ») ─
// Clés i18n par famille détectée (miroir de buildUnavailableToolGuidance,
// backend/src/pi/harness-stream.ts) : l'UI ne connaît pas le mode courant, mais
// le nom de l'outil manquant suffit (outil d'exécution → mode harness ;
// « delegate » → mode code ; autre → générique).

const UNAVAILABLE_TOOL_LABEL_KEYS: Record<UnavailableToolKind, string> = {
  execution: "chat.toolUnavailableExecution",
  delegate: "chat.toolUnavailableDelegate",
  unknown: "chat.toolUnavailableGeneric",
};

// Formate un nombre de caractères en taille lisible (ex. 1234 → "1.2k").
function formatChars(n: number): string {
  if (n < 1000) return `${n}`;
  if (n < 1000000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1000000).toFixed(1)}M`;
}

// ── Ligne compacte d'un tool call + aperçu d'output dépliable ──────────
// LOT 1 : le repli/dépli est piloté par CollapsibleBlock — précédence exacte
// (cf. utils/collapse.ts) : override utilisateur > auto-dépli (outil en cours)
// > auto-repli (réflexion consommée) > auto-dépli (erreur) > réglage global.
// La ligne porte le RÉSUMÉ D'OUTIL (utils/toolSummaries) à la place de l'aperçu
// d'args : read <path> · N lignes, bash <cmd> · exit N · N lignes, etc.
// Memoïsé : ne re-rend que si toolCall / blockId / turnFailed / isLastRunning
// changent.
// - AUTO-DÉPLI rétabli (comportement perdu) : l'outil EN COURS d'exécution (pas
//   encore de endedAt/résultat) et DERNIER ACTIF de son groupe s'affiche DÉPLIÉ
//   pour montrer sa sortie en direct (tail -f). TRANSITOIRE : une fois l'outil
//   terminé, retombe sur la règle normale (réglage global / erreur), sauf
//   override utilisateur.
// - Erreur → auto-dépli forcé (isError, exit≠0 bash, ou turn LLM échoué).
// - Aperçu type tail -f : les 8 DERNIÈRES lignes de l'output, auto-scroll bas.
// - REGROUPEMENT ×N (calculé AU RENDU, jamais dans le réducteur) : un appel
//   identique au précédent n'affiche pas de compteur à lui seul — c'est la
//   TÊTE du groupe (premier appel de la série consécutive) qui porte `×N`
//   (`groupCount`, ≥ 2). Un appel isolé garde exactement le rendu d'avant.
export const ToolCallRow = memo(function ToolCallRow({ toolCall, blockId, turnFailed, isLastRunning = false, groupCount = 1 }: {
  toolCall: ToolCallInfo;
  blockId: string;
  // Vrai si le turn LLM porteur a échoué (stopReason error / errorMessage).
  turnFailed: boolean;
  // Vrai si ce tool call est le DERNIER en cours de son groupe (message).
  isLastRunning?: boolean;
  // Nombre d'appels identiques CONSÉCUTIFS dont celui-ci est la tête (1 = isolé).
  groupCount?: number;
}) {
  const { t } = useTranslation();
  const hasOutput = !!toolCall.output && toolCall.output.trim().length > 0;
  const running = toolCall.isStreaming;
  // Résumé d'outil (pur, sans LLM) : recalculé quand le toolCall ou la langue
  // change. Le libellé « outil indisponible » est localisé ici (le helper pur
  // ne connaît pas la langue).
  const summaryLabels = useMemo<ToolSummaryLabels>(
    () => ({ unavailableTool: (d) => t(UNAVAILABLE_TOOL_LABEL_KEYS[d.kind], d.toolName) }),
    [t],
  );
  const summary = useMemo(
    () => buildToolSummaryFromCall(toolCall, undefined, summaryLabels),
    [toolCall, summaryLabels],
  );
  const failed = summary.failed;
  const preRef = useRef<HTMLPreElement>(null);

  // AUTO-DÉPLI (rétabli) : outil EN COURS (isStreaming, pas encore de
  // endedAt/résultat) ET dernier actif du groupe ET output présent → déplié
  // (sortie live tail -f). TRANSITOIRE : à la fin de l'outil, retombe sur la
  // règle normale (réglage global / erreur), sauf override utilisateur.
  const autoRunning = running && isLastRunning && hasOutput;

  // Même règle de repli que le bloc (lecture doublée pour l'effet d'auto-scroll).
  const { expanded } = useCollapsible(blockId, failed || turnFailed, autoRunning);

  // Dernières 8 lignes de l'output (les plus récentes).
  const lastLines = useMemo(() => {
    if (!hasOutput) return "";
    const lines = toolCall.output.split("\n");
    return lines.slice(-8).join("\n");
  }, [toolCall.output, hasOutput]);

  // Auto-scroll en bas à chaque update de l'output (comportement tail -f).
  useEffect(() => {
    if (expanded && preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [toolCall.output, expanded]);

  const descKey = `tools.${toolCall.name}`;
  const desc = t(descKey);
  const description = desc === descKey ? t('tools.fallback') : desc;

  // Durée : live (chrono qui tick) pendant le streaming, figée ensuite ;
  // absente en historique (pas de startedAt/endedAt sérialisés).
  const finishedDuration = running ? undefined : summary.durationMs;

  return (
    <CollapsibleBlock
      blockId={blockId}
      isError={failed || turnFailed}
      isRunning={autoRunning}
      contentClassName="mt-1.5"
      title={hasOutput ? t('chat.collapseTool') : undefined}
      headerClassName={`inline-flex items-center gap-1 text-[0.6875rem] font-mono leading-tight text-left min-w-0 ${
        running ? "text-hacker-accent animate-pulse"
        : failed ? "text-red-400"
        : "text-hacker-text-dim"
      }`}
      chevronPosition="right"
      header={
        <>
          <span>{running ? "⏳" : failed ? "❌" : "📝"}</span>
          <span className="font-bold">{toolName(toolCall)}</span>
          {/* Compteur ×N : N appels identiques consécutifs regroupés à
              l'affichage (absent pour un appel isolé). */}
          {groupCount > 1 && (
            <span
              className="tabular-nums text-hacker-accent/80"
              title={t('chat.toolCallGrouped', groupCount)}
            >
              ×{groupCount}
            </span>
          )}
          <span className="text-hacker-text-dim/40" aria-hidden="true">—</span>
          <span className="text-hacker-text-dim">{description}</span>
          {/* Résumé d'outil (100 % frontend, ~100 chars ; title = texte complet) */}
          {summary.text && (
            <>
              <span className="text-hacker-text-dim/40" aria-hidden="true">·</span>
              <span
                className={`${failed ? "text-red-300" : "text-hacker-text-bright/80"} truncate max-w-[380px]`}
                title={summary.text}
              >
                {summary.text}
              </span>
            </>
          )}
          {running && <ToolCallTimer startedAt={toolCall.startedAt} />}
          {finishedDuration !== undefined && (
            <span className="text-hacker-text-dim/60 tabular-nums">{formatToolDuration(finishedDuration)}</span>
          )}
        </>
      }
    >
      {hasOutput ? (
        <>
          <div className="text-[0.625rem] text-hacker-text-dim/60 mb-0.5">
            {t('chat.toolOutput')} · {t('chat.toolOutputChars', formatChars(toolCall.output.length))}
          </div>
          <pre ref={preRef} className="font-mono text-xs max-h-40 overflow-y-auto whitespace-pre-wrap break-words border border-hacker-border/40 rounded bg-hacker-bg/40 p-2 text-hacker-text-bright/90">
            {lastLines}
          </pre>
        </>
      ) : null}
    </CollapsibleBlock>
  );
});

// ── LOT 3 : blocs de timeline de l'historique ────────────────────────────────
// Ces trois composants rendent À LEUR DATE des éléments autrefois mal placés ou
// fusionnés. Ils suivent la même règle de repli que ToolCallRow (lot 1) :
// réglage global + override utilisateur + auto-dépli des erreurs, via
// CollapsibleBlock/useCollapsible.

// Résultat d'outil ORPHELIN (toolCall absent de l'historique, ex. antérieur à
// une compaction). Réutilise les résumés d'outils (lot 1) sur les details
// historiques (isError, diff… ; durées absentes → omises).
export const ToolResultRow = memo(function ToolResultRow({ message }: { message: DisplayMessage }) {
  const { t } = useTranslation();
  const tr = message.toolResult!;
  // Libellé « outil indisponible » localisé (le helper pur ne connaît pas la langue).
  const summaryLabels = useMemo<ToolSummaryLabels>(
    () => ({ unavailableTool: (d) => t(UNAVAILABLE_TOOL_LABEL_KEYS[d.kind], d.toolName) }),
    [t],
  );
  const summary = useMemo(
    () => buildToolSummaryFromCall(tr, undefined, summaryLabels),
    [tr, summaryLabels],
  );
  const hasOutput = !!tr.output && tr.output.trim().length > 0;
  const failed = summary.failed;
  const blockId = `${message.id}:toolresult`;
  const { expanded } = useCollapsible(blockId, failed);
  const preRef = useRef<HTMLPreElement>(null);
  // Aperçu : les 8 dernières lignes (tail -f) ; auto-scroll bas à l'ouverture.
  const lastLines = useMemo(() => {
    if (!hasOutput) return "";
    return tr.output.split("\n").slice(-8).join("\n");
  }, [tr.output, hasOutput]);
  useEffect(() => {
    if (expanded && preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [tr.output, expanded]);

  return (
    <div className="flex justify-start mb-3">
      <div className="max-w-[95%] border border-dashed border-hacker-border rounded bg-hacker-surface/40 px-3 py-1.5">
        <CollapsibleBlock
          blockId={blockId}
          isError={failed}
          contentClassName="mt-1.5"
          title={hasOutput ? t('chat.collapseTool') : undefined}
          headerClassName={`inline-flex items-center gap-1 text-[0.6875rem] font-mono leading-tight text-left min-w-0 ${failed ? "text-red-400" : "text-hacker-text-dim"}`}
          chevronPosition="right"
          header={
            <>
              <span>{failed ? "❌" : "🧩"}</span>
              <span className="font-bold">{shortName(tr.name)}</span>
              <span className="text-hacker-text-dim/40" aria-hidden="true">—</span>
              <span className="text-hacker-text-dim">{t('chat.toolResultLabel')}</span>
              {summary.text && (
                <>
                  <span className="text-hacker-text-dim/40" aria-hidden="true">·</span>
                  <span className={`${failed ? "text-red-300" : "text-hacker-text-bright/80"} truncate max-w-[380px]`} title={summary.text}>
                    {summary.text}
                  </span>
                </>
              )}
            </>
          }
        >
          {hasOutput ? (
            <pre ref={preRef} className="font-mono text-xs max-h-40 overflow-y-auto whitespace-pre-wrap break-words border border-hacker-border/40 rounded bg-hacker-bg/40 p-2 text-hacker-text-bright/90">
              {lastLines}
            </pre>
          ) : null}
        </CollapsibleBlock>
      </div>
    </div>
  );
});

// Exécution bash (commande, sortie complète repliable, exitCode, cancelled).
const BashExecutionRow = memo(function BashExecutionRow({ message }: { message: DisplayMessage }) {
  const { t } = useTranslation();
  const bash = message.bashExecution!;
  const failed = bash.cancelled === true || (typeof bash.exitCode === "number" && bash.exitCode !== 0);
  const hasOutput = !!bash.output && bash.output.trim().length > 0;
  const blockId = `${message.id}:bash`;
  const { expanded } = useCollapsible(blockId, failed);
  const preRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (expanded && preRef.current) preRef.current.scrollTop = 0;
  }, [expanded]);

  return (
    <div className="flex justify-start mb-3">
      <div className="max-w-[95%] border border-hacker-border rounded bg-hacker-bg/40 px-3 py-1.5">
        <CollapsibleBlock
          blockId={blockId}
          isError={failed}
          contentClassName="mt-1.5"
          title={hasOutput ? t('chat.collapseTool') : undefined}
          headerClassName={`inline-flex items-center gap-1 text-[0.6875rem] font-mono leading-tight text-left min-w-0 ${failed ? "text-red-400" : "text-hacker-text-dim"}`}
          chevronPosition="right"
          header={
            <>
              <span>{failed ? "❌" : "$ "}</span>
              <span className="text-hacker-text-dim">{t('chat.bashExecutionLabel')}</span>
              <span className="text-hacker-text-dim/40" aria-hidden="true">—</span>
              <span className="text-hacker-text-bright/80 truncate max-w-[420px]" title={bash.command}>{bash.command}</span>
              {bash.cancelled && (
                <span className="text-hacker-warn">· {t('chat.bashCancelled')}</span>
              )}
              {typeof bash.exitCode === "number" && (
                <span className="text-hacker-text-dim/60 tabular-nums">· {t('chat.bashExit', bash.exitCode)}</span>
              )}
            </>
          }
        >
          {hasOutput ? (
            <pre ref={preRef} className="font-mono text-xs max-h-40 overflow-y-auto whitespace-pre-wrap break-words border border-hacker-border/40 rounded bg-hacker-bg/40 p-2 text-hacker-text-bright/90">
              {bash.output}
            </pre>
          ) : null}
        </CollapsibleBlock>
      </div>
    </div>
  );
});

// Compaction de conversation : en-tête lisible (tokens libérés) + résumé dans
// un bloc repliable, À SA DATE (remplace « *Conversation compacted* »).
const CompactionRow = memo(function CompactionRow({ message }: { message: DisplayMessage }) {
  const { t } = useTranslation();
  const comp = message.compaction!;
  const hasSummary = !!comp.summary && comp.summary.trim().length > 0;
  const blockId = `${message.id}:compaction`;

  return (
    <div className="flex justify-start mb-3">
      <div className="max-w-[95%] border border-hacker-accent/30 rounded bg-hacker-accent/5 px-3 py-1.5">
        <CollapsibleBlock
          blockId={blockId}
          contentClassName="mt-1.5"
          title={hasSummary ? t('chat.compactionSummaryLabel') : undefined}
          headerClassName="inline-flex items-center gap-1 text-[0.6875rem] font-mono leading-tight text-left min-w-0 text-hacker-accent/90"
          chevronPosition="right"
          header={
            <>
              <span>🗜</span>
              <span className="font-bold">{t('chat.compactionLabel')}</span>
              {typeof comp.tokensBefore === "number" && (
                <>
                  <span className="text-hacker-text-dim/40" aria-hidden="true">—</span>
                  <span className="text-hacker-text-dim">{t('chat.compactionFreed', comp.tokensBefore)}</span>
                </>
              )}
            </>
          }
        >
          {hasSummary ? (
            <div className="text-xs text-hacker-text-bright/90 whitespace-pre-wrap break-words border border-hacker-border/40 rounded bg-hacker-bg/40 p-2">
              {comp.summary}
            </div>
          ) : null}
        </CollapsibleBlock>
      </div>
    </div>
  );
});

// ── Contenu markdown d'un message assistant (perf) ───────────────────────
// Isolé pour pouvoir appeler useThrottledValue (hook) sans violer les règles
// des hooks dans le map de messages. Le contenu du message EN STREAMING est
// throttlé (re-parse markdown limité à ~45ms) ; les messages finis gardent
// leur contenu direct. Le curseur cursor-blink reste rendu indépendamment.
// `streaming` est transmis au rendu markdown partagé : il désactive la
// coloration des blocs de code tant que le message n'est pas terminé.
const AssistantContent = memo(function AssistantContent({ content, isStreaming }: { content: string; isStreaming: boolean }) {
  const display = isStreaming ? useThrottledValue(content, 45) : content;
  return <MarkdownContent content={display} streaming={isStreaming} />;
});

// ── (chronologie) Segments d'affichage d'un message assistant ─────────────
// Si le message porte `blocks` (ordre réel d'écriture capturé au streaming ou
// reconstruit depuis content[] en historique), on rend DANS CET ORDRE : texte →
// outil → texte → réflexion… C'est LE correctif « fil chronologique » (avant,
// le rendu regroupait par type et affichait un appel d'outil AVANT le texte qui
// l'avait précédé). Repli sur l'ancien regroupement par type si `blocks` est
// absent (messages en cache antérieurs au correctif).
function assistantSegments(msg: DisplayMessage): AssistantBlock[] {
  if (msg.blocks && msg.blocks.length > 0) {
    // Sécurité : tout toolCall non référencé par un bloc est ajouté en fin
    // (on ne perd jamais silencieusement une action).
    const referenced = new Set(
      msg.blocks
        .filter((b): b is Extract<AssistantBlock, { kind: "toolCall" }> => b.kind === "toolCall")
        .map((b) => b.toolCallId),
    );
    const extras: AssistantBlock[] = msg.toolCalls
      .filter((tc) => !referenced.has(tc.id))
      .map((tc) => ({ kind: "toolCall" as const, toolCallId: tc.id }));
    return extras.length > 0 ? [...msg.blocks, ...extras] : msg.blocks;
  }
  const segs: AssistantBlock[] = [];
  if (msg.thinking) segs.push({ kind: "thinking", text: msg.thinking });
  for (const tc of msg.toolCalls) segs.push({ kind: "toolCall", toolCallId: tc.id });
  if (msg.content) segs.push({ kind: "text", text: msg.content });
  return segs;
}

const AssistantGroup = memo(function AssistantGroup({ messages, onRetry }: { messages: DisplayMessage[]; onRetry?: (anchorId: string) => void }) {
  const { t } = useTranslation();
  let totalUsage: {input:number;output:number;cost:{total:number}} | undefined; let isStreaming = false;
  for (const msg of messages) {
    if (msg.usage) totalUsage = totalUsage ? {input:totalUsage.input+msg.usage.input,output:totalUsage.output+msg.usage.output,cost:{total:totalUsage.cost.total+msg.usage.cost.total}} : msg.usage;
    if (msg._streaming) isStreaming = true;
  }
  const hasMultiple = messages.length > 1;
  // (C1) Regroupement pur des tentatives ratées du tour (un seul bloc pour N
  // tentatives ; note sous le message réussi si une reprise a fonctionné).
  const items = useMemo(() => groupProviderFailures(messages), [messages]);

  return (
    <div className="flex justify-start mb-3">
      <div className={`max-w-[95%] bg-hacker-surface border rounded-r-lg rounded-bl-lg overflow-hidden ${isStreaming ? "border-hacker-accent/50 shadow-[0_0_8px_rgba(var(--accent-rgb),0.15)]" : "border-hacker-border"}`}>
        {/* Header */}
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-hacker-border/50 bg-hacker-bg/30">
          <span className="text-[0.6875rem] text-hacker-accent font-bold tracking-wider">{isStreaming ? t('chat.streaming') : t('chat.response')}</span>
          {messages[0]?.timestamp && <span className="text-[0.6875rem] text-hacker-text-dim">{formatTime(messages[0].timestamp)}</span>}
          {totalUsage && <span className="text-[0.6875rem] text-hacker-text-dim">{totalUsage.input+totalUsage.output} tok</span>}
          <div className="flex-1" />
          {isStreaming && <span className="w-2 h-2 rounded-full bg-hacker-accent animate-pulse" />}
        </div>

        {/* Messages in chronological order. Regroupement (C1) : les tentatives
            ratées CONSÉCUTIVES d'un même tour sont fusionnées en UNE carte
            d'erreur ; si une reprise a réussi, elles deviennent une note
            repliable SOUS le message réussi (jamais un échec affiché). */}
        {items.map((item, i) => {
          if (item.kind === "failures") {
            return (
              <div key={`pf-${item.run.anchorId}`} className="px-3 py-2">
                <ProviderErrorCard run={item.run} onRetry={onRetry ? () => onRetry(item.run.anchorId) : undefined} />
              </div>
            );
          }
          const msg = item.message;
          const isFirst = i === 0;
          const showThinking = !!msg.thinking;
          const showContent = !!msg.content;
          // Only add a visual separator between messages that have substantial content
          // (thinking or response). Tool-only messages flow inline with the previous block.
          const hasSubstantialContent = showThinking || showContent;
          // LOT 1 : turn LLM échoué (BUG-68) → auto-dépli forcé des blocs de
          // détail portés par ce message (réflexion, sorties d'outils).
          const turnFailed = msg.stopReason === "error" || !!msg.errorMessage;
          // Segments DANS L'ORDRE du tableau content[] (chronologie réelle).
          const segs = assistantSegments(msg);
          // Dernier tool call EN COURS du message (celui qui streame) :
          // c'est lui qui est « dernier actif » → aperçu déplié par défaut.
          let lastActiveIdx = -1;
          for (let k = 0; k < msg.toolCalls.length; k++) {
            if (msg.toolCalls[k].isStreaming) lastActiveIdx = k;
          }
          const tcById = new Map(msg.toolCalls.map((tc, idx) => [tc.id, { tc, idx }]));
          // Regroupement d'AFFICHAGE des appels identiques CONSÉCUTIFS (×N),
          // calculé ici — au RENDU, dans l'ordre réel des segments — et jamais
          // dans le réducteur (pi-events.ts ignore tout du regroupement, et
          // DisplayMessage n'est pas modifié). Une entrée non-outil du fil
          // (texte, réflexion) coupe le groupe ; un bloc `delegate` (pseudo bloc
          // sous-agent) ne fusionne jamais.
          const toolGroups = indexToolCallGroups(
            groupToolCalls(
              segs.map((s) => (s.kind === "toolCall" ? tcById.get(s.toolCallId)?.tc ?? null : null)),
              { breakOn: (call) => call.name === "delegate" },
            ),
          );
          const showThinkingPlaceholder = msg._streaming && segs.length === 0;

          return (
            <div key={msg.id} className={hasMultiple && !isFirst && hasSubstantialContent ? "border-t border-hacker-border/30" : ""}>
              {/* BUG-68 amélioré (C2) : erreur FOURNISSEUR traduite en clair +
                  bouton Réessayer + détail brut repliable (au lieu du pavé
                  rouge brut, dupliqué par tentative). */}
              {turnFailed && (
                <div className="px-3 py-2">
                  <ProviderErrorCard
                    run={buildProviderErrorRun([msg])}
                    onRetry={onRetry ? () => onRetry(msg.id) : undefined}
                  />
                </div>
              )}
              {/* ── Blocs rendus DANS L'ORDRE CHRONOLOGIQUE du message ──
                  (texte → réflexion → outil → texte…). Un bloc `delegate` est
                  rendu en pseudo bloc sous-agent (LOT 1). AUTO-DÉPLI : le
                  DERNIER outil EN COURS du message streame déplié (tail -f). */}
              {segs.map((seg, si) => {
                if (seg.kind === "thinking") {
                  // Bloc de réflexion vide en historique → rien à montrer.
                  if (!seg.text.trim() && !msg._streaming) return null;
                  // Thinking — repli piloté par CollapseProvider (précédence :
                  // override > auto-repli réflexion consommée > erreur > réglage) ;
                  // textStarted = contenu non vide → auto-repli TRANSITOIRE.
                  return (
                    <div key={`th-${si}`} className="px-3 py-2">
                      <ThinkingBlock
                        thinking={seg.text}
                        blockId={`${msg.id}:thinking:${si}`}
                        isError={turnFailed}
                        isStreaming={!!msg._streaming}
                        textStarted={!!msg.content}
                        thinkingDurationMs={msg.thinkingDurationMs}
                      />
                    </div>
                  );
                }
                if (seg.kind === "text") {
                  if (!seg.text.trim() && !msg._streaming) return null;
                  const isLastSegment = si === segs.length - 1;
                  return (
                    <div key={`tx-${si}`} className="px-3 py-2 prose-hacker">
                      <AssistantContent content={seg.text} isStreaming={!!msg._streaming} />
                      {msg._streaming && isLastSegment && <span className="cursor-blink" />}
                    </div>
                  );
                }
                // toolCall — retrouve le toolCall réel par id (ordre du bloc).
                const entry = tcById.get(seg.toolCallId);
                if (!entry) return null;
                const { tc, idx } = entry;
                // ×N : seul le PREMIER appel d'un groupe de ≥ 2 affiche le
                // compteur (un appel isolé garde le rendu d'origine).
                const groupMeta = toolGroups.get(tc.id);
                return (
                  <div key={`tc-${seg.toolCallId}`} className="px-3 flex flex-col gap-1.5 py-1.5">
                    {tc.name === "delegate" ? (
                      <SubAgentBlock
                        toolCall={tc}
                        blockId={`${msg.id}:delegate:${tc.id}`}
                      />
                    ) : (
                      <ToolCallRow
                        toolCall={tc}
                        blockId={`${msg.id}:tool:${tc.id}`}
                        turnFailed={turnFailed}
                        isLastRunning={idx === lastActiveIdx}
                        groupCount={groupMeta?.leader ? groupMeta.count : 1}
                      />
                    )}
                  </div>
                );
              })}

              {/* Placeholder de streaming tant qu'aucun bloc n'existe. */}
              {showThinkingPlaceholder && (
                <div className="px-3 py-2 prose-hacker">
                  <span className="text-hacker-text-dim italic text-sm">{t('chat.thinking')}</span>
                </div>
              )}

              {/* Reprise RÉUSSIE (C1) : les tentatives ratées qui précèdent ce
                  message réussi sont regroupées en note repliable SOUS lui. */}
              {item.failedAttemptsBefore && (
                <div className="px-3 pb-2">
                  <RetriedSuccessNote run={item.failedAttemptsBefore} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});

// ── ChatInputArea — saisie + ligne d'état (raccourcis, git, activité) ──
const ChatInputArea = memo(function ChatInputArea({ onSend, onAbort, isStreaming, streamingStalled, subAgentActive, activity, gitBranch, projectId, setError, onKeystroke }: {
  onSend: (text:string, attachments:Attachment[]) => void; onAbort: () => void; isStreaming: boolean; streamingStalled?: boolean;
  subAgentActive?: boolean; activity?: Activity | null;
  gitBranch?: string; projectId: string; setError: (e:string) => void;
  onKeystroke?: (latency: number) => void;
}) {
  const { t } = useTranslation();
  const [input, setInput] = useState(""); const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isDragOver, setIsDragOver] = useState(false); const inputRef = useRef<HTMLTextAreaElement>(null); const fileInputRef = useRef<HTMLInputElement>(null);


  const processFile = useCallback(async (file: File) => {
    if (attachments.length >= 10) { setError(t('upload.maxFiles')); return; }
    const category = categorizeFile(file.type||"application/octet-stream", file.name);
    if (file.size > 100*1024*1024) { setError(t('upload.tooLarge', formatFileSize(file.size))); return; }
    const uid = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const localPreview = category==="image" ? URL.createObjectURL(file) : undefined;
    setAttachments(prev => [...prev, { id:uid, name:file.name, mimeType:file.type||"application/octet-stream", size:file.size, category, data:"", preview:localPreview, uploadStatus:"uploading" }]);
    try {
      const fd = new FormData(); fd.append("files", file); fd.append("projectId", projectId);
      const r = await fetch("/api/attachments/upload", { method:"POST", body:fd });
      if (!r.ok) { const ed = await r.json().catch(()=>({error:t('upload.failed')})); throw new Error(ed.error||t('upload.failedWith', r.status)); }
      const data = await r.json(); const uploaded = data.attachments?.[0];
      if (!uploaded) throw new Error(t('upload.noData'));
      setAttachments(prev => prev.map(a => a.id===uid ? {...a, attachmentId:uploaded.id, uploadStatus:"done", preview:a.preview||URL.createObjectURL(file)} : a));
    } catch (err: any) {
      setAttachments(prev => prev.map(a => a.id===uid ? {...a, uploadStatus:"error", uploadError:err.message} : a));
      setError(t('upload.failedWith', err.message));
    }
  }, [attachments.length, setError, projectId, t]);

  const handleSendClick = useCallback(() => {
    const txt = input.trim();
    if (!txt && attachments.length===0) return;
    onSend(input, attachments);
    setInput("");
    setAttachments([]);
    if (inputRef.current) inputRef.current.style.height = 'auto';
  }, [input, attachments, onSend]);


  // Comportement clavier (uniformisé avec Blobby et Yuki, règle portée par la
  // brique holaf `HolafChatComposer.resolveSubmitKey`) :
  //   Entrée            → envoyer
  //   Maj+Entrée        → retour à la ligne (défaut du textarea, non intercepté)
  //   Ctrl/Méta+Entrée  → envoyer (commodité)
  //   composition IME   → JAMAIS d'envoi (la touche valide la composition ;
  //                       certains moteurs rapportent keyCode 229 sans
  //                       `isComposing`, d'où les deux gardes)
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== "Enter") return;
    if (e.nativeEvent?.isComposing || (e.nativeEvent as any)?.keyCode === 229) return;
    if (e.shiftKey) return;
    e.preventDefault();
    handleSendClick();
  }, [handleSendClick]);
  const handleDrop = useCallback((e: React.DragEvent) => { e.preventDefault(); setIsDragOver(false); for (const f of Array.from(e.dataTransfer.files)) processFile(f); }, [processFile]);
  const handlePaste = useCallback((e: React.ClipboardEvent) => { for (const item of e.clipboardData.items) { if (item.type.startsWith("image/")) { const b = item.getAsFile(); if (b) processFile(b); } } }, [processFile]);
  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => { if (e.target.files) for (const f of Array.from(e.target.files)) processFile(f); }, [processFile]);

  return (
    <div className="border-t border-hacker-border-bright bg-hacker-surface p-3" onDrop={handleDrop} onDragOver={e=>{e.preventDefault();setIsDragOver(true)}} onDragLeave={()=>setIsDragOver(false)} onPaste={handlePaste}>
      {isDragOver && <div className="absolute inset-0 flex items-center justify-center bg-hacker-bg/80 z-20"><div className="text-hacker-accent text-2xl glitch">{t('chat.dropFiles')}</div></div>}
      {attachments.length > 0 && <div className="flex gap-2 mb-2 flex-wrap">{attachments.map(att => <div key={att.id} className={`flex items-center gap-1.5 text-xs border px-2 py-1.5 rounded group ${att.uploadStatus==="error"?"bg-red-500/10 border-red-500/50":att.uploadStatus==="uploading"?"bg-hacker-accent/10 border-hacker-accent/30 animate-pulse":"bg-hacker-border/40 border-hacker-border"}`}>{att.uploadStatus==="uploading"?<span className="text-hacker-accent animate-spin">⏳</span>:att.uploadStatus==="error"?<span className="text-red-400">⚠️</span>:att.category==="image"&&att.preview?<img src={att.preview} alt={att.name} className="w-8 h-8 object-cover rounded" />:<span className="text-hacker-accent">{getFileExtensionIcon(att.category,att.name)}</span>}<span className="truncate max-w-[120px]">{att.name}</span><span className="text-hacker-text-dim">{formatFileSize(att.size)}</span>{att.uploadStatus==="done"&&<span className="text-green-400 text-[9px]">✓</span>}{att.uploadStatus==="error"&&att.uploadError&&<span className="text-red-400 text-[9px] truncate max-w-[100px]" title={att.uploadError}>❌</span>}<button onClick={()=>setAttachments(prev=>prev.filter(a=>a.id!==att.id))} className="text-hacker-text-dim hover:text-hacker-error ml-1" title={t('chat.removeAttachment')} aria-label={t('chat.removeAttachment')}><HolafIcon name="x" size={12}/></button></div>)}</div>}
      <ChatStatusLine
        gitBranch={gitBranch}
        isStreaming={isStreaming}
        streamingStalled={streamingStalled}
        subAgentActive={subAgentActive}
        activity={activity}
      />
      <div className="flex gap-2">
        <textarea
          ref={inputRef}
          value={input}
          onChange={e => {
            const keystrokeTs = performance.now();
            setInput(e.target.value);
            // Auto-resize the textarea as the user types. We use rAF to defer
            // the height calculation to the next frame so it never blocks the
            // input event. `field-sizing: content` (CSS, modern browsers) would
            // do this for free but isn't supported in Firefox yet.
            const t = e.target;
            if (t) {
              requestAnimationFrame(() => {
                t.style.height = 'auto';
                t.style.height = Math.min(t.scrollHeight, 200) + 'px';
              });
            }
            if (onKeystroke) {
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  onKeystroke(performance.now() - keystrokeTs);
                });
              });
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={isStreaming ? t('chat.queueMessage') : t('chat.typeMessage')}
          className="input-hacker flex-1 resize-none overflow-y-auto"
          rows={2}
          style={{ minHeight: '3rem', maxHeight: '10rem' }}
        />
        <div className="flex flex-col gap-1">
          <button onClick={handleSendClick} className="btn-hacker flex-1 px-4" disabled={!input.trim()&&attachments.length===0}>{isStreaming ? t('chat.steer') : t('chat.send')}</button>
          <div className="flex gap-1"><button onClick={()=>fileInputRef.current?.click()} className="btn-hacker px-2 text-xs" title={t('chat.attachFiles')} aria-label={t('chat.attachFiles')}><HolafIcon name="paperclip" size={14}/></button>{isStreaming&&<button onClick={onAbort} className="btn-hacker danger px-4 text-xs">{t('chat.abort')}</button>}</div>
        </div>
      </div>
      <input ref={fileInputRef} type="file" multiple accept="image/*,text/*,application/json,application/xml,application/javascript,application/x-shellscript,.js,.ts,.tsx,.jsx,.py,.rb,.rs,.go,.java,.kt,.swift,.c,.cpp,.h,.hpp,.cs,.php,.sh,.bash,.sql,.yaml,.yml,.toml,.ini,.cfg,.env,.md,.txt,.log,.css,.scss,.less,.html,.svg" onChange={handleFileSelect} className="hidden"/>
    </div>
  );
});

// ── Debug Overlay (Ctrl+Shift+D) ────────────────────────────────
// Polls perf data on its own with setInterval — does NOT cause parent re-renders.
// Uses PerformanceObserver to capture long tasks blocking the main thread.

interface DebugStats {
  renderCount: number;
  msgUpdates: number;
  msgUpdateInterval: number;
  isMessagesStale: boolean;
  messagesCount: number;
  isStreaming: boolean;
  keystrokeLatency: number[];
}

interface LongTaskEntry {
  duration: number;
  name: string;
  startTime: number;
}

interface DebugOverlayProps {
  getStats: () => DebugStats;
}

function DebugOverlay({ getStats }: DebugOverlayProps) {
  const [stats, setStats] = useState<DebugStats>(() => getStats());
  const [longTasks, setLongTasks] = useState<LongTaskEntry[]>([]);
  const [domNodes, setDomNodes] = useState(0);
  const [eventLoopLag, setEventLoopLag] = useState(0);

  // ── PerformanceObserver: capture long tasks (>50ms) that block the main thread ──
  useEffect(() => {
    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const newTasks: LongTaskEntry[] = entries.map(e => ({
          duration: Math.round(e.duration),
          name: e.name,
          startTime: Math.round(e.startTime),
        }));
        setLongTasks(prev => [...prev.slice(-19), ...newTasks]);
      });
      observer.observe({ type: 'longtask', buffered: true });
    } catch {
      // PerformanceObserver.longtask not supported
    }
    return () => { observer?.disconnect(); };
  }, []);

  // ── Event loop lag detector: one setTimeout(0) measure per second ──
  // Previous version used setTimeout(0) in a tight loop causing ~250 re-renders/sec
  // which flooded Firefox's Cycle Collector.
  useEffect(() => {
    let running = true;
    const measure = () => {
      if (!running) return;
      const start = performance.now();
      setTimeout(() => {
        if (!running) return;
        const lag = Math.round(performance.now() - start);
        setEventLoopLag(lag);
        // Wait 1s before next measure, not 0ms
        setTimeout(() => { if (running) measure(); }, 1000);
      }, 0);
    };
    measure();
    return () => { running = false; };
  }, []);

  // ── Poll stats + DOM node count every 500ms ──
  useEffect(() => {
    const interval = setInterval(() => {
      setStats(getStats());
      setDomNodes(document.querySelectorAll('*').length);
    }, 500);
    return () => clearInterval(interval);
  }, [getStats]);

  const { renderCount, msgUpdates, msgUpdateInterval, isMessagesStale, messagesCount, isStreaming, keystrokeLatency } = stats;
  const msgUpdateRate = msgUpdateInterval > 0 ? Math.round(1000 / msgUpdateInterval) : 0;
  const recentLatency = keystrokeLatency.slice(-5);
  const displayLatency = keystrokeLatency.slice(-20);
  const avgLatency = recentLatency.length > 0
    ? Math.round(recentLatency.reduce((a, b) => a + b, 0) / recentLatency.length)
    : 0;
  const maxLatency = recentLatency.length > 0
    ? Math.round(Math.max(...recentLatency))
    : 0;

  const recentTasks = longTasks.slice(-10);
  const avgTaskDuration = recentTasks.length > 0
    ? Math.round(recentTasks.reduce((a, b) => a + b.duration, 0) / recentTasks.length)
    : 0;
  const maxTaskDuration = recentTasks.length > 0
    ? Math.round(Math.max(...recentTasks.map(t => t.duration)))
    : 0;

  return (
    <div className="fixed bottom-12 left-2 z-[9999] bg-hacker-bg/90 border border-hacker-accent/40 text-[10px] font-mono leading-tight p-2 rounded shadow-lg shadow-hacker-accent/10"
      style={{ width: "280px", backdropFilter: "blur(4px)" }}>
      <div className="text-hacker-accent font-bold mb-1 tracking-wider">⚡ DEBUG</div>
      <div className="space-y-0.5 text-hacker-text-dim">
        <div className="flex justify-between">
          <span>Renders</span>
          <span className="text-hacker-text-bright">{renderCount}</span>
        </div>
        <div className="flex justify-between">
          <span>DOM nodes</span>
          <span className={domNodes > 5000 ? "text-hacker-warn font-bold" : "text-hacker-text-bright"}>{domNodes.toLocaleString()}{domNodes > 5000 ? " ⚠" : ""}</span>
        </div>
        <div className="flex justify-between">
          <span>Msg count (total/visible)</span>
          <span className="text-hacker-text-bright">{messagesCount}</span>
        </div>
        <div className="flex justify-between">
          <span>Msg updates</span>
          <span className="text-hacker-text-bright">{msgUpdates}</span>
        </div>
        <div className="flex justify-between">
          <span>Streaming</span>
          <span className={isStreaming ? "text-hacker-accent" : "text-hacker-text-dim"}>
            {isStreaming ? "●" : "○"}
          </span>
        </div>
        <div className="flex justify-between">
          <span>Deferred stale</span>
          <span className={isMessagesStale ? "text-hacker-warn" : "text-green-400"}>
            {isMessagesStale ? "yes" : "no"}
          </span>
        </div>

        <div className="border-t border-hacker-border/30 my-1" />
        <div className="text-hacker-accent text-[9px]">⌨ Input latency</div>
        <div className="flex justify-between">
          <span>Avg / Max</span>
          <span className={avgLatency > 16 ? "text-hacker-warn font-bold" : "text-hacker-text-bright"}>
            {avgLatency}ms / {maxLatency}ms
          </span>
        </div>
        <div className="flex gap-0.5 mt-0.5" style={{ height: "8px" }}>
          {displayLatency.map((lat, i) => {
            const h = Math.min(8, Math.round(lat / 20 * 8));
            return <div key={i} className="w-1.5 rounded-sm"
              style={{ height: `${h}px`, alignSelf: "flex-end", background: lat > 50 ? "var(--error)" : lat > 16 ? "var(--warn)" : "var(--accent)" }} />;
          })}
        </div>

        <div className="border-t border-hacker-border/30 my-1" />
        <div className="text-hacker-accent text-[9px]">🧵 Event loop lag</div>
        <div className="flex justify-between">
          <span>setTimeout(0) delay</span>
          <span className={eventLoopLag > 50 ? "text-hacker-warn font-bold" : eventLoopLag > 16 ? "text-hacker-warn" : "text-green-400"}>
            {eventLoopLag}ms
          </span>
        </div>

        <div className="border-t border-hacker-border/30 my-1" />
        <div className="text-hacker-accent text-[9px]">{"🚫 Long tasks (>50ms)"}</div>
        <div className="flex justify-between">
          <span>Count / Avg / Max</span>
          <span className={recentTasks.length > 0 ? "text-hacker-warn" : "text-green-400"}>
            {recentTasks.length} / {avgTaskDuration}ms / {maxTaskDuration}ms
          </span>
        </div>
        {recentTasks.length > 0 && (
          <div className="mt-0.5 max-h-[60px] overflow-y-auto" style={{ fontSize: "8px" }}>
            {recentTasks.map((t, i) => (
              <div key={i} className="flex justify-between" style={{ color: t.duration > 100 ? "var(--error)" : "var(--warn)" }}>
                <span>{t.name}</span>
                <span>{t.duration}ms @{t.startTime}</span>
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-hacker-border/30 my-1" />
        <div className="text-[8px] text-hacker-text-dim/50">Ctrl+Shift+D pour fermer</div>
      </div>
    </div>
  );
}
