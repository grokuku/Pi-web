import { useState, useEffect, useCallback, useRef } from "react";
import { PiLogo } from "../common/PiLogo";
import { HolafIcon } from "../icons/HolafIcon";
import { ModalDialog } from "../common/ModalDialog";
import { ProvidersTab, ModelsTab } from "./ModelLibraryModal";
import { MemorySettingsTab } from "./MemorySettingsTab";
import type { ModelLibrary, RegisteredModel, ProviderConfig } from "../../types";
import { resolveModelCapability } from "../../types";
import { useTranslation } from "../../i18n";
import { resolveServerError } from "../../i18n/error-codes";
import { addModels, updateModel, removeModel, setDefaultModel, apiErrorLabels } from "../../utils/model-library-api";
import { toast } from "../../utils/holaf-toast";
import { MAX_PROVIDER_LIMIT } from "../../utils/concurrency";
import { getPreviewMode, setPreviewMode, onPreviewModeChange, type PreviewMode } from "../../utils/preview-mode";
import { readDisplayDetailExpanded, writeDisplayDetailExpanded, subscribeDisplayDetail } from "../../utils/display-detail";
import type { ResourceType } from "./settings/types";
import ShortcutsTab from "./settings/ShortcutsTab";
import SecurityTab from "./settings/SecurityTab";
import BuildfarmTab from "./settings/BuildfarmTab";
import LayoutTab from "./settings/LayoutTab";
import ApiKeysTab from "./settings/ApiKeysTab";
import ResourceSection from "./settings/ResourceSection";
import LibrySection from "./settings/LibrySection";
import ImagesSection from "./settings/ImagesSection";

// ── Bornes du délai d'attente en file (secondes) ───────
// Alignées sur MIN_QUEUE_TIMEOUT_MS / MAX_QUEUE_TIMEOUT_MS du backend
// (5 s..12 h). Le champ est affiché en secondes, stocké en ms.
const QUEUE_TIMEOUT_MIN_S = 5;
const QUEUE_TIMEOUT_MAX_S = 43_200; // 12 h

// ── Types ──────────────────────────────────────────────

