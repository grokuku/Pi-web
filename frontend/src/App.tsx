import { useState, useEffect, useCallback, useRef, Component, type ReactNode } from "react";
import { useWebSocket } from "./hooks/useWebSocket";
import { useIsMobile } from "./hooks/useMediaQuery";
import { Sidebar } from "./components/Sidebar/Sidebar";
import { StatusBar } from "./components/StatusBar/StatusBar";
import { ChatView } from "./components/Chat/ChatView";
import { TerminalView } from "./components/Terminal/TerminalView";
import { FileExplorer } from "./components/Files/FileExplorer";
import { SkillsPanel } from "./components/Skills/SkillsPanel";
import { DesignPanel } from "./components/Design/DesignPanel";
import { WelcomeView } from "./components/Sidebar/WelcomeView";
import { AddProjectModal } from "./components/Modals/AddProjectModal";
import { SettingsModal } from "./components/Modals/SettingsModal";
import { UsageStatsModal } from "./components/Modals/UsageStatsModal";
import { Graph3DModal } from "./components/Modals/Graph3DModal";
import { CbmStatsModal } from "./components/Modals/CbmStatsModal";
import { PiLogo } from "./components/common/PiLogo";
import { HolafIcon } from "./components/icons/HolafIcon";
import { ModelQuickSwitch } from "./components/Header/ModelQuickSwitch";
import { MobileHeaderMenu } from "./components/Header/MobileHeaderMenu";
import { ThemePicker } from "./components/Header/ThemePicker";
import { Window } from "./components/common/Window";
import { PreviewWindow } from "./components/Preview/PreviewWindow";
import { LayoutRenderer, loadPersistedLayout, savePersistedLayout } from "./components/Layout/LayoutRenderer";
import type { Project, PanelId, Activity } from "./types";
import { I18nProvider, useTranslation, getT } from "./i18n";
import { hasOpenOverlay } from "./hooks/useOverlayStack";
import { initToastTheme, toast } from "./utils/holaf-toast";
import { applyPiWebTheme, persistThemeName, readSavedThemeName, THEME_STORAGE_KEY, type PiWebThemeId } from "./theme/pi-web-theme";
import { getPreviewMode, setPreviewMode, onPreviewModeChange, loadLastPreview, saveLastPreview, popupFeatures, type PreviewMode, type LastPreview } from "./utils/preview-mode";
import { mergeServerSessionState, clientTimeZone, fetchProjectSession } from "./utils/session-sync";
import { applyContextUsage, EMPTY_CONTEXT_STATS, type ContextStats } from "./utils/context-usage";
import { readPersistedSidebarWidth, readPersistedZoom } from "./utils/persisted-layout";
import { useHasActiveSubAgentRun } from "./stores/subagentRuns";
import { parseProjectActivityEvent, parseActivitySnapshot } from "./stores/projectActivity";

// ── Error boundary to prevent white/dark screen of death ──
class ErrorBoundary extends Component<{children: ReactNode}, {hasError: boolean; error: string}> {
  state = { hasError: false, error: "" };
  static getDerivedStateFromError(e: Error) { return { hasError: true, error: e.message }; }
  render() {
    if (this.state.hasError) {
      const t = getT();
      return (
        <div className="h-screen w-screen bg-hacker-bg text-hacker-accent flex flex-col items-center justify-center gap-4 p-8 font-mono text-sm">
          <div className="text-4xl">⚠</div>
          <div className="text-hacker-accent font-bold">{t('error.renderError')}</div>
          <pre className="text-hacker-error text-xs max-w-[37.5rem] overflow-auto whitespace-pre-wrap">{this.state.error}</pre>
          <button onClick={() => this.setState({hasError: false, error: ""})} className="btn-hacker">
            {t('error.retry')}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// ── Per-project session state ──────────────────────
interface ProjectSessionState {
  isStreaming: boolean;
  session: any;
  // `tokens`/`contextPercent` à null = taille du contexte INCONNUE (juste après
  // une compaction) — cf. utils/context-usage.ts.
  stats: ContextStats | null;
  activity: Activity | null;  // activité en cours (StatusBar), dérivée des pi_event
  lastEventAt: number;  // timestamp of last pi_event received (0 = never)
  // Canal STATUT serveur (`project_activity`, cf. stores/projectActivity.ts) :
  // true = le serveur voit un run en cours pour ce projet, false = il n'en voit
  // aucun, undefined = pas encore reçu. Seule source EXACTE pour un projet
  // qu'on ne regarde plus (il ne reçoit plus ses pi_event depuis l'unsubscribe).
  serverActive?: boolean;
}

function App() {
  const { t } = useTranslation();
  // queueSize : messages en attente dans la file WS (Lot B) — exposé à ChatView
  const { connected, send, on, queueSize } = useWebSocket();
  const isGecko = typeof navigator !== 'undefined' && /Gecko\//.test(navigator.userAgent);

  // ── State ──
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return (saved === "light" || saved === "dark") ? saved : "dark";
  });
  // Thème choisi (nouvelle notion, ex-« accent ») : `readSavedThemeName` joue
  // aussi la MIGRATION de l'ancienne clé `pi-web-accent` (idempotente : au boot,
  // `initPiWebTheme()` l'a déjà faite). Repli garanti : Matrix.
  const [themeName, setThemeName] = useState<PiWebThemeId>(readSavedThemeName);
  const [scanlines, setScanlines] = useState(() => {
    // Auto-disable scanlines + matrix-bg on Gecko (Firefox/Floorp) — the Cycle Collector
    // runs at ~50% CPU with full-screen fixed overlays, making the UI unresponsive.
    if (typeof navigator !== 'undefined' && /Gecko\//.test(navigator.userAgent)) {
      return false;
    }
    return localStorage.getItem("pi-web-scanlines") !== "false";
  });

  // ── Panel State ──
  interface PanelState { visible: boolean; floating: boolean; }
  const DEFAULT_PANELS: Record<PanelId, PanelState> = { pi: { visible: true, floating: false }, terminal: { visible: false, floating: false }, files: { visible: false, floating: false }, skills: { visible: false, floating: false } };
  const [panels, setPanels] = useState<Record<PanelId, PanelState>>(() => {
    const saved = localStorage.getItem("pi-web-panels");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (typeof parsed === "object" && parsed !== null) {
          // Merge with defaults so any newly-added panel keys are always present
          // Also validate each key has the correct shape
          const merged: Record<PanelId, PanelState> = { ...DEFAULT_PANELS };
          for (const key of Object.keys(parsed) as PanelId[]) {
            if (key in DEFAULT_PANELS) {
              const val = parsed[key];
              merged[key] = {
                visible: typeof val?.visible === 'boolean' ? val.visible : false,
                floating: typeof val?.floating === 'boolean' ? val.floating : false,
              };
            }
          }
          return merged;
        }
      } catch {}
    }
    return { ...DEFAULT_PANELS };
  });

  // F15 : `savePanels`/`togglePanel`… étaient RECRÉÉES à chaque rendu et
  // lisaient `panels` en fermeture — l'effet du BroadcastChannel (plus bas)
  // les avait donc en dépendances et fermait/rouvrait le canal à chaque
  // changement de panneau (fenêtre de perte de message inter-onglets).
  // Toutes ces fonctions sont désormais stables (`useCallback` sans
  // dépendance) et n'utilisent que des mises à jour fonctionnelles.
  const persistPanels = useCallback((next: Record<PanelId, PanelState>): Record<PanelId, PanelState> => {
    try { localStorage.setItem("pi-web-panels", JSON.stringify(next)); } catch {}
    return next;
  }, []);