interface PackageInfo {
  source: string;
  scope: "user" | "project";
  installed: boolean;
  installedPath?: string;
  type?: "npm" | "git" | "local";
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

interface AvailableResources {
  extensions: string[];
  skills: string[];
  prompts: string[];
  themes: string[];
  // État MCP en LECTURE SEULE (backend/src/pi/mcp-config.ts) : serveurs que le
  // SDK lira au prochain `session_start` (émission faite par bindExtensions).
  mcp?: McpConfigSummary;
}

interface McpServerSummary {
  name: string;
  transport: "stdio" | "http";
  enabled: boolean;
  description?: string;
  source: string;
}

interface McpConfigSummary {
  files: { path: string; exists: boolean; error?: string }[];
  servers: McpServerSummary[];
  errors: string[];
}

type TabId = "models" | "extensions" | "analysis" | "general" | "images" | "memory" | "security" | "buildfarm" | "layout" | "api-keys" | "shortcuts";

// ── MCP (LECTURE SEULE) ────────────────────────────────
// État affiché tel quel : serveurs déclarés dans ~/.pi/agent/mcp.json (lus par
// le SDK au `session_start`). Aucune édition ici — c'est un fichier du SDK, et
// un serveur en échec de connexion est signalé dans les logs du backend.
function McpSection({ summary }: { summary?: McpConfigSummary }) {
  const { t } = useTranslation();
  const servers = summary?.servers ?? [];
  const errors = summary?.errors ?? [];
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1.5">
        <HolafIcon name="link" size={12} className="text-hacker-accent" />
        <span className="text-xs text-hacker-text-bright font-bold tracking-wider">MCP</span>
        <span className="text-[10px] text-hacker-text-dim">({servers.length}) {t('settings.mcp.readOnly')}</span>
      </div>

      {servers.length === 0 && errors.length === 0 ? (
        <div className="text-[10px] text-hacker-text-dim pl-4 py-1">
          {t('settings.mcp.none')} (<code>~/.pi/agent/mcp.json</code>)
        </div>
      ) : (
        <div className="space-y-1 pl-1">
          {servers.map(server => (
            <div key={server.name} className="flex items-center gap-2 py-1">
              <span className={`w-2 h-2 rounded-full shrink-0 ${server.enabled ? "bg-hacker-accent" : "bg-hacker-text-dim"}`} />
              <div className="flex-1 min-w-0">
                <div className="text-xs text-hacker-text-bright truncate font-mono">{server.name}</div>
                <div className="text-[10px] text-hacker-text-dim truncate">
                  <span className="uppercase">{server.transport}</span>
                  {!server.enabled && <span className="text-hacker-warn"> {t('settings.mcp.disabled')}</span>}
                  {server.description ? ` — ${server.description}` : ""}
                </div>
              </div>
            </div>
          ))}
          {errors.map(err => (
            <div key={err} className="text-[10px] text-hacker-error font-mono break-all">{err}</div>
          ))}
          <div className="text-[10px] text-hacker-text-dim">
            {t('settings.mcp.directPrefix')} <code className="text-hacker-accent">"exposure": "direct"</code>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Props ──────────────────────────────────────────────

interface Props {
  onClose: () => void;
  session: any;
  onModelApplied?: () => void;
  onLayoutChange?: () => void;
  activeProjectId?: string;
}

// ── Main Component ─────────────────────────────────────

export function SettingsModal({ onClose, session, onModelApplied, onLayoutChange, activeProjectId }: Props) {
  const [tab, setTab] = useState<TabId>("models");

  // ── i18n (déclaré en tête : utilisé par les handlers de modèles ci-dessous) ──
  const { t, lang, setLang, supportedLanguages } = useTranslation();

  // ── Model Library state ──
  const [library, setLibrary] = useState<ModelLibrary | null>(null);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const loadLibrary = useCallback(async () => {
    try {
      const res = await fetch("/api/model-library");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setLibrary(data && typeof data === "object" && !Array.isArray(data) ? data : null);
    } catch (e: any) { setError(e.message); }
  }, []);

  const loadProviders = useCallback(async () => {
    try {
      const res = await fetch("/api/providers");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setProviders(Array.isArray(data) ? data : []);
    } catch (e: any) { setError(e.message); }
  }, []);

  useEffect(() => { loadLibrary(); loadProviders(); }, [loadLibrary, loadProviders]);

  const handleAddModels = async (models: Omit<RegisteredModel, "id">[]) => {
    setLoading(true); setError("");
    try {
      setLibrary(await addModels(models, apiErrorLabels(t)));
      // Message unifié avec ModelLibraryModal (i18n) — cf. rapport dédoublonnage.
      setStatus(t('modelLibrary.modelsAdded'));
      onModelApplied?.();
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  };

  const handleUpdateModel = async (id: string, updates: Partial<RegisteredModel>) => {
    try {
      setLibrary(await updateModel(id, updates, apiErrorLabels(t)));
      onModelApplied?.();
    } catch (e: any) { setError(e.message); }
  };

  const handleRemoveModel = async (id: string) => {
    try {
      setLibrary(await removeModel(id, apiErrorLabels(t)));
    } catch (e: any) { setError(e.message); }
  };

  const handleSetDefault = async (id: string) => {
    try {
      setLibrary(await setDefaultModel(id, apiErrorLabels(t)));
      onModelApplied?.();
    } catch (e: any) { setError(e.message); }
  };

  // Modèles réellement capables de vision (capacité RÉSOLUE : override manuel >
  // détection autoritaire du provider > heuristique de nom). Source unique du
  // sélecteur « Vision Model » ET de son compteur.
  const visionCapableCount = (library?.models || []).filter(m => resolveModelCapability(m, "vision")).length;

  // ── Extensions state ──
  const [pkgList, setPkgList] = useState<PackageInfo[]>([]);
  const [available, setAvailable] = useState<AvailableResources>({ extensions: [], skills: [], prompts: [], themes: [] });
  const [piSettings, setPiSettings] = useState<Record<string, any>>({});
  const [newSource, setNewSource] = useState("");
  const [extError, setExtError] = useState<string | null>(null);
  const [reloadStatus, setReloadStatus] = useState<string | null>(null);
  // F19 : le passage à null après succès est différé de 3 s ; l'id est nettoyé
  // au démontage (sinon setState sur composant démonté).
  const reloadResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (reloadResetTimer.current !== null) clearTimeout(reloadResetTimer.current);
  }, []);
  const [adding, setAdding] = useState(false);

  const loadExtData = useCallback(async () => {
    setLoading(true);
    setExtError(null);
    try {
      const [pkgRes, availRes, settingsRes] = await Promise.all([
        fetch("/api/pi/packages"),
        fetch("/api/pi/available"),
        fetch("/api/pi"),
      ]);
      if (pkgRes.ok) setPkgList(await pkgRes.json());
      if (availRes.ok) setAvailable(await availRes.json());
      if (settingsRes.ok) setPiSettings(await settingsRes.json());
    } catch (e: any) {
      setExtError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "extensions") loadExtData();
  }, [tab, loadExtData]);

  const addPackage = async () => {
    if (!newSource.trim() || adding) return;
    setAdding(true);
    setExtError(null);
    try {
      const res = await fetch("/api/pi/packages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: newSource.trim() }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t('settings.extensions.addError'));
      }
      const data = await res.json();
      setPkgList(data.packages || []);
      setNewSource("");
      if (data.warning) setExtError(data.warning);
    } catch (e: any) {
      setExtError(e.message);
    } finally {
      setAdding(false);
    }
  };

  const removePackage = async (source: string) => {
    setLoading(true);
    setExtError(null);
    try {
      const res = await fetch(`/api/pi/packages/${encodeURIComponent(source)}`, { method: "DELETE" });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const message = data?.error || t("settings.general.saveError");
        setExtError(message);
        toast(message, "error");
        return;
      }
      setPkgList(data?.packages || []);
    } catch (e: any) {
      setExtError(e.message);
      toast(e.message || t("settings.general.saveError"), "error");
    } finally {
      setLoading(false);
    }
  };

  const toggleResource = async (type: ResourceType, source: string, enabled: boolean) => {
    setLoading(true);
    setExtError(null);
    try {
      const res = await fetch("/api/pi/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, source, enabled }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const message = data?.error || t("settings.general.saveError");
        setExtError(message);
        toast(message, "error");
        return;
      }
      setPiSettings((prev: any) => ({ ...prev, [type]: data?.[type] }));
    } catch (e: any) {
      setExtError(e.message);
      toast(e.message || t("settings.general.saveError"), "error");
    } finally {
      setLoading(false);
    }
  };

  const currentExtensions: string[] = piSettings.extensions || [];
  const currentSkills: string[] = piSettings.skills || [];
  const currentPrompts: string[] = piSettings.prompts || [];
  const currentThemes: string[] = piSettings.themes || [];

  // Reload Pi session after extension/skill changes
  const reloadSession = useCallback(async () => {
    if (!activeProjectId) return;
    setReloadStatus("reloading");
    try {
      const res = await fetch("/api/pi/reload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: activeProjectId }),
      });
      if (res.ok) {
        setReloadStatus("done");
        if (reloadResetTimer.current !== null) clearTimeout(reloadResetTimer.current);
        reloadResetTimer.current = setTimeout(() => setReloadStatus(null), 3000);
      } else {
        const data = await res.json();
        setReloadStatus(null);
        setExtError(data.error || t('settings.extensions.reloadError'));
      }
    } catch (e: any) {
      setReloadStatus(null);
      setExtError(e.message);
    }
  }, [activeProjectId]);

  // ── General parameters state ──
  // ── Mode d'ouverture des images & previews (reflète utils/preview-mode) ──
  // S'abonne au CustomEvent pour rester synchrone avec la toolbar 🪟 ; le clic
  // appelle setPreviewMode (persiste + émet) → effet LIVE sans reload.
  const [previewMode, setPreviewModeState] = useState<PreviewMode>(() => getPreviewMode());
  useEffect(() => onPreviewModeChange(setPreviewModeState), []);

  const [authUser, setAuthUser] = useState(() => localStorage.getItem("pi-web-auth-user") || "");
  const [authPass, setAuthPass] = useState(() => localStorage.getItem("pi-web-auth-pass") || "");
  const [showPass, setShowPass] = useState(false);
  // ── Réglage « détail d'affichage déplié par défaut » (LOT 1) ──
  // Renommé depuis thinkExpand (pi-web-thinking-expand → pi-web-display-detail,
  // migration one-shot dans utils/display-detail). L'écriture passe par
  // writeDisplayDetailExpanded : elle notifie ChatView → le changement
  // s'applique immédiatement aux blocs déjà montés (objectif clé du lot 1).
  const [displayDetailExpanded, setDisplayDetailExpanded] = useState(() => readDisplayDetailExpanded());
  // Synchronisation inverse Ctrl+T → modal (même source de vérité).
  useEffect(() => subscribeDisplayDetail(setDisplayDetailExpanded), []);

  // ── Concurrency state ──
  const [maxLLMSlots, setMaxLLMSlots] = useState(3);
  // Délai d'attente en file, stocké en millisecondes (affiché en secondes).
  const [queueTimeoutMs, setQueueTimeoutMs] = useState(3_600_000);
  // Détecteur de silence de flux (stocké en ms, affiché en minutes ; 0 = illimité).
  const [streamSilenceTimeoutMs, setStreamSilenceTimeoutMs] = useState(900000);
  // Garde-fou de dernier recours (stocké en ms, affiché en minutes ; 0 = désactivé).
  const [agentHardTimeoutMs, setAgentHardTimeoutMs] = useState(0);
  // Marge de SORTIE (plafond « sortie ≤ fenêtre − entrée ») : texte du champ,
  // vide = marge automatique (1 % de la fenêtre, bornée 1 024 … 4 096).
  const [outputMargin, setOutputMargin] = useState<string>("");
  const [concurrencyStats, setConcurrencyStats] = useState<any>(null);

  // ── Webclaw config state ──
  // Durcissement (lot XSS) : la clé n'est plus renvoyée par l'API. Le champ
  // reste vide = la clé existante est conservée au save (keep-if-absent).
  const [webclawUrl, setWebclawUrl] = useState("");
  const [webclawApiKey, setWebclawApiKey] = useState("");
  const [webclawHasApiKey, setWebclawHasApiKey] = useState(false);
  const [webclawKeyPreview, setWebclawKeyPreview] = useState("");

  // ── Tavily config state ──
  const [tavilyApiKey, setTavilyApiKey] = useState("");
  const [tavilyHasApiKey, setTavilyHasApiKey] = useState(false);
  const [tavilyKeyPreview, setTavilyKeyPreview] = useState("");

  const loadWebclawConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/webclaw");
      if (res.ok) {
        const data = await res.json();
        setWebclawUrl(data.url || "");
        setWebclawApiKey("");  // clé jamais renvoyée : champ vide = inchangée
        setWebclawHasApiKey(!!data.hasApiKey);
        setWebclawKeyPreview(data.apiKeyPreview || "");
      }
    } catch {}
  }, []);

  const saveWebclawConfig = async () => {
    try {
      const res = await fetch("/api/settings/webclaw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // apiKey omis si le champ est vide → le backend garde la clé existante
        body: JSON.stringify({ url: webclawUrl, ...(webclawApiKey ? { apiKey: webclawApiKey } : {}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast(data?.error || t("settings.general.saveError"), "error");
        return;
      }
      setWebclawApiKey("");
      if (data) {
        setWebclawHasApiKey(!!data.hasApiKey);
        setWebclawKeyPreview(data.apiKeyPreview || "");
      }
      toast(t('common.saved'), "success");
    } catch (e: any) {
      console.error("[webclaw] Failed to save:", e);
      toast(t("settings.general.saveError"), "error");
    }
  };

  const loadTavilyConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/tavily");
      if (res.ok) {
        const data = await res.json();
        setTavilyApiKey("");  // clé jamais renvoyée : champ vide = inchangée
        setTavilyHasApiKey(!!data.hasApiKey);
        setTavilyKeyPreview(data.apiKeyPreview || "");
      }
    } catch {}
  }, []);

  const saveTavilyConfig = async () => {
    try {
      const res = await fetch("/api/settings/tavily", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // apiKey omis si le champ est vide → la clé existante est conservée
        ...(tavilyApiKey ? { body: JSON.stringify({ apiKey: tavilyApiKey }) } : { body: JSON.stringify({}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast(data?.error || t("settings.general.saveError"), "error");
        return;
      }
      setTavilyApiKey("");
      setTavilyHasApiKey((prev) => prev || !!tavilyApiKey);
      if (tavilyApiKey) setTavilyKeyPreview(`••••${tavilyApiKey.slice(-4)}`);
      toast(t('common.saved'), "success");
    } catch (e: any) {
      console.error("[tavily] Failed to save:", e);
      toast(t("settings.general.saveError"), "error");
    }
  };

  const loadConcurrencyConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/concurrency");
      const data = await res.json();
      setMaxLLMSlots(data.config.maxLLMSlots ?? 3);
      setQueueTimeoutMs(data.config.queueTimeoutMs ?? 3_600_000);
      setStreamSilenceTimeoutMs(data.config.streamSilenceTimeoutMs ?? 900000);
      setAgentHardTimeoutMs(data.config.agentHardTimeoutMs ?? 0);
      setConcurrencyStats(data.stats);
    } catch {}
  }, []);

  // Rafraîchit uniquement les stats (usage live par provider), sans toucher au
  // formulaire : utilisé par l'auto-refresh tant que la modale est ouverte.
  const refreshConcurrencyStats = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/concurrency");
      if (!res.ok) return;
      const data = await res.json();
      setConcurrencyStats(data.stats);
    } catch {}
  }, []);

  const saveConcurrency = async () => {
    try {
      const res = await fetch("/api/settings/concurrency", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // La limite par provider se règle désormais dans la fiche du provider
        // (model-library) : on n'envoie plus providerMaxLLMSlots ici pour ne pas
        // écraser la map moteur dérivée des providers.
        body: JSON.stringify({
          maxLLMSlots,
          queueTimeoutMs,
          streamSilenceTimeoutMs,
          agentHardTimeoutMs,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        // Validation serveur refusée (ex. valeur hors 1..20) → toast erreur.
        // Validation serveur : `code` traduit si connu, sinon texte brut.
        toast(resolveServerError(t, data, t("settings.general.concurrency.saveError")), "error");
        return;
      }
      setConcurrencyStats(data.stats);
      toast(t('common.saved'), "success");
    } catch (e: any) {
      console.error("[concurrency] Failed to save:", e);
      toast(t("settings.general.concurrency.saveError"), "error");
    }
  };

  // Load concurrency config on mount
  useEffect(() => { loadConcurrencyConfig(); }, [loadConcurrencyConfig]);

  // ── Marge de SORTIE (réglage global, stocké côté serveur) ──
  const loadOutputMargin = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/output-margin");
      if (!res.ok) return;
      const data = await res.json();
      setOutputMargin(typeof data.margin === "number" ? String(data.margin) : "");
    } catch { /* réglage optionnel : on garde le défaut */ }
  }, []);

  const saveOutputMargin = async () => {
    try {
      const raw = outputMargin.trim();
      const margin = raw === "" ? null : Number(raw);
      if (margin !== null && !Number.isInteger(margin)) {
        toast(t("settings.general.outputCap.saveError"), "error");
        return;
      }
      const res = await fetch("/api/settings/output-margin", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ margin }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast(resolveServerError(t, data, t("settings.general.outputCap.saveError")), "error");
        return;
      }
      setOutputMargin(typeof data?.margin === "number" ? String(data.margin) : "");
      toast(t("common.saved"), "success");
    } catch (e: any) {
      console.error("[output-cap] Failed to save margin:", e);
      toast(t("settings.general.outputCap.saveError"), "error");
    }
  };

  useEffect(() => { loadOutputMargin(); }, [loadOutputMargin]);
  // Auto-refresh de l'usage par provider, tant que l'onglet Général est actif
  // (= la modale est ouverte) ; le timer est nettoyé au changement d'onglet
  // et au démontage du composant.
  useEffect(() => {
    if (tab !== "general") return;
    const timer = setInterval(refreshConcurrencyStats, 3000);
    return () => clearInterval(timer);
  }, [tab, refreshConcurrencyStats]);
  useEffect(() => { loadWebclawConfig(); }, [loadWebclawConfig]);
  useEffect(() => { loadTavilyConfig(); }, [loadTavilyConfig]);

  const saveAuth = () => {
    if (authUser) {
      localStorage.setItem("pi-web-auth-user", authUser);
      localStorage.setItem("pi-web-auth-pass", authPass);
    } else {
      localStorage.removeItem("pi-web-auth-user");
      localStorage.removeItem("pi-web-auth-pass");
    }
    toast(t('common.saved'), "success");
  };

  // ── i18n ──
  // (useTranslation déclaré en tête de composant — voir plus haut)

  // ── Tabs ──
  const TABS: { id: TabId; icon: React.ReactNode; label: string }[] = [
    { id: "models", icon: <PiLogo className="w-4 h-4 inline" />, label: t('settings.tabs.models') },
    { id: "analysis", icon: "🔬", label: t('settings.tabs.analysis') },
    { id: "extensions", icon: "📦", label: t('settings.tabs.extensions') },
    { id: "general", icon: "⚙", label: t('settings.tabs.general') },
    { id: "images", icon: "🖼", label: t('settings.tabs.images') },
    { id: "memory", icon: <HolafIcon name="brain" size={14} />, label: t('settings.tabs.memory') },
    { id: "security", icon: <HolafIcon name="shield" size={14} />, label: t('settings.tabs.security') },
    { id: "buildfarm", icon: <HolafIcon name="terminal" size={14} />, label: t('settings.tabs.buildfarm') },
    { id: "shortcuts", icon: <HolafIcon name="keyboard" size={14} />, label: t('settings.tabs.shortcuts') },
    { id: "layout", icon: "⊞", label: t('settings.tabs.layout') },
    { id: "api-keys", icon: "🔑", label: t('settings.tabs.apiKeys') },
  ];

  // Sub-tab state for Model Library (persists across main tab switches)
  const [modelSubTab, setModelSubTab] = useState<"providers" | "models">("providers");
  const [extSubTab, setExtSubTab] = useState<"packages" | "resources">("packages");

  return (
    <ModalDialog id="settings" onClose={onClose}>
      <div className="w-full h-full flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-hacker-border shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-hacker-accent text-sm font-bold tracking-wider"><PiLogo className="w-4 h-4 inline" /> {t('settings.title')}</span>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="text-hacker-text-dim hover:text-hacker-error">
              <HolafIcon name="x" size={16} />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-hacker-border shrink-0">
          {TABS.map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-4 py-2 text-xs font-bold tracking-wider transition-colors ${
                tab === t.id
                  ? "text-hacker-accent border-b-2 border-hacker-accent bg-hacker-accent/5"
                  : "text-hacker-text-dim hover:text-hacker-text-bright"
              }`}
            >
              <span className="mr-1.5">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>

        {/* Status/Error */}
        {status && (
          <div className="mx-3 mt-2 px-3 py-1.5 text-hacker-accent text-xs border border-hacker-accent/30 bg-hacker-accent/5">
            {status}
          </div>
        )}
        {(error || extError) && (
          <div className="mx-3 mt-2 px-3 py-2 bg-hacker-error/10 text-hacker-error text-xs">
            {error || extError}
            <button onClick={() => { setError(""); setExtError(null); }} className="ml-2 text-hacker-text-dim hover:text-hacker-error">✕</button>
          </div>
        )}

        {/* Content */}
        <div className="flex-1 overflow-auto">
          {/* Model Library Tab */}
          {tab === "models" && library && (
            <div className="p-3">
              <div className="flex gap-1 mb-3 border-b border-hacker-border pb-1">
                {(["providers", "models"] as const).map(st => (
                  <button key={st} onClick={() => setModelSubTab(st)}
                    className={`px-3 py-1.5 text-xs border-b-2 transition-colors ${
                      modelSubTab === st
                        ? "border-hacker-accent text-hacker-accent"
                        : "border-transparent text-hacker-text-dim hover:text-hacker-text"
                    }`}>
                    {st === "providers" ? <>🏢 {t('modelLibrary.providers')}</> : <>🤖 {t('modelLibrary.models')}</>}
                  </button>
                ))}
              </div>
              {modelSubTab === "providers" ? (
                <ProvidersTab providers={providers} setProviders={setProviders} setError={setError} />
              ) : (
                <ModelsTab
                  library={library}
                  providers={providers}
                  onAdd={handleAddModels}
                  onUpdate={handleUpdateModel}
                  onRemove={handleRemoveModel}
                  onSetDefault={handleSetDefault}
                  loading={loading}
                  setLoading={setLoading}
                  setError={setError}
                  setStatus={setStatus}
                  refreshLibrary={async () => {
                    // Idem ModelLibraryModal : après un scan, notifier l'app pour
                    // que le sélecteur d'en-tête relise les niveaux supportés.
                    await loadLibrary();
                    onModelApplied?.();
                  }}
                  // Le bloc de réglage de la marge de sortie (« ⤒ PLAFOND DE SORTIE »)
                  // vit dans l'onglet Général de CETTE modale : renvoi direct.
                  onOpenMarginSettings={() => setTab("general")}
                />
              )}
            </div>
          )}


          {/* Analysis Models Tab */}
          {tab === "analysis" && library && (
            <div className="p-3 space-y-4">
              <div className="text-hacker-accent text-sm font-bold mb-2">🔬 {t('settings.analysis.title')}</div>
              <div className="text-xs text-hacker-text-dim mb-4">
                {t('settings.analysis.intro')}
              </div>

              {/* Vision Model */}
              <div className="border border-hacker-border rounded p-3">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
                      <span>🖼️</span> {t('settings.analysis.visionModelTitle')}
                    </div>
                    <div className="text-[10px] text-hacker-text-dim mt-0.5">
                      {t('settings.analysis.visionModelDesc')}
                    </div>
                  </div>
                  {library.visionModelId && (
                    <button
                      onClick={async () => {
                        try {
                          const res = await fetch("/api/model-library/vision-model", { method: "DELETE" });
                          if (res.ok) setLibrary(await res.json());
                        } catch (e: any) { setError(e.message); }
                      }}
                      className="text-[10px] text-hacker-text-dim hover:text-hacker-error"
                    >
                      {t('settings.clear')}
                    </button>
                  )}
                </div>
                <select
                  aria-label={t('settings.analysis.visionModelAria')}
                  value={library.visionModelId || ""}
                  onChange={async (e) => {
                    const id = e.target.value;
                    if (!id) return;
                    try {
                      const res = await fetch(`/api/model-library/vision-model/${encodeURIComponent(id)}`, { method: "PUT" });
                      if (res.ok) setLibrary(await res.json());
                      else { const d = await res.json().catch(() => ({})); setError(d.error || t('common.requestFailed')); }
                    } catch (e: any) { setError(e.message); }
                  }}
                  className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                >
                  <option value="">{t('settings.analysis.noneUseMainModel')}</option>
                  {(library.models || [])
                    // Capacité RÉSOLUE (override manuel > détection autoritaire du
                    // provider > heuristique de nom) : un modèle dont la vision est
                    // confirmée par le provider mais dont le nom n'est pas reconnu par
                    // `inferVision` (ex. « Clef », « Deepseek-Fast »), ou coché
                    // « Vision : Oui » à la main, DOIT apparaître ici.
                    .filter(m => resolveModelCapability(m, "vision"))
                    .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
                <div className="text-[10px] text-hacker-text-dim mt-1">
                  {visionCapableCount === 0
                    ? t('settings.analysis.noVisionModels')
                    : t('settings.analysis.visionModelsAvailable', visionCapableCount)}
                </div>
              </div>

              {/* Audio Model */}
              <div className="border border-hacker-border rounded p-3">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
                      <span>🎵</span> {t('settings.analysis.audioModelTitle')}
                    </div>
                    <div className="text-[10px] text-hacker-text-dim mt-0.5">
                      {t('settings.analysis.audioModelDesc')}
                    </div>
                  </div>
                  {library.audioModelId && (
                    <button
                      onClick={async () => {
                        try {
                          const res = await fetch("/api/model-library/audio-model", { method: "DELETE" });
                          if (res.ok) setLibrary(await res.json());
                        } catch (e: any) { setError(e.message); }
                      }}
                      className="text-[10px] text-hacker-text-dim hover:text-hacker-error"
                    >
                      {t('settings.clear')}
                    </button>
                  )}
                </div>
                <select
                  value={library.audioModelId || ""}
                  onChange={async (e) => {
                    const id = e.target.value;
                    if (!id) return;
                    try {
                      const res = await fetch(`/api/model-library/audio-model/${encodeURIComponent(id)}`, { method: "PUT" });
                      if (res.ok) setLibrary(await res.json());
                      else { const d = await res.json().catch(() => ({})); setError(d.error || t('common.requestFailed')); }
                    } catch (e: any) { setError(e.message); }
                  }}
                  className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                >
                  <option value="">{t('settings.analysis.notConfigured')}</option>
                  {(library.models || [])
                    .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
                <div className="text-[10px] text-hacker-text-dim mt-1">
                  {t('settings.analysis.audioWhisperNote')}
                </div>
              </div>

              {/* Commit Model (existing) */}
              <div className="border border-hacker-border rounded p-3">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
                      <span>📝</span> {t('settings.analysis.commitModelTitle')}
                    </div>
                    <div className="text-[10px] text-hacker-text-dim mt-0.5">
                      {t('settings.analysis.commitModelDesc')}
                    </div>
                  </div>
                  {library.commitModelId && (
                    <button
                      onClick={async () => {
                        try {
                          const res = await fetch("/api/model-library/commit-model", { method: "DELETE" });
                          if (res.ok) setLibrary(await res.json());
                        } catch (e: any) { setError(e.message); }
                      }}
                      className="text-[10px] text-hacker-text-dim hover:text-hacker-error"
                    >
                      {t('settings.clear')}
                    </button>
                  )}
                </div>
                <select
                  value={library.commitModelId || ""}
                  onChange={async (e) => {
                    const id = e.target.value;
                    if (!id) return;
                    try {
                      const res = await fetch(`/api/model-library/commit-model/${encodeURIComponent(id)}`, { method: "PUT" });
                      if (res.ok) setLibrary(await res.json());
                      else { const d = await res.json().catch(() => ({})); setError(d.error || t('common.requestFailed')); }
                    } catch (e: any) { setError(e.message); }
                  }}
                  className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                >
                  <option value="">{t('settings.analysis.useDefaultModel')}</option>
                  {(library.models || [])
                    .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </div>

              {/* Librarian Model */}
              <div className="border border-hacker-border rounded p-3">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
                      <span>📚</span> {t('settings.analysis.librarianModelTitle')}
                    </div>
                    <div className="text-[10px] text-hacker-text-dim mt-0.5">
                      {t('settings.analysis.librarianModelDesc')}
                    </div>
                  </div>
                  {library.librarianModelId && (
                    <button
                      onClick={async () => {
                        try {
                          const res = await fetch("/api/model-library/librarian-model", { method: "DELETE" });
                          if (res.ok) setLibrary(await res.json());
                        } catch (e: any) { setError(e.message); }
                      }}
                      className="text-[10px] text-hacker-text-dim hover:text-hacker-error"
                    >
                      {t('settings.clear')}
                    </button>
                  )}
                </div>
                <select
                  value={library.librarianModelId || ""}
                  onChange={async (e) => {
                    const id = e.target.value;
                    if (!id) return;
                    try {
                      const res = await fetch(`/api/model-library/librarian-model/${encodeURIComponent(id)}`, { method: "PUT" });
                      if (res.ok) setLibrary(await res.json());
                      else { const d = await res.json().catch(() => ({})); setError(d.error || t('common.requestFailed')); }
                    } catch (e: any) { setError(e.message); }
                  }}
                  className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                >
                  <option value="">{t('settings.analysis.useDefaultModel')}</option>
                  {(library.models || [])
                    .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </div>

              {/* How it works */}
              <div className="border border-hacker-accent/20 bg-hacker-accent/5 rounded p-3">
                <div className="text-xs text-hacker-text-bright font-bold mb-2">{t('settings.analysis.howItWorks.title')}</div>
                <div className="text-[11px] text-hacker-text-dim space-y-1.5">
                  <div><span className="text-green-400">{t('settings.analysis.howItWorks.pdfLabel')}</span> {t('settings.analysis.howItWorks.pdfDesc')}</div>
                  <div><span className="text-green-400">{t('settings.analysis.howItWorks.imagesLabel')}</span> {t('settings.analysis.howItWorks.imagesDesc')}</div>
                  <div><span className="text-yellow-400">{t('settings.analysis.howItWorks.audioLabel')}</span> {t('settings.analysis.howItWorks.audioDesc')}</div>
                  <div><span className="text-yellow-400">{t('settings.analysis.howItWorks.videoLabel')}</span> {t('settings.analysis.howItWorks.videoDesc')}</div>
                </div>
              </div>

              {/* Webclaw Configuration */}
              <div className="border border-hacker-border rounded p-3">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
                      <span>🕸️</span> {t('settings.analysis.webclawTitle')}
                    </div>
                    <div className="text-[10px] text-hacker-text-dim mt-0.5">
                      {t('settings.analysis.webclawDesc')}
                    </div>
                  </div>
                </div>
                <div className="space-y-2">
                  <div>
                    <label className="text-hacker-text-dim text-xs block mb-1">{t('settings.analysis.webclawUrlLabel')}</label>
                    <input
                      type="text"
                      value={webclawUrl}
                      onChange={e => setWebclawUrl(e.target.value)}
                      placeholder="http://localhost:3001"
                      className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-hacker-text-dim text-xs block mb-1">{t('settings.analysis.apiKeyLabel')}</label>
                    <input
                      type="password"
                      value={webclawApiKey}
                      onChange={e => setWebclawApiKey(e.target.value)}
                      placeholder={webclawHasApiKey ? webclawKeyPreview : "••••••••"}
                      className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                    />
                  </div>
                  <button
                    onClick={saveWebclawConfig}
                    className="btn-hacker text-xs px-4 py-1.5"
                  >
                    {t('settings.analysis.save')}
                  </button>
                </div>
              </div>

              {/* Tavily Configuration */}
              <div className="border border-hacker-border rounded p-3">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
                      <span>🔍</span> {t('settings.analysis.tavilyTitle')}
                    </div>
                    <div className="text-[10px] text-hacker-text-dim mt-0.5">
                      {t('settings.analysis.tavilyDesc')}
                    </div>
                  </div>
                </div>
                <div className="space-y-2">
                  <div>
                    <label className="text-hacker-text-dim text-xs block mb-1">{t('settings.analysis.apiKeyLabel')}</label>
                    <input
                      type="password"
                      value={tavilyApiKey}
                      onChange={e => setTavilyApiKey(e.target.value)}
                      placeholder={tavilyHasApiKey ? tavilyKeyPreview : "tvly-••••••••"}
                      className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="text-[10px] text-hacker-text-dim">
                      {t('settings.analysis.tavilyFreeKeyPrefix')} <a href="https://tavily.com" target="_blank" rel="noopener noreferrer" className="text-hacker-accent hover:underline">tavily.com</a> {t('settings.analysis.tavilyFreeKeySuffix')}
                    </div>
                    <button
                      onClick={saveTavilyConfig}
                      className="btn-hacker text-xs px-4 py-1.5"
                    >
                      {t('settings.analysis.save')}
                    </button>
                  </div>
                </div>
              </div>

              {/* Libry — service libraire (Pi-Web en est client) + interrupteur
                  `librarian.backend` (local | libry). Coexiste provisoirement
                  avec WebClaw/Tavily (leur retrait = Lot C, après la bascule). */}
              <LibrySection />
            </div>
          )}

          {/* Extensions & Skills Tab */}
          {tab === "extensions" && (
            <div className="p-3">
              <div className="mb-3 border border-hacker-warn/20 bg-hacker-warn/5 p-2 rounded">
                <div className="text-[11px] text-hacker-text-dim mb-1.5">
                  {t('settings.extensions.reloadHint')}
                </div>
                <button
                  onClick={reloadSession}
                  disabled={reloadStatus === "reloading" || !activeProjectId}
                  className={`btn-hacker text-[10px] px-2 py-0.5 ${
                    reloadStatus === "done" ? "!bg-green-600/20 !border-green-600/50 !text-green-400" : ""
                  }`}
                >
                  {reloadStatus === "reloading" ? t('settings.extensions.reloading') : reloadStatus === "done" ? t('settings.extensions.reloaded') : t('settings.extensions.reloadSession')}
                </button>
              </div>
              <div className="flex gap-1 mb-3 border-b border-hacker-border pb-1">
                {(["packages", "resources"] as const).map(st => (
                  <button key={st} onClick={() => setExtSubTab(st)}
                    className={`px-3 py-1.5 text-xs border-b-2 transition-colors ${
                      extSubTab === st
                        ? "border-hacker-accent text-hacker-accent"
                        : "border-transparent text-hacker-text-dim hover:text-hacker-text"
                    }`}>
                    {st === "packages" ? t('settings.extensions.subTabs.packages') : t('settings.extensions.subTabs.resources')}
                  </button>
                ))}
              </div>

              {extSubTab === "packages" ? (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newSource}
                      onChange={e => setNewSource(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && addPackage()}
                      placeholder={t('settings.extensions.packagePlaceholder')}
                      className="flex-1 bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                    />
                    <button
                      onClick={addPackage}
                      disabled={adding || !newSource.trim()}
                      className="btn-hacker text-xs px-3 py-1.5 flex items-center gap-1 shrink-0"
                    >
                      {adding ? t('settings.extensions.installing') : t('settings.extensions.add')}
                    </button>
                  </div>

                  {pkgList.length === 0 ? (
                    <div className="text-hacker-text-dim text-xs text-center py-8">
                      {t('settings.extensions.noPackages')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {pkgList.map(pkg => (
                        <div key={pkg.source} className="flex items-center gap-2 bg-hacker-bg/50 border border-hacker-border rounded px-3 py-2">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${pkg.installed ? "bg-hacker-accent" : "bg-hacker-error"}`} />
                          <div className="flex-1 min-w-0">
                            <div className="text-xs text-hacker-text-bright truncate font-mono">{pkg.source}</div>
                            <div className="text-[10px] text-hacker-text-dim flex items-center gap-2">
                              <span className="uppercase">{pkg.type || t('settings.extensions.unknownType')}</span>
                              {pkg.scope === "project" && <span className="text-hacker-warn">{t('settings.extensions.scopeProject')}</span>}
                            </div>
                          </div>
                          <button onClick={() => removePackage(pkg.source)}
                            className="text-hacker-text-dim hover:text-hacker-error shrink-0" title={t('settings.extensions.remove')}>
                            <HolafIcon name="trash" size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <ResourceSection type="extensions" items={currentExtensions} available={available.extensions} onToggle={toggleResource} onAdd={s => toggleResource("extensions", s, true)} disabled={loading} />
                  <ResourceSection type="skills" items={currentSkills} available={available.skills} onToggle={toggleResource} onAdd={s => toggleResource("skills", s, true)} disabled={loading} />
                  <ResourceSection type="prompts" items={currentPrompts} available={available.prompts || []} onToggle={toggleResource} onAdd={s => toggleResource("prompts", s, true)} disabled={loading} />
                  <ResourceSection type="themes" items={currentThemes} available={available.themes} onToggle={toggleResource} onAdd={s => toggleResource("themes", s, true)} disabled={loading} />

                  <McpSection summary={available.mcp} />

                  <div className="pt-2 border-t border-hacker-border">
                    <div className="text-xs text-hacker-text-dim mb-2">{t('settings.extensions.manualAddLabel')}</div>
                    <div className="flex gap-2">
                      <select id="resource-type-select" className="bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-2 py-1 rounded">
                        <option value="extensions">{t('settings.extensions.manualType.extension')}</option>
                        <option value="skills">{t('settings.extensions.manualType.skill')}</option>
                        <option value="prompts">{t('settings.extensions.manualType.prompt')}</option>
                        <option value="themes">{t('settings.extensions.manualType.theme')}</option>
                      </select>
                      <input type="text" id="resource-path-input" placeholder="./path/to/resource"
                        className="flex-1 bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1 rounded focus:border-hacker-accent outline-none" />
                      <button onClick={() => {
                        const type = (document.getElementById("resource-type-select") as HTMLSelectElement).value as ResourceType;
                        const path = (document.getElementById("resource-path-input") as HTMLInputElement).value.trim();
                        if (path) toggleResource(type, path, true);
                      }} disabled={loading} className="btn-hacker text-xs px-3 py-1 flex items-center gap-1">
                        <HolafIcon name="plus" size={12} /> {t('settings.extensions.add')}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="mt-3 pt-2 border-t border-hacker-border text-[10px] text-hacker-text-dim flex items-center gap-3">
                <span>{t('settings.extensions.configPrefix')} <code className="text-hacker-accent">~/.pi/agent/settings.json</code></span>
              </div>
            </div>
          )}

          {/* General Parameters Tab */}
          {tab === "general" && (
            <div className="p-3 space-y-4">
              {/* Auth Section */}
              <div className="border border-hacker-border bg-hacker-surface/50">
                <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
                  <HolafIcon name="shield" size={14} className="text-hacker-accent" />
                  <span className="text-xs font-bold text-hacker-accent tracking-wider">{t('settings.general.auth.title')}</span>
                </div>
                <div className="p-3 space-y-3">
                  <p className="text-[11px] text-hacker-text-dim">
                    {t('settings.general.auth.description')}
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-hacker-text-dim text-xs block mb-1">{t('settings.general.auth.username')}</label>
                      <input
                        type="text"
                        value={authUser}
                        onChange={e => setAuthUser(e.target.value)}
                        placeholder={t('settings.general.auth.usernamePlaceholder')}
                        className="input-hacker w-full text-xs py-1.5 px-2"
                      />
                    </div>
                    <div>
                      <label className="text-hacker-text-dim text-xs block mb-1">{t('settings.general.auth.password')}</label>
                      <div className="flex gap-1">
                        <input
                          type={showPass ? "text" : "password"}
                          value={authPass}
                          onChange={e => setAuthPass(e.target.value)}
                          placeholder={t('settings.general.auth.passwordPlaceholder')}
                          className="input-hacker flex-1 text-xs py-1.5 px-2"
                        />
                        <button onClick={() => setShowPass(!showPass)}
                          className="btn-hacker text-xs px-2">
                          {showPass ? <HolafIcon name="eye-off" size={12} /> : <HolafIcon name="eye" size={12} />}
                        </button>
                      </div>
                    </div>
                  </div>
                  <button onClick={saveAuth}
                    className="btn-hacker text-xs px-4 py-1.5">
                    {t('settings.general.auth.save')}
                  </button>
                </div>
              </div>

              {/* Language Section */}
              <div className="border border-hacker-border bg-hacker-surface/50">
                <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
                  <span className="text-xs font-bold text-hacker-accent tracking-wider">🌐 {t('settings.general.title')}</span>
                </div>
                <div className="p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-hacker-text-dim text-xs">{t('settings.general.language')}</label>
                    <select
                      value={lang}
                      onChange={e => setLang(e.target.value as "fr" | "en")}
                      className="bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
                    >
                      <option value="">— {t('settings.general.systemDefault')} —</option>
                      <option value="fr">Français</option>
                      <option value="en">English</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Interface — ouverture des images & previews (modale interne ↔ popup) */}
              <div className="border border-hacker-border bg-hacker-surface/50">
                <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
                  <span className="text-xs font-bold text-hacker-accent tracking-wider">🪟 {t('ui.previewMode.title')}</span>
                </div>
                <div className="p-3 space-y-2">
                  <div className="text-[11px] text-hacker-text-dim">{t('ui.previewMode.desc')}</div>
                  <div className="flex items-center gap-1">
                    {(["internal", "popup"] as const).map(m => (
                      <button
                        key={m}
                        onClick={() => setPreviewMode(m)}
                        className={`text-xs px-3 py-1 border transition-colors ${
                          previewMode === m
                            ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10"
                            : "border-hacker-border text-hacker-text-dim hover:border-hacker-accent/50"
                        }`}
                      >
                        {m === "internal" ? t('ui.previewMode.internal') : t('ui.previewMode.popup')}
                      </button>
                    ))}
                  </div>
                  <div className="text-[10px] text-hacker-text-dim">
                    {previewMode === "popup" ? t('ui.previewMode.popupHint') : t('ui.previewMode.internalHint')}
                  </div>
                </div>
              </div>

              {/* Display Detail Expanded (LOT 1 — ex « Think Expand Default ») */}
              <div className="border border-hacker-border bg-hacker-surface/50">
                <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
                  <span className="text-xs font-bold text-hacker-accent tracking-wider">🧠 {t('settings.general.displayDetail')}</span>
                </div>
                <div className="p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-hacker-text-dim">{t('settings.general.displayDetailDesc')}</span>
                    <button
                      onClick={() => {
                        const next = !displayDetailExpanded;
                        setDisplayDetailExpanded(next);
                        writeDisplayDetailExpanded(next);
                      }}
                      className={`text-xs px-3 py-1 border transition-colors ${
                        displayDetailExpanded
                          ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10"
                          : "border-hacker-border text-hacker-text-dim hover:border-hacker-accent/50"
                      }`}
                    >
                      {displayDetailExpanded ? t('common.on') : t('common.off')}
                    </button>
                  </div>
                </div>
              </div>

              {/* Concurrency Section */}
              <div className="border border-hacker-border bg-hacker-surface/50">
                <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
                  <span className="text-xs font-bold text-hacker-accent tracking-wider">☎️ {t('settings.general.concurrency.title')}</span>
                </div>
                <div className="p-3 space-y-3">
                  <p className="text-[11px] text-hacker-text-dim">
                    {t('settings.general.concurrency.description')}
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-hacker-text-dim text-xs block mb-1">
                        {t('settings.general.concurrency.llmSlots')}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={MAX_PROVIDER_LIMIT}
                        value={maxLLMSlots}
                        onChange={e => setMaxLLMSlots(Math.max(1, Math.min(MAX_PROVIDER_LIMIT, parseInt(e.target.value) || 1)))}
                        className="input-hacker w-full text-xs py-1.5 px-2"
                      />
                    </div>
                  </div>

                  {/* Délai d'attente en file — affiché en secondes, stocké en ms */}
                  <div>
                    <label className="text-hacker-text-dim text-xs block mb-1">
                      {t('settings.general.concurrency.queueTimeout')}
                    </label>
                    <input
                      type="number"
                      min={QUEUE_TIMEOUT_MIN_S}
                      max={QUEUE_TIMEOUT_MAX_S}
                      value={Math.round(queueTimeoutMs / 1000)}
                      onChange={e => {
                        const seconds = Math.max(QUEUE_TIMEOUT_MIN_S, Math.min(QUEUE_TIMEOUT_MAX_S, parseInt(e.target.value) || QUEUE_TIMEOUT_MIN_S));
                        setQueueTimeoutMs(seconds * 1000);
                      }}
                      className="input-hacker w-32 text-xs py-1.5 px-2"
                    />
                    <div className="text-[10px] text-hacker-text-dim/70 mt-1">
                      {t('settings.general.concurrency.queueTimeoutHint')}
                    </div>
                  </div>

                  {/* Détecteur de SILENCE DE FLUX — liveness par événements.
                      Affiché en minutes, stocké en ms (0 = illimité). */}
                  <div className="pt-2 border-t border-hacker-border/30">
                    <div className="text-xs font-bold text-hacker-accent/90 mb-2">
                      {t('settings.general.concurrency.durationsTitle')}
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-hacker-text-dim text-xs block mb-1">
                          {t('settings.general.concurrency.silenceTimeout')}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={1440}
                          value={Math.round(streamSilenceTimeoutMs / 60000)}
                          onChange={e => {
                            const minutes = Math.max(0, Math.min(1440, parseInt(e.target.value) || 0));
                            setStreamSilenceTimeoutMs(minutes * 60000);
                          }}
                          className="input-hacker w-32 text-xs py-1.5 px-2"
                        />
                        <div className="text-[10px] text-hacker-text-dim/70 mt-1">
                          {t('settings.general.concurrency.silenceTimeoutHint')}
                        </div>
                      </div>
                      <div>
                        <label className="text-hacker-text-dim text-xs block mb-1">
                          {t('settings.general.concurrency.hardTimeout')}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={1440}
                          value={Math.round(agentHardTimeoutMs / 60000)}
                          onChange={e => {
                            const minutes = Math.max(0, Math.min(1440, parseInt(e.target.value) || 0));
                            setAgentHardTimeoutMs(minutes * 60000);
                          }}
                          className="input-hacker w-32 text-xs py-1.5 px-2"
                        />
                        <div className="text-[10px] text-hacker-text-dim/70 mt-1">
                          {t('settings.general.concurrency.hardTimeoutHint')}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Limite par provider : déplacée dans la fiche de chaque provider */}
                  <div className="pt-2 border-t border-hacker-border/30 text-[10px] text-hacker-text-dim/80">
                    {t('settings.general.concurrency.perProviderMoved')}
                  </div>

                  <button onClick={saveConcurrency}
                    className="btn-hacker text-xs px-4 py-1.5">
                    {t('settings.general.concurrency.save')}
                  </button>
                  {concurrencyStats && (
                    <div className="text-[10px] text-hacker-text-dim space-y-1 mt-2 pt-2 border-t border-hacker-border/30">
                      <div>{t('settings.general.concurrency.statsLlm', concurrencyStats.llmSlots.used, concurrencyStats.llmSlots.max, concurrencyStats.llmSlots.queue)}</div>
                      {/* Utilisation live par provider (rafraîchie toutes les 3 s) */}
                      <div className="pt-1 mt-1 border-t border-hacker-border/20">
                        <div className="font-bold">{t('settings.general.concurrency.usageByProvider')}</div>
                        {Object.keys(concurrencyStats.llmByProvider ?? {}).length === 0 ? (
                          <div className="italic text-hacker-text-dim/70">{t('settings.general.concurrency.usageEmpty')}</div>
                        ) : (
                          Object.entries(concurrencyStats.llmByProvider as Record<string, { used: number; max: number; queue: number }>)
                            .sort(([a], [b]) => a.localeCompare(b))
                            .map(([pid, u]) => (
                              <div key={pid}>{t('settings.general.concurrency.usageRow', pid, u.used, u.max, u.queue)}</div>
                            ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Plafond de SORTIE — « sortie ≤ fenêtre − entrée », par requête */}
              <div className="border border-hacker-border bg-hacker-surface/50">
                <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
                  <span className="text-xs font-bold text-hacker-accent tracking-wider">⤒ {t('settings.general.outputCap.title')}</span>
                </div>
                <div className="p-3 space-y-3">
                  <p className="text-[11px] text-hacker-text-dim">
                    {t('settings.general.outputCap.description')}
                  </p>
                  <div>
                    <label className="text-hacker-text-dim text-xs block mb-1">
                      {t('settings.general.outputCap.margin')}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={65536}
                      step={1}
                      value={outputMargin}
                      placeholder={t('settings.general.outputCap.marginAuto')}
                      onChange={e => setOutputMargin(e.target.value)}
                      className="input-hacker w-40 text-xs py-1.5 px-2"
                    />
                    <div className="text-[10px] text-hacker-text-dim/70 mt-1">
                      {t('settings.general.outputCap.marginHint')}
                    </div>
                  </div>
                  <button onClick={saveOutputMargin}
                    className="btn-hacker text-xs px-4 py-1.5">
                    {t('settings.general.outputCap.save')}
                  </button>
                </div>
              </div>

              {/* Placeholder for future options */}
              <div className="text-[11px] text-hacker-text-dim text-center py-4 border border-hacker-border/30 border-dashed">
                {t('settings.general.additional')}
              </div>            </div>
          )}

          {/* Images Tab — génération d'images via un serveur ComfyUI */}
          {tab === "images" && (
            <div className="p-3">
              <ImagesSection activeProjectId={activeProjectId} />
            </div>
          )}

          {/* Layout Tab */}
          {tab === "layout" && (
            <LayoutTab onLayoutChange={() => onLayoutChange?.()} />
          )}

          {/* Memory Tab (Lot M3) — mémoires globale + projet actif */}
          {tab === "memory" && <MemorySettingsTab activeProjectId={activeProjectId} />}

          {/* Security Tab */}
          {tab === "security" && <SecurityTab />}

          {/* Buildfarm Tab — réglage de l'autotest en fond (aucun bouton « lancer ») */}
          {tab === "buildfarm" && <BuildfarmTab />}

          {/* Shortcuts Tab */}
          {tab === "shortcuts" && <ShortcutsTab />}

          {/* API Keys Tab */}
          {tab === "api-keys" && (
            <ApiKeysTab />
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