  const updatePanel = useCallback((id: PanelId, patch: (cur: PanelState) => PanelState) => {
    setPanels((prev) => persistPanels({ ...prev, [id]: patch(prev[id] ?? { visible: false, floating: false }) }));
  }, [persistPanels]);

  const togglePanel = useCallback((id: PanelId) => updatePanel(id, (c) => ({ ...c, visible: !c.visible, floating: false })), [updatePanel]);
  const undockPanel = useCallback((id: PanelId) => updatePanel(id, (c) => ({ ...c, visible: true, floating: true })), [updatePanel]);
  const dockPanel = useCallback((id: PanelId) => updatePanel(id, () => ({ visible: true, floating: false })), [updatePanel]);
  const hidePanel = useCallback((id: PanelId) => updatePanel(id, () => ({ visible: false, floating: false })), [updatePanel]);

  // Open panel in new browser window (tab)
  const openInNewWindow = (id: PanelId) => {
    const width = 1200, height = 800;
    const left = window.screenX + 100;
    const top = window.screenY + 100;
    const features = `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`;
    // Build URL with standalone mode and panel parameter
    const url = new URL(window.location.href);
    url.searchParams.set('standalone', 'true');
    url.searchParams.set('panel', id);
    const win = window.open(url.toString(), `pi-web-${id}`, features);
      // Hide the panel in the main interface to avoid duplicates
      hidePanel(id);
    if (win) {
      win.document.title = `Pi-Web - ${id.toUpperCase()}`;
    }
  };

  // Helper to render panel buttons in header. `icon` : pictogramme de famille
  // (PiLogo / HolafIcon) qui identifie visuellement le groupe PANNEAUX.
  const renderPanelSwitch = (id: PanelId, label: string, icon?: ReactNode) => {
    const panel = panels[id] ?? { visible: false, floating: false };
    const isOn = panel.visible && !panel.floating;
    return (
      <button
        onClick={() => togglePanel(id)}
        data-testid={`panel-switch-${id}`}
        className={`hidden md:inline-flex items-center gap-1 text-xs px-2 py-1 border font-bold tracking-wide transition-all ${
          isOn ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10" : "border-transparent text-hacker-text-dim hover:text-hacker-text hover:border-hacker-border"
        }`}
        title={`${isOn ? t('header.hidePanel', label) : t('header.showPanel', label)}`}
      >
        {icon}
        {isOn ? `[${label}]` : label}
      </button>
    );
  };

  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [zoomLevel, setZoomLevel] = useState(() => {
    // F20 : une valeur corrompue/hors bornes retombe sur le défaut (1.2) au lieu
    // de produire `NaN` en CSS — panne non réparable depuis l'interface.
    return readPersistedZoom(localStorage.getItem("pi-web-zoom"));
  });
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    return readPersistedSidebarWidth(localStorage.getItem("pi-web-sidebar-width"));
  });
  const isResizingSidebar = useRef(false);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;

  const projectSessionsRef = useRef<Map<string, ProjectSessionState>>(new Map());
  const [, forceRender] = useState(0);
  const rerender = () => forceRender((n) => n + 1);

  const activeSessionState = activeProject
    ? projectSessionsRef.current.get(activeProject.id)
    : undefined;
  const isStreaming = activeSessionState?.isStreaming ?? false;
  // BUG-68 : streamingStalled est désormais calculé (plus codé en dur à false).
  // Il devient true quand le projet actif est en streaming mais qu'aucun event
  // (message_update, tool_execution_*, etc.) n'a été reçu depuis 30s.
  // L'interval de watchdog ci-dessous met à jour `stallMap` toutes les 15s.
  const [stallMap, setStallMap] = useState<Record<string, boolean>>({});
  const streamingStalled = activeProject ? (stallMap[activeProject.id] ?? false) : false;
  const session = activeSessionState?.session ?? null;
  const stats = activeSessionState?.stats ?? null;
  const activeActivity = activeSessionState?.activity ?? null;
  // Délégation EN COURS pour le projet actif (store sous-agents, snapshot
  // stable) : la barre d'état l'affiche et n'indique plus « stalled » à tort
  // pendant qu'un sous-agent travaille (run principal muet).
  const activeSubAgent = useHasActiveSubAgentRun(activeProject?.id);

  // Modals
  const [showAddProject, setShowAddProject] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showUsageStats, setShowUsageStats] = useState(false);
  const [showGraph3D, setShowGraph3D] = useState(false);
  const [showCbmStats, setShowCbmStats] = useState(false);
  // ── Preview (fenêtre flottante) ──
  // lastPreview : dernière URL de preview (rouverte via le bouton header).
  // Persistée en localStorage (pi-web.last-preview) → survit au reload.
  // previewOpen : visibilité de la fenêtre flottante.
  const [lastPreview, setLastPreview] = useState<LastPreview | null>(() => loadLastPreview());
  const [previewOpen, setPreviewOpen] = useState(false);
  // ── Mode popup (previews + images) — centralisé dans utils/preview-mode ──
  // La source de vérité vit dans localStorage (pi-web.preview-mode) ; on garde
  // ici un état local uniquement pour le rendu (bouton 🪟 « actif ») et on
  // s'abonne au CustomEvent 'pi-web-preview-mode' pour propager les changements
  // en LIVE (réglage des paramètres ou toggle de la toolbar).
  // - 'internal' : previews dans la fenêtre interne, images dans la modale.
  // - 'popup' : previews dans la popup unique « pi-web-preview », images dans
  //   une popup par image (« pi-web-img-<hash-court> »).
  const [previewMode, setPreviewModeState] = useState<PreviewMode>(() => getPreviewMode());
  const previewModeRef = useRef(previewMode); previewModeRef.current = previewMode;
  useEffect(() => onPreviewModeChange((mode) => {
    previewModeRef.current = mode;
    setPreviewModeState(mode);
  }), []);
  // Ouvre une popup nommée de preview (réutilise la fenêtre existante nommée
  // « pi-web-preview »). Les features sont TOUJOURS fournies : sans elles,
  // window.open(url, name) ouvre un ONGLET au lieu d'une vraie popup. Les
  // dimensions ne s'appliquent qu'à la première ouverture (le navigateur
  // réutilise ensuite la fenêtre nommée existante).
  const openPreviewPopup = (url: string) => {
    window.open(url, "pi-web-preview", popupFeatures(960, 720));
  };
  // Présente une preview selon le mode courant : popup si actif, sinon fenêtre interne.
  // On persiste la dernière preview (localStorage) quel que soit le mode, pour
  // que le bouton PREVIEW du header reste fonctionnel après un reload.
  const presentPreview = useCallback((url: string, title: string) => {
    setLastPreview({ url, title });
    saveLastPreview({ url, title });
    if (previewModeRef.current === "popup") {
      openPreviewPopup(url);
      return;
    }
    setPreviewOpen(true);
  }, []);
  // Bascule le mode popup : active = ouvre la popup (centrée) pour la preview
  // courante, ferme la fenêtre interne (pas de doublon) puis persiste le mode.
  // Désactive = re-clic, le mode repasse en interne ; la popup déjà ouverte
  // reste ouverte, libre au user de la fermer.
  const handleTogglePopup = useCallback(() => {
    const next: PreviewMode = previewModeRef.current === "popup" ? "internal" : "popup";
    if (next === "popup") {
      // Activation : la preview courante part dans la popup centrée.
      if (lastPreview) openPreviewPopup(lastPreview.url);
      setPreviewOpen(false); // ferme la fenêtre interne → pas de doublon
    }
    // utilitaire : persiste + émet l'event (l'état local suit via l'abonnement).
    setPreviewMode(next);
  }, [lastPreview]);
  const [activeMode, setActiveMode] = useState<string>("code");
  // BUG mode-sync : l'activeMode réel du backend est exposé dans le payload WS
  // `connected` (data.activeSessions) qui arrive AVANT que le projet actif soit
  // connu (activeProject est null au reload). Sans ce ref, ce mode était jeté et
  // l'UI restait bloquée sur CODE alors que le backend était resté en ROUTING.
  // On mémorise ici l'activeMode par projet pour le réutiliser dès que le projet
  // actif devient connu (activateProject / effet de resynchronisation).
  const activeModeByProjectRef = useRef<Map<string, string>>(new Map());

  // ── Layout config (persisted) ──
  const [layoutCfg, setLayoutCfg] = useState(() => {
    const saved = loadPersistedLayout();
    if (saved) return saved;
    return {
      layout2: "horizontal-2" as const,
      layout3: "horizontal-3" as const,
      slotOrder: ["pi" as PanelId, "terminal" as PanelId, "files" as PanelId, "skills" as PanelId],
      sizes: {} as Record<string, number[]>,
    };
  });

  const activeDocked = (["pi", "terminal", "files", "skills"] as PanelId[])
    .filter(id => panels[id]?.visible && !panels[id]?.floating);

  // Ordered panels for LayoutRenderer
  const orderedPanels = layoutCfg.slotOrder.filter(id => activeDocked.includes(id));

  // Active layout type based on count
  const activeLayoutType = orderedPanels.length <= 1 ? "single" :
    orderedPanels.length === 2 ? layoutCfg.layout2 : layoutCfg.layout3;

  const handleSwap = (fromIdx: number, toIdx: number) => {
    setLayoutCfg(prev => {
      const newOrder = [...prev.slotOrder];
      // Swap: put the panel at fromIdx to toIdx, and move what was at toIdx to fromIdx
      // But orderedPanels is a subset of slotOrder — we need to swap in the full slotOrder
      const fromPanel = orderedPanels[fromIdx];
      const toPanel = orderedPanels[toIdx];
      const realFromIdx = prev.slotOrder.indexOf(fromPanel);
      const realToIdx = prev.slotOrder.indexOf(toPanel);
      [newOrder[realFromIdx], newOrder[realToIdx]] = [newOrder[realToIdx], newOrder[realFromIdx]];
      const next = { ...prev, slotOrder: newOrder };
      savePersistedLayout(next);
      return next;
    });
  };

  const handleLayoutSizesChange = (layoutKey: string, newSizes: number[]) => {
    setLayoutCfg(prev => {
      const next = { ...prev, sizes: { ...prev.sizes, [layoutKey]: newSizes } };
      savePersistedLayout(next);
      return next;
    });
  };

  // ── Helpers ──
  const getProjectSession = useCallback((projectId: string): ProjectSessionState => {
    let state = projectSessionsRef.current.get(projectId);
    if (!state) {
      state = { isStreaming: false, session: null, stats: null, activity: null, lastEventAt: 0 };
      projectSessionsRef.current.set(projectId, state);
    }
    return state;
  }, []);

  const updateProjectSession = useCallback(
    (projectId: string, update: Partial<ProjectSessionState>) => {
      const state = getProjectSession(projectId);
      const isActive = projectId === activeProject?.id;
      const prevIsStreaming = state.isStreaming;
      const prevSession = state.session;
      const prevStats = state.stats;
      const prevActivity = state.activity;
      Object.assign(state, update);

      // Projets en arrière-plan : le sidebar doit refléter leur état.
      if (!isActive) {
        rerender();
        return;
      }

      // Projet actif : ne re-render que si une valeur affichée change
      // (isStreaming, session pour le modèle/contexte, stats pour la barre).
      const streamingChanged = update.isStreaming !== undefined && update.isStreaming !== prevIsStreaming;
      const sessionChanged = update.session !== undefined && update.session !== prevSession;
      const statsChanged = update.stats !== undefined && update.stats !== prevStats;
      const activityChanged = update.activity !== undefined && update.activity !== prevActivity;
      if (streamingChanged || sessionChanged || statsChanged || activityChanged) {
        rerender();
      }
    },
    [activeProject?.id]
  );

  // ── Theme ──
  useEffect(() => {
    document.documentElement.classList.toggle("light", theme === "light");
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  // ── Thème unifié : la brique `tokens` (holaf-lib) est la source unique ──
  // Chaque changement de mode ou de famille rejoue le preset `<famille>-<mode>`
  // de la bibliothèque holaf (défaut : `matrix-dark`). L'anti-flash du boot est
  // fait dans main.tsx, avant le premier rendu.
  useEffect(() => {
    applyPiWebTheme(theme, themeName);
  }, [theme, themeName]);

  // ── Toast HolafToast : thème « pi-web » posé une fois au boot ──
  // (idempotent ; le wrapper rejoue l'init paresseusement au premier toast()) ──
  useEffect(() => {
    initToastTheme();
  }, []);

  // ── Model change version counter (forces ModelQuickSwitch to reload) ──
  const [modelChangeVersion, setModelChangeVersion] = useState(0);
  const handleModelApplied = useCallback(() => {
    setModelChangeVersion(v => v + 1);
    if (activeProject) {
      // F21 : ne stocker QUE la réponse d'une requête réussie (avant : `.then(r =>
      // r.json())` sans `r.ok` → une charge `{ error }` devenait « session »).
      void fetchProjectSession(activeProject.id).then((s) => {
        if (s === null) return;
        // La bascule de modèle peut compacter (`compactToFit`) : le snapshot
        // porte alors `contextUsage.tokens = null` → l'indicateur doit passer
        // en « taille inconnue » plutôt que garder l'ancienne valeur.
        const nextStats = applyContextUsage(getProjectSession(activeProject.id).stats, (s as any).contextUsage);
        updateProjectSession(activeProject.id, nextStats ? { session: s, stats: nextStats } : { session: s });
      });
    }
  }, [activeProject?.id, updateProjectSession, getProjectSession]);

  // ── Thème choisi (ex-« accent ») : persistance dans la NOUVELLE clé ──
  // (l'ancienne clé `pi-web-accent` est migrée puis supprimée — voir
  // `readPersistedThemeName` dans theme/pi-web-theme.ts).
  useEffect(() => {
    persistThemeName(themeName);
  }, [themeName]);

  // Mode clair/sombre : source d'état UNIQUE pour le bouton ☀/☾ du header ET
  // le segmenté du panneau de thèmes — impossible de les désynchroniser.
  const setThemeMode = (mode: "dark" | "light") => {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
    setTheme(mode);
  };

  const toggleTheme = () => {
    setThemeMode(theme === "dark" ? "light" : "dark");
  };

  const toggleScanlines = () => {
    setScanlines((s) => {
      const next = !s;
      localStorage.setItem("pi-web-scanlines", String(next));
      return next;
    });
  };

  // ── Zoom ──
  useEffect(() => {
    document.documentElement.style.fontSize = `${zoomLevel * 100}%`;
    localStorage.setItem("pi-web-zoom", String(zoomLevel));
  }, [zoomLevel]);
  const zoomIn = () => setZoomLevel((z) => Math.min(z + 0.1, 1.5));
  const zoomOut = () => setZoomLevel((z) => Math.max(z - 0.1, 0.6));

  // ── Sidebar resize ──
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizingSidebar.current) return;
      const newWidth = Math.max(140, Math.min(400, e.clientX));
      setSidebarWidth(newWidth);
    };
    const handleMouseUp = () => {
      if (isResizingSidebar.current) {
        isResizingSidebar.current = false;
        localStorage.setItem("pi-web-sidebar-width", String(sidebarWidthRef.current));
      }
    };
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, []);

  const startResizeSidebar = (e: React.MouseEvent) => {
    e.preventDefault();
    isResizingSidebar.current = true;
  };

  // ── Global keyboard shortcuts ──
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const shift = e.shiftKey;
      const alt = e.altKey;

      if (e.key === "Escape" && !mod && !shift && !alt) {
        // ── Priorité au modal (Lot B) ──────────────────────────────
        // Si un overlay/modal/visionneuse est ouvert (pile centralisée
        // alimentée par useOverlayStack : ModalDialog, Graph3D/CbmStats,
        // visionneuse de ChatView), Échap ne fait que le FERMER — chaque
        // overlay gère sa propre fermeture, le plus récent d'abord.
        // Sinon, Échap interrompt le streaming (comportement historique).
        if (hasOpenOverlay()) return;
        if (isStreaming && activeProject) {
          e.preventDefault();
          send({ type: "pi_abort", projectId: activeProject.id });
        }
        return;
      }

      if (mod && e.key === "l") {
        e.preventDefault();
        setShowSettings(true);
        return;
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isStreaming, send, activeProject]);

  // ── Streaming watchdog + stall detector ──
  // Every 15s, check all projects:
  // - Stalled (>30s since last event): shown as stale in UI (orange dot)
  //
  // BUG-68 : on ne reset PLUS isStreaming automatiquement (le seul reset légitime
  // vient d'un vrai event agent_end). En revanche on calcule `stallMap` (vrai
  // streamingStalled) pour afficher un indicateur quand le projet actif est en
  // streaming sans aucun event reçu depuis 30s. L'utilisateur peut annuler (Esc).
  useEffect(() => {
    const STALL_THRESHOLD = 60 * 1000;  // 60s → show stale indicator (30s était trop agressif : faux positifs pendant thinking/tool calls longs)
    const CHECK_INTERVAL = 15 * 1000;   // check every 15s
    const interval = setInterval(() => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [pid, state] of projectSessionsRef.current) {
        if (state.isStreaming) {
          const elapsed = state.lastEventAt > 0 ? Date.now() - state.lastEventAt : Date.now();
          const stalled = elapsed > STALL_THRESHOLD;
          next[pid] = stalled;
          if (stalled) changed = true;
        } else {
          next[pid] = false;
        }
      }
      setStallMap(prev => {
        // Éviter un re-render inutile si rien n'a changé
        const diff = Object.keys(next).some(k => prev[k] !== next[k]);
        return diff ? next : prev;
      });
      if (changed) rerender();
    }, CHECK_INTERVAL);
    return () => clearInterval(interval);
  }, []);

  // ── Load projects ──
  const loadProjects = useCallback(async () => {
    try {
      const res = await fetch("/api/projects");
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const msg = errBody && errBody.error ? errBody.error : `HTTP ${res.status}`;
        console.error("Failed to load projects:", res.status, msg);
        setProjects([]);
        setProjectsError(msg);
        return;
      }
      const data = await res.json();
      if (!Array.isArray(data)) {
        console.error("Failed to load projects: response is not an array", data);
        setProjects([]);
        setProjectsError(getT()("error.unexpectedServerResponse"));
        return;
      }
      setProjects(data);
      setProjectsError(null);
      // Le projet actif est un état PROPRE (objet), pas une dérivée de
      // `projects` : après un renommage (ou tout rafraîchissement), on le
      // resynchronise depuis la liste fraîche pour que son libellé se mette à
      // jour partout (en-tête, menus, sidebar) sans changer d'identité.
      setActiveProject((prev) => {
        if (!prev) return prev;
        const fresh = data.find((p: Project) => p.id === prev.id);
        return fresh ? { ...prev, ...fresh } : prev;
      });
      // No auto-activation — welcome page is shown on load/refresh
      // User picks a project from the welcome page or sidebar
    } catch (e) {
      console.error("Failed to load projects:", e);
      setProjects([]);
      setProjectsError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  // ── WS event handler ──
  useEffect(() => {
    const unsubPiEvent = on("pi_event", (msg: any) => {
      const evt = msg.event;
      const projectId = msg.projectId;
      if (!projectId) return;

      // Track last event time for stall detection
      const state = getProjectSession(projectId);
      state.lastEventAt = Date.now();

      switch (evt.type) {
        case "agent_start": {
          updateProjectSession(projectId, { isStreaming: true });
          break;
        }
        case "agent_settled": {
          // BUG-72 : agent_settled est la VRAIE fin du run (retry/compaction/drain
          // terminés). agent_end n'est pas la fin réelle — le SDK poursuit après,
          // donc on ne coupe PAS isStreaming sur agent_end (désync pendant
          // compaction/retry).
          updateProjectSession(projectId, { isStreaming: false, activity: null });
          break;
        }
        case "tool_execution_start": {
          // Le tool `delegate` (harness-orchestrator) porte la fonction de routage
          // sélectionnée (planning/execute/review/integrate) dans args.function.
          // → l'indicateur d'activité affiche la fonction en cours.
          const fn = typeof evt.args?.function === "string" ? evt.args.function : undefined;
          if (evt.toolName === "delegate") {
            updateProjectSession(projectId, { activity: { type: "routing", routingFunction: fn } });
          } else {
            updateProjectSession(projectId, { activity: { type: "tool", toolName: typeof evt.toolName === "string" ? evt.toolName : undefined } });
          }
          // ── Preview : tool `open_preview` → ouvrir la fenêtre dès le tool call.
          // Les args suffisent (contrat backend) : {projectId, path} → /api/preview/<id>/<path>.
          if (evt.toolName === "open_preview") {
            const args = evt.args?.arguments ?? evt.args?.input ?? evt.args ?? {};
            const pid = args.projectId ?? projectId;
            const path = args.path;
            if (pid && path) {
              const url = `/api/preview/${pid}/${path}`;
              presentPreview(url, String(path));
            }
          }
          break;
        }
        case "tool_execution_end": {
          // Fin d'un outil → retour au libellé par défaut ; le prochain event
          // (thinking / text / nouvel outil) surchargera l'activité.
          updateProjectSession(projectId, { activity: null });
          // ── Preview : résultat de `preview_html` contenant la ligne
          // « Preview available at: /api/preview-inline/<id> » → ouvrir la fenêtre
          // avec cette URL (regex contractuelle /api\/preview-inline\/[a-f0-9]+/).
          if (evt.toolName === "preview_html") {
            const text = evt.result?.content?.map((c: any) => c.text || "").join("") || "";
            const m = text.match(/\/api\/preview-inline\/[a-f0-9]+/);
            if (m) {
              presentPreview(m[0], t('preview.mockup'));
            }
          }
          break;
        }
        case "message_update": {
          const d = evt.assistantMessageEvent;
          if (!d) break;
          if (d.type === "thinking_delta") {
            updateProjectSession(projectId, { activity: { type: "thinking" } });
          } else if (d.type === "text_delta") {
            updateProjectSession(projectId, { activity: { type: "generating" } });
          }
          break;
        }
        case "heartbeat": {
          // BUG-72 : heartbeat applicatif émis par le backend pendant les phases
          // silencieuses d'un run actif (bash silencieux, thinking long,
          // compaction). lastEventAt est déjà rafraîchi en tête de handler pour
          // tout pi_event → le watchdog stalled ne déclenche plus de faux
          // "stalled" tant que le run tourne.
          break;
        }
        case "mode_change": {
          if (projectId === activeProject?.id) {
            setActiveMode(evt.mode);
          }
          if (typeof evt.mode === "string") {
            activeModeByProjectRef.current.set(projectId, evt.mode);
          }
          // Reload model library when mode changes (enabled state may have changed)
          setModelChangeVersion(v => v + 1);
          break;
        }
        case "turn_end": {
          if (evt.message?.usage) {
            const u = evt.message.usage;
            const state = getProjectSession(projectId);
            const prevStats = state.stats || EMPTY_CONTEXT_STATS;
            const lastInputTokens = u.input || 0;
            const lastOutputTokens = u.output || 0;
            const totalTokens = prevStats.totalTokens + lastInputTokens + lastOutputTokens;
            updateProjectSession(projectId, {
              stats: { ...prevStats, totalTokens },
            });
          }
          break;
        }
        case "session_update": {
          if (evt.session) {
            const state = getProjectSession(projectId);
            const patch: Partial<ProjectSessionState> = { session: evt.session };
            // Taille du contexte : le SDK renvoie `tokens: null` juste après une
            // compaction (la valeur exacte n'arrive qu'à la réponse LLM
            // suivante). On propage cet état « inconnu » — garder l'ancien
            // nombre afficherait une taille périmée comme si elle était vraie.
            const nextStats = applyContextUsage(state.stats, (evt.session as any).contextUsage);
            if (nextStats) patch.stats = nextStats;
            updateProjectSession(projectId, patch);
            if (evt.session.activeMode) {
              activeModeByProjectRef.current.set(projectId, evt.session.activeMode);
            }
            if (evt.session.activeMode && projectId === activeProject?.id) {
              setActiveMode(evt.session.activeMode);
            }
          }
          break;
        }
      }
    });

    const unsubError = on("error", (msg: any) => {
      console.error("[WS Error]", msg.error);
    });

    // ── Canal STATUT « activité par projet » ──
    // Frame minimale {type:"project_activity", projectId, active} — AUCUN
    // contenu : elle ne touche jamais au fil de chat, seulement à l'état
    // d'activité du projet (le point qui pulse dans le sélecteur de projets).
    // Le projet affiché garde son flux pi_event ; pour ceux qu'on ne regarde
    // plus, c'est ce canal qui fait foi → le point s'éteint dès la fin du run.
    const unsubActivity = on("project_activity", (msg: any) => {
      const update = parseProjectActivityEvent(msg);
      if (!update) return;
      const state = getProjectSession(update.projectId);
      const changed =
        state.serverActive !== update.active ||
        (!update.active && (state.isStreaming || state.activity !== null));
      if (!changed) return;
      updateProjectSession(
        update.projectId,
        update.active
          ? { serverActive: true }
          : { serverActive: false, isStreaming: false, activity: null }
      );
    });
    const unsubHistory = on("pi_history", (msg: any) => {
      if (msg.messages && msg.messages.length > 0) {
        console.log(`[Pi] Restored ${msg.messages.length} messages for project ${msg.projectId}`);
      }
    });
    const unsubStarted = on("pi_started", (msg: any) => {
      const { projectId, resumed } = msg.data || {};
      if (projectId) {
        console.log(`[Pi] Session ${resumed ? "resumed" : "started"} for project ${projectId}`);
        if (resumed) {
          updateProjectSession(projectId, { isStreaming: false });
        }
      }
    });

    // BUG-72 : le backend envoie un message "connected" à chaque connexion WS
    // (y compris les reconnexions) avec activeSessions contenant le VRAI
    // isStreaming (lu depuis le SDK). On resynchronise l'état frontend au
    // reload/reconnect au lieu de garder un flag stale.
    const unsubConnected = on("connected", (msg: any) => {
      const sessions = msg.data?.activeSessions || {};
      for (const [pid, info] of Object.entries(sessions) as [string, any][]) {
        if (!info) continue;
        // Mémoriser l'activeMode réel du backend pour CHAQUE projet (pas seulement
        // le projet actif) : au reload activeProject est null quand ce payload
        // arrive, le mode doit donc être conservé pour une resynchronisation
        // ultérieure au moment où le projet actif est sélectionné.
        if (info.activeMode) {
          activeModeByProjectRef.current.set(pid, info.activeMode);
        }
        const update: Partial<ProjectSessionState> = { session: info };
        if (typeof info.isStreaming === "boolean") {
          update.isStreaming = info.isStreaming;
        }
        updateProjectSession(pid, update);
        if (info.activeMode && pid === activeProject?.id) {
          setActiveMode(info.activeMode);
        }
      }
      // Instantané du canal STATUT : pendant une coupure WS, des fins de run
      // n'ont pas été reçues → un projet quitté pouvait rester « actif » à
      // vie. On réaligne TOUS les projets connus sur l'état serveur.
      const snapshot = parseActivitySnapshot(msg.data?.projectActivity);
      if (snapshot) {
        for (const pid of new Set<string>([...projectSessionsRef.current.keys(), ...snapshot])) {
          const active = snapshot.has(pid);
          const state = getProjectSession(pid);
          if (state.serverActive === active) continue;
          updateProjectSession(
            pid,
            active
              ? { serverActive: true }
              : { serverActive: false, isStreaming: false, activity: null }
          );
        }
      }
    });

    return () => {
      unsubPiEvent();
      unsubError();
      unsubHistory();
      unsubStarted();
      unsubConnected();
      unsubActivity();
    };
  }, [on, getProjectSession, updateProjectSession, presentPreview]);

  // ── Project selection ──
  const handleSelectProject = (project: Project) => {
    // Ferme le drawer sur mobile même si le projet est déjà actif (le tap doit fermer le drawer).
    if (isMobile) setSidebarOpen(false);
    if (activeProject?.id === project.id) return;
    activateProject(project);
  };

  const activateProject = useCallback(
    (project: Project) => {
      setActiveProject(project);
      localStorage.setItem("pi-web-active-project", project.id);

      const state = getProjectSession(project.id);

      if (!state.session) {
        send({
          type: "pi_start",
          projectId: project.id,
          resume: true,
          sessionId: project.lastSessionId,
        });
      } else {
        send({
          type: "pi_history_request",
          projectId: project.id,
        });
      }

      rerender();
    },
    [send, getProjectSession]
  );

  // ── Resynchronisation du mode actif quand le projet actif devient connu ──
  // BUG mode-sync : `activeMode` démarre à "code" et le payload WS `connected`
  // (qui contient l'activeMode réel) arrive avant que le projet actif soit connu
  // → le mode réel était perdu au reload. Cet effet s'exécute à chaque changement
  // de projet actif : il applique d'abord le mode mémorisé depuis `connected`
  // (fast path, déjà dispo), puis re-fetch GET /mode comme source de vérité.
  useEffect(() => {
    const pid = activeProject?.id;
    if (!pid) return;
    const knownMode = activeModeByProjectRef.current.get(pid);
    if (knownMode) setActiveMode(knownMode);
    fetch(`/api/model-library/projects/${pid}/mode`)
      .then(r => r.json())
      .then(data => {
        if (data.activeMode) {
          setActiveMode(data.activeMode);
          activeModeByProjectRef.current.set(pid, data.activeMode);
        }
      })
      .catch(() => {});
  }, [activeProject?.id]);

  // ── Add/delete project ──
  const handleAddProject = () => {
    setShowAddProject(true);
  };

  const handleDeleteProject = async (project: Project, deleteFiles: boolean) => {
    try {
      const queryParam = deleteFiles ? "?deleteFiles=true" : "";
      const res = await fetch(`/api/projects/${project.id}${queryParam}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t("error.deleteProjectDefault"));
      }
      if (activeProject?.id === project.id) {
        setActiveProject(null);
        localStorage.removeItem("pi-web-active-project");
      }
      await loadProjects();
    } catch (e: any) {
      console.error("Failed to delete project:", e.message);
      toast(t('error.deleteProject', e.message), "error");
    }
  };

  // ── Quit to home screen ──
  const handleQuit = useCallback(() => {
    setActiveProject(null);
    localStorage.removeItem("pi-web-active-project");
  }, []);

  // ── Sidebar drawer (mobile) ──
  // Sur mobile la sidebar devient un drawer coulissant ; le state sidebarOpen
  // pilote son ouverture/fermeture. isMobile = true sous md:768px.
  const isMobile = useIsMobile();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const toggleSidebar = () => setSidebarOpen((o) => !o);
  // Ferme le drawer si on repasse en desktop (>=768px) pour rester in-flow.
  useEffect(() => {
    if (!isMobile) setSidebarOpen(false);
  }, [isMobile]);

  const handleProjectCreated = async (project: Project) => {
    await loadProjects();
    setShowAddProject(false);
    activateProject(project);
  };

  // ── Background streaming ──
  const backgroundStreamingProjects = projects.filter(
    (p) => p.id !== activeProject?.id && projectSessionsRef.current.get(p.id)?.isStreaming
  );

  // ── Standalone mode (opened from main window as new tab) ──
  const urlParams = new URLSearchParams(window.location.search);
  const isStandalone = urlParams.get('standalone') === 'true';
  const standalonePanel = urlParams.get('panel') as PanelId | null;

  // ── Handle file reference injection ──
  const handleReferenceFile = useCallback((filePath: string) => {
    if (!activeProject) return;
    // Send a special prompt prefix that the backend can interpret as a file reference
    const referencePrompt = `@file ${filePath}`;
    send({ type: "pi_prompt", projectId: activeProject.id, message: referencePrompt, isReference: true, timeZone: clientTimeZone() });
    console.log(`[FileExplorer] Referenced file: ${filePath}`);
  }, [activeProject, send]);

  // ── WebSocket reconnection: restore session state when WS reconnects ──
  useEffect(() => {
    const unsub = on("_ws_reconnect", () => {
      console.log("[App] WebSocket reconnected — restoring session state");
      const now = Date.now();
      // Don't blindly reset isStreaming — agent may still be running.
      // Just update lastEventAt so the stall detector can monitor.
      for (const [, state] of projectSessionsRef.current) {
        state.lastEventAt = now;
      }
      rerender();
      // Re-request session state for the active project
      if (activeProject) {
        // Correctif « aucune session active » : si la session n'a jamais pu
        // être créée (WS coupé au moment du clic → pi_start perdu), on la
        // recrée au retour de la connexion. Sans ça, l'UI restait à vie sur
        // l'écran vide « Session active — tapez un message… » avec « Aucun
        // modèle sélectionné », quel que soit le projet choisi.
        if (!getProjectSession(activeProject.id).session) {
          console.log(`[App] No session for ${activeProject.id} — re-sending pi_start`);
          send({
            type: "pi_start",
            projectId: activeProject.id,
            resume: true,
            sessionId: activeProject.lastSessionId,
          });
        }
        send({
          type: "pi_history_request",
          projectId: activeProject.id,
        });
        // Reload active mode and session state from backend (preserve isStreaming)
        fetch(`/api/settings/session?projectId=${activeProject.id}`)
          .then(r => r.json())
          .then(data => {
            if (data) {
              // P4 : re-qualifier isStreaming depuis la VÉRITÉ backend. Un flag
              // front resté bloqué à true (crash backend) faisait partir le
              // message suivant en pi_steer (steer sur session idle) au lieu de
              // pi_prompt. On ne réinitialise jamais aveuglément (BUG-68) : on
              // copie seulement l'état réel exposé par le backend.
              updateProjectSession(activeProject.id, mergeServerSessionState(data));
              if (data.activeMode) {
                setActiveMode(data.activeMode);
                activeModeByProjectRef.current.set(activeProject.id, data.activeMode);
              }
            }
          })
          .catch(() => {});
      }
    });
    return () => unsub();
  }, [on, activeProject, send, getProjectSession]);

  // ── BroadcastChannel for cross-tab/window communication ──
  // F15 : le canal est créé UNE SEULE FOIS sur la durée de vie de l'app
  // (dépendances vides). Les valeurs courantes (`activeProject`,
  // `handleReferenceFile`) sont lues via une ref tenue à jour à chaque rendu :
  // les mettre en dépendances fermait/rouvrait le canal à chaque changement de
  // panneau ou de projet.
  const broadcastHandlerRef = useRef<(data: any) => void>(() => {});

  useEffect(() => {
    const channel = new BroadcastChannel('pi-web-file-ref');
    channel.onmessage = (event) => broadcastHandlerRef.current(event.data);
    return () => channel.close();
  }, []);

  useEffect(() => {
    broadcastHandlerRef.current = (data: any) => {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'file-reference') {
        const { filePath, projectId } = data;
        if (projectId === activeProject?.id) {
          handleReferenceFile(filePath);
        }
      }
      if (data.type === 'restore-panel') {
        const panelId = data.panelId as PanelId;
        // Restore the panel in the main interface
        if (panelId && (panelId === "pi" || panelId === "terminal" || panelId === "files" || panelId === "skills")) {
          // BUG-16 fix: utiliser updatePanel (persiste dans localStorage)
          updatePanel(panelId, () => ({ visible: true, floating: false }));
        }
      }
    };
  });

  // ── RENDER ──
  // If standalone mode, only show the requested panel (no header, no sidebar)
  if (isStandalone && standalonePanel) {
    return (
      <div className={`h-screen flex flex-col ${scanlines ? "scanlines" : ""}`}>
        {/* Close button for standalone mode */}
        <div className="flex items-center justify-between px-3 h-10 bg-hacker-surface border-b border-hacker-border">
          <span className="text-hacker-accent text-xs font-bold tracking-widest">{t('header.standaloneTitle', standalonePanel.toUpperCase())}</span>
          <button
            onClick={() => {
              // Notify main window to restore the panel
              const channel = new BroadcastChannel('pi-web-file-ref');
              channel.postMessage({ type: 'restore-panel', panelId: standalonePanel });
              channel.close();
              // Close this window
              window.close();
            }}
            className="btn-hacker text-xs px-2 py-1"
            title={t('header.closeRestore')}
          >
            {t('header.closeStandalone')}
          </button>
        </div>
        <div className="flex-1 overflow-hidden">
          {standalonePanel === "pi" && (
            <div className="h-full flex flex-col">
              <div className="flex-1 overflow-hidden">
                <ChatView
                  send={send}
                  on={on}
                  activeProject={activeProject}
                  isStreaming={isStreaming}
                  streamingStalled={streamingStalled}
                  session={session}
                  projectId={activeProject?.id || ""}
                  activeMode={activeMode}
                  connected={connected}
                  pendingMessages={queueSize}
                  activity={activeActivity}
                />
              </div>
            </div>
          )}
          {standalonePanel === "terminal" && (
            <div className="h-full flex flex-col">
              <div className="flex-1 overflow-hidden">
                <TerminalView send={send} on={on} activeProject={activeProject} isActive={false} />
              </div>
            </div>
          )}
          {standalonePanel === "files" && (
            <div className="h-full flex flex-col">
              <div className="flex-1 overflow-hidden">
                <FileExplorer project={activeProject} onReferenceFile={handleReferenceFile} on={on} />
              </div>
            </div>
          )}
          {standalonePanel === "skills" && (
            <div className="h-full flex flex-col">
              <div className="flex-1 overflow-hidden">
                <SkillsPanel activeProjectId={activeProject?.id} />
              </div>
            </div>
          )}

        </div>
      </div>
    );
  }

  // Normal mode: full interface
  return (
    <div className={`h-screen flex flex-col ${scanlines ? "scanlines" : ""}`}>
      {!isGecko && <div className="matrix-bg" />}

      {/* ── HEADER ── */}
      <header className="h-10 header-glow bg-hacker-surface flex items-center px-3 gap-2 z-10 shrink-0 overflow-x-auto">
        {/* Hamburger (mobile) — ouvre/ferme le drawer sidebar */}
        <button
          onClick={toggleSidebar}
          className="btn-hacker text-xs px-2 py-1 md:hidden"
          title={t(sidebarOpen ? 'header.closeSidebar' : 'header.openSidebar')}
          aria-label={t(sidebarOpen ? 'header.closeSidebar' : 'header.openSidebar')}
        >
          ☰
        </button>
        {/* Logo + connection */}
        <div onClick={handleQuit} title={t('header.returnToHome')} className="cursor-pointer hover:opacity-70 transition-opacity">
          <PiLogo className="text-hacker-accent w-6 h-6" />
        </div>
        <span
          className={`text-sm ${connected ? "text-hacker-accent" : "text-hacker-error"} ${connected ? "animate-pulse-subtle" : ""}`}
          title={connected ? t('header.connected') : t('header.offline')}
        >
          {connected ? "●" : "○"}
        </span>
        <span className="text-[10px] text-hacker-text-dim hidden lg:inline">
          {connected ? t('header.connected') : t('header.offline')}
        </span>

        <div className="w-px h-4 bg-hacker-border-right" />

        {/* Background streaming count */}
        {backgroundStreamingProjects.length > 0 && (
          <>
            <span className="text-xs text-hacker-warn hidden md:inline"><PiLogo className="w-3.5 h-3.5 inline" />{t('header.bgStreaming', backgroundStreamingProjects.length)}</span>
            <div className="w-px h-4 bg-hacker-border-right hidden md:block" />
          </>
        )}

        <div className="flex-1" />

        {/* UN SEUL contrôle de modèle : interrupteur ROUTING + sélecteur
            (fusion des deux anciens chips « Modèle par défaut » / « ROUTING »).
            OFF → mode code, le sélecteur décide ; ON → mode harness, le routage
            décide seul et le sélecteur est grisé mais visible. */}
        <div className="hidden md:block min-w-0">
          <ModelQuickSwitch
            activeMode={activeMode}
            activeProjectId={activeProject?.id}
            modelChangeVersion={modelChangeVersion}
            session={activeProject ? getProjectSession(activeProject.id).session : undefined}
            onModeSwitch={(mode) => {
              if (activeProject) {
                send({ type: "mode_switch", projectId: activeProject.id, mode });
              }
            }}
            onModelApplied={handleModelApplied}
          />
        </div>

        <div className="w-px h-4 bg-hacker-border-right hidden md:block" />

        {/* ── PANNEAUX (famille « conteneur ») ──
            Distinction visuelle demandée : les panneaux PI/TERM/FILES/SKILLS
            vivent dans un conteneur bordé et segmenté (icône par panneau),
            alors que les OUTILS ci-dessous restent des boutons plats sans
            cadre — deux familles immédiatement reconnaissables. */}
        <div
          data-testid="header-panel-switcher"
          className="hidden md:flex items-center border border-hacker-border bg-hacker-bg/50 mx-1"
        >
          <span className="hidden xl:inline px-1.5 text-[9px] tracking-widest text-hacker-text-dim select-none border-r border-hacker-border/60 mr-0.5">
            {t('header.panelsGroup')}
          </span>
          {renderPanelSwitch("pi", t('panels.short.pi'), <PiLogo className="w-3 h-3" />)}
          {renderPanelSwitch("terminal", t('panels.short.terminal'), <HolafIcon name="terminal" size={11} />)}
          {renderPanelSwitch("files", t('panels.short.files'), <HolafIcon name="folder" size={11} />)}
          {renderPanelSwitch("skills", t('panels.short.skills'), <HolafIcon name="lightbulb" size={11} />)}
        </div>

        <div className="w-px h-4 bg-hacker-border-right hidden lg:block" />

        {/* ── OUTILS (famille « action directe » : boutons plats) ── */}
        <div data-testid="header-tools" className="hidden lg:flex items-center">
          <span className="hidden xl:inline px-1 text-[9px] tracking-widest text-hacker-text-dim select-none">
            {t('header.toolsGroup')}
          </span>
          {/* Preview button — rouvre la dernière preview (grisé si aucune).
              Respecte le mode courant : popup si actif, sinon fenêtre interne. */}
          <button
            onClick={() => {
              if (!lastPreview) return;
              if (previewModeRef.current === "popup") openPreviewPopup(lastPreview.url);
              else setPreviewOpen(true);
            }}
            disabled={!lastPreview}
            className={`hidden lg:inline-flex text-xs px-2 py-1 border font-bold tracking-wide transition-all ${
              lastPreview
                ? "border-transparent text-hacker-text-dim hover:text-hacker-accent hover:border-hacker-border"
                : "border-transparent text-hacker-text-dim/40 cursor-not-allowed"
            }`}
            title={lastPreview ? t('header.preview') : t('header.previewDisabled')}
            aria-label={t('header.preview')}
          >
            {t('header.previewLabel')}
          </button>

          {/* Graph 3D button */}
          <button
            onClick={() => setShowGraph3D(true)}
            className="hidden lg:inline-flex text-xs px-2 py-1 border font-bold tracking-wide transition-all border-transparent text-hacker-text-dim hover:text-hacker-accent hover:border-hacker-border"
            title={t('header.graph3d')}
            aria-label={t('header.graph3d')}
          >
            📊
          </button>
          {/* CBM stats button */}
          <button
            onClick={() => setShowCbmStats(true)}
            className="hidden lg:inline-flex text-xs px-2 py-1 border font-bold tracking-wide transition-all border-transparent text-hacker-text-dim hover:text-hacker-accent hover:border-hacker-border"
            title={t('header.cbmStats')}
            aria-label={t('header.cbmStats')}
          >
            📈
          </button>
        </div>

        <div className="w-px h-4 bg-hacker-border-right hidden lg:block" />

        {/* Zoom buttons */}
        <button onClick={zoomOut} className="btn-hacker text-xs px-1.5 py-1 hidden lg:inline-flex" title={t('common.zoomOut')} aria-label={t('common.zoomOut')}>−</button>
        <span className="text-xs text-hacker-text-dim min-w-[28px] text-center hidden lg:inline">{Math.round(zoomLevel * 100)}%</span>
        <button onClick={zoomIn} className="btn-hacker text-xs px-1.5 py-1 hidden lg:inline-flex" title={t('common.zoomIn')} aria-label={t('common.zoomIn')}>+</button>

        <button onClick={toggleTheme} className="btn-hacker text-xs px-2 py-1" title={t('header.toggleTheme')} aria-label={t('header.toggleTheme')}>
          {theme === "dark" ? "☀" : "☾"}
        </button>
        <div className="hidden md:block">
          <ThemePicker
            theme={theme}
            themeName={themeName}
            scanlines={scanlines}
            onThemeChange={setThemeName}
            onModeChange={setThemeMode}
            onScanlinesToggle={toggleScanlines}
          />
        </div>
        <button onClick={() => setShowSettings(true)} className="btn-hacker text-xs px-2 py-1" title={`${t('header.settings')} (Ctrl+L)`} aria-label={`${t('header.settings')} (Ctrl+L)`}>
          ⚙
        </button>

        {/* Menu mobile « ⋯ » — panneaux + mode + config routage */}
        <div className="md:hidden">
          <MobileHeaderMenu
            panels={panels}
            onTogglePanel={togglePanel}
            activeMode={activeMode}
            onModeSwitch={(mode) => {
              if (activeProject) {
                send({ type: "mode_switch", projectId: activeProject.id, mode });
              }
            }}
            activeProjectId={activeProject?.id}
            onModelApplied={handleModelApplied}
          />
        </div>
      </header>

      {/* ── MAIN BODY ── */}
      <div className="flex flex-1 overflow-hidden">
        {/* Overlay mobile — ferme le drawer au clic extérieur */}
        {sidebarOpen && (
          <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setSidebarOpen(false)} />
        )}
        {/* Sidebar with tabs + project list — drawer coulissant sur mobile, in-flow sur desktop */}
        <div
          style={{ width: isMobile ? 256 : sidebarWidth }}
          className={`fixed z-50 top-10 bottom-0 left-0 transition-transform md:relative md:translate-x-0 md:z-auto md:shrink-0 md:top-auto md:bottom-auto md:left-auto overflow-y-auto ${sidebarOpen ? "translate-x-0" : "-translate-x-full"}`}
        >
          <Sidebar
            projects={projects}
            activeProject={activeProject}
            onSelectProject={handleSelectProject}
            onAddProject={handleAddProject}
            onDeleteProject={handleDeleteProject}
            onProjectsChanged={loadProjects}
            session={session}
            projectSessions={projectSessionsRef.current}
            on={on}
            send={send}
            onSendCommand={(cmd: string) => {
              if (activeProject) {
                send({ type: "pi_prompt", projectId: activeProject.id, message: cmd, timeZone: clientTimeZone() });
              }
            }}
            onRefreshGit={() => {
              if (activeProject) {
                fetch(`/api/projects/${activeProject.id}/git/sync`, { method: "POST" })
                  .then(() => loadProjects())
                  .catch(() => {});
              }
            }}
          />
          {/* Resize handle */}
          <div
            onMouseDown={startResizeSidebar}
            className="absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-hacker-accent/30 active:bg-hacker-accent/50 transition-colors hidden md:block"
            title={t('header.resizeSidebar')}
          />
        </div>

        {/* MAIN CONTENT AREA */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {!activeProject ? (
            /* Welcome page when no project is active */
            <>
              <div className="flex-1 overflow-auto">
                <WelcomeView
                  projects={projects}
                  loadError={projectsError}
                  onSelectProject={handleSelectProject}
                  onAddProject={handleAddProject}
                />
              </div>
              <StatusBar
                activeProject={null}
                isStreaming={false}
                streamingStalled={false}
                stats={null}
                session={null}
                connected={connected}
                activeMode={activeMode}
                activity={null}
              />
            </>
          ) : (
            <>
              {/* Docked Panels Area — layout-driven */}
              <LayoutRenderer
                orderedPanels={orderedPanels}
                layoutType={activeLayoutType}
                sizes={layoutCfg.sizes}
                panelContent={{
                  pi: (
                    <ChatView send={send} on={on} activeProject={activeProject} isStreaming={isStreaming} streamingStalled={streamingStalled} session={session} projectId={activeProject?.id || ""} activeMode={activeMode} connected={connected} pendingMessages={queueSize} onQuit={handleQuit} activity={activeActivity} />
                  ),
                  terminal: (
                    <TerminalView send={send} on={on} activeProject={activeProject} isActive={panels.terminal?.visible && !panels.terminal?.floating} />
                  ),
                  files: (
                    <FileExplorer project={activeProject} onReferenceFile={handleReferenceFile} on={on} />
                  ),
                  skills: (
                    <SkillsPanel activeProjectId={activeProject?.id} />
                  ),

                }}
                onSwap={handleSwap}
                onDetach={undockPanel}
                onNewWindow={openInNewWindow}
                onSizesChange={handleLayoutSizesChange}
              />

              {/* StatusBar (always at bottom of main area) */}
              <StatusBar
                activeProject={activeProject}
                isStreaming={isStreaming}
                streamingStalled={streamingStalled}
                subAgentActive={activeSubAgent}
                stats={stats}
                session={session}
                connected={connected}
                activeMode={activeMode}
                activity={activeActivity}
                onOpenUsage={() => setShowUsageStats(true)}
              />
            </>
          )}
        </div>
      </div>

      {/* FLOATING PANELS (Windows) */}
      {panels.pi?.visible && panels.pi?.floating && (
        <Window id="pi-float" title={t('panels.pi')} icon={<PiLogo className="w-4 h-4 text-hacker-accent" />} onClose={() => hidePanel("pi")} onDock={() => dockPanel("pi")}>
          <ChatView send={send} on={on} activeProject={activeProject} isStreaming={isStreaming} session={session} projectId={activeProject?.id || ""} activeMode={activeMode} connected={connected} pendingMessages={queueSize} onQuit={handleQuit} activity={activeActivity} />
        </Window>
      )}
      {panels.terminal?.visible && panels.terminal?.floating && (
        <Window id="term-float" title={t('panels.terminal')} icon="🖥" onClose={() => hidePanel("terminal")} onDock={() => dockPanel("terminal")}>
          <TerminalView send={send} on={on} activeProject={activeProject} isActive={false} />
        </Window>
      )}
      {panels.files?.visible && panels.files?.floating && (
        <Window id="files-float" title={t('panels.files')} icon="📁" onClose={() => hidePanel("files")} onDock={() => dockPanel("files")}>
          <FileExplorer project={activeProject} onReferenceFile={handleReferenceFile} on={on} />
        </Window>
      )}
      {panels.skills?.visible && panels.skills?.floating && (
        <Window id="skills-float" title={t('panels.skills')} icon={<HolafIcon name="lightbulb" size={12} className="text-hacker-accent" />} onClose={() => hidePanel("skills")} onDock={() => dockPanel("skills")}>
          <SkillsPanel activeProjectId={activeProject?.id} />
        </Window>
      )}


      {/* ── MODALS ── */}
      {showAddProject && (
        <AddProjectModal
          onClose={() => setShowAddProject(false)}
          onCreated={handleProjectCreated}
        />
      )}

      {showSettings && (
        <SettingsModal
          onClose={() => setShowSettings(false)}
          session={session}
          onModelApplied={handleModelApplied}
          activeProjectId={activeProject?.id}
          onLayoutChange={() => {
            const saved = loadPersistedLayout();
            if (saved) setLayoutCfg(saved);
          }}
        />
      )}
      {showUsageStats && (
        <UsageStatsModal onClose={() => setShowUsageStats(false)} />
      )}
      {showGraph3D && (
        <Graph3DModal onClose={() => setShowGraph3D(false)} />
      )}
      {showCbmStats && (
        <CbmStatsModal onClose={() => setShowCbmStats(false)} />
      )}

      {/* ── PREVIEW WINDOW (flottante) ── */}
      {previewOpen && lastPreview && (
        <PreviewWindow
          url={lastPreview.url}
          title={lastPreview.title}
          popupActive={previewMode === "popup"}
          onTogglePopup={handleTogglePopup}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </div>
  );
}

// Wrap with ErrorBoundary to prevent dark screen of death
export default function AppWithBoundary() {
  return <ErrorBoundary><I18nProvider><App /></I18nProvider></ErrorBoundary>;
}
