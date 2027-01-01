import { useState, useEffect, useCallback } from "react";
import { PiLogo } from "../common/PiLogo";
import { HolafIcon } from "../icons/HolafIcon";
import { ModalDialog } from "../common/ModalDialog";
import type { ModelLibrary, RegisteredModel, ProviderConfig, DiscoveredModel, ProviderType, OutputCapIndication } from "../../types";
import { PROVIDER_PRESETS, resolveModelCapability } from "../../types";
import { useTranslation, type TFunction } from "../../i18n";
import { resolveServerError } from "../../i18n/error-codes";
import { addModels, updateModel, removeModel, setDefaultModel, apiErrorLabels } from "../../utils/model-library-api";
import { MAX_PROVIDER_LIMIT, effectiveProviderCalls, normalizeProviderCallsInput } from "../../utils/concurrency";

// ── Props ─────────────────────────────────────────────────

interface Props {
  onClose: () => void;
  session: any;
  onModelApplied?: () => void;
}

// ── Main Component ────────────────────────────────────────

export function ModelLibraryModal({ onClose, session, onModelApplied }: Props) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<"providers" | "models">("providers");
  const [library, setLibrary] = useState<ModelLibrary | null>(null);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  // ── Load data ──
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

  // ── Handlers (logique déléguée au module partagé model-library-api) ──
  const labels = apiErrorLabels(t);

  const handleAddModels = async (models: Omit<RegisteredModel, "id">[]) => {
    setLoading(true); setError("");
    try {
      setLibrary(await addModels(models, labels));
      setStatus(t('modelLibrary.modelsAdded'));
      onModelApplied?.();
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  };

  const handleUpdateModel = async (id: string, updates: Partial<RegisteredModel>) => {
    try {
      setLibrary(await updateModel(id, updates, labels));
      onModelApplied?.();
    } catch (e: any) { setError(e.message); }
  };

  const handleRemoveModel = async (id: string) => {
    try {
      setLibrary(await removeModel(id, labels));
    } catch (e: any) { setError(e.message); }
  };

  const handleSetDefault = async (id: string) => {
    try {
      setLibrary(await setDefaultModel(id, labels));
      onModelApplied?.();
    } catch (e: any) { setError(e.message); }
  };

  if (!library) {
    return (
      <ModalDialog id="model-library-loading" onClose={onClose}>
        <span className="text-hacker-accent animate-pulse">{t('modelLibrary.loading')}</span>
      </ModalDialog>
    );
  }

  return (
    <ModalDialog id="model-library" onClose={onClose}>
      <div className="max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between mb-3">
          <span className="text-hacker-accent font-bold text-sm tracking-wider"><PiLogo className="w-4 h-4 inline" /> {t('modelLibrary.title')}</span>
          <button onClick={onClose} className="text-hacker-text-dim hover:text-hacker-text"><HolafIcon name="x" size={16} /></button>
        </div>

        {/* Status/Error */}
        {status && <div className="text-hacker-accent text-xs border border-hacker-accent/30 p-2 bg-hacker-accent/5 mb-2">{status}</div>}
        {error && <div className="text-hacker-error text-xs border border-hacker-error/30 p-2 mb-2">{t('modelLibrary.errorPrefix')}{error}</div>}

        {/* Tabs */}
        <div className="flex gap-1 mb-3 border-b border-hacker-border pb-1">
          <button onClick={() => setActiveTab("providers")}
            className={`px-3 py-1.5 text-xs border-b-2 transition-colors ${activeTab === "providers" ? "border-hacker-accent text-hacker-accent" : "border-transparent text-hacker-text-dim hover:text-hacker-text"}`}>
            🏢 {t('modelLibrary.providers')}
          </button>
          <button onClick={() => setActiveTab("models")}
            className={`px-3 py-1.5 text-xs border-b-2 transition-colors ${activeTab === "models" ? "border-hacker-accent text-hacker-accent" : "border-transparent text-hacker-text-dim hover:text-hacker-text"}`}>
            🤖 {t('modelLibrary.models')}
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          {activeTab === "providers" && (
            <ProvidersTab providers={providers} setProviders={setProviders} setError={setError} />
          )}
          {activeTab === "models" && (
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
                // Recharge la bibliothèque de la modale ET notifie l'app : après
                // un scan, le sélecteur d'en-tête (ModelQuickSwitch) doit relire
                // les niveaux de réflexion fraîchement rétro-renseignés, sinon il
                // conserve sa liste périmée (« tous les niveaux »).
                await loadLibrary();
                onModelApplied?.();
              }}
            />
          )}
        </div>
      </div>
    </ModalDialog>
  );
}

// ── Providers Tab ─────────────────────────────────────────

/**
 * Message d'erreur lisible d'une réponse HTTP en échec (jamais un secret).
 * Doctrine (docs/api-errors.md) : le serveur joint un `code` stable au texte
 * anglais → traduction par code si connue, sinon texte du serveur tel quel.
 */
async function responseError(res: Response, t: TFunction): Promise<string> {
  try {
    const data = await res.json();
    if (data && typeof data === "object") {
      const message = resolveServerError(t, data as { error?: unknown; code?: unknown });
      if (message) return message;
    }
  } catch { /* corps non JSON → statut seul */ }
  return `HTTP ${res.status}`;
}

type TestResult = { ok: boolean; message: string };

export function ProvidersTab({ providers, setProviders, setError }: {
  providers: ProviderConfig[];
  setProviders: (p: ProviderConfig[]) => void;
  setError: (e: string) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<ProviderConfig | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  // Clé du test EN COURS (id du provider pour la ligne, `panel:<id>` pour le
  // panneau d'édition). Un seul test à la fois → tous les boutons désactivés.
  const [testingKey, setTestingKey] = useState<string | null>(null);
  // Résultat du dernier test, PERSISTANT (affiché dans la ligne / le panneau)
  // jusqu'au prochain test ou jusqu'à une modification du fournisseur.
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});

  // « Ajouter » et « Modifier » sont MUTUELLEMENT EXCLUSIFS : ouvrir l'un
  // ferme l'autre. Sans cela, showAdd (testé en premier) restait vrai et
  // l'on pouvait créer un doublon au lieu de modifier le provider ciblé.
  const openAdd = () => { setEditing(null); setShowAdd(true); };
  const openEdit = (p: ProviderConfig) => { setShowAdd(false); setEditing(p); };
  // Fermer un panneau libère les deux états (retour à la liste/au bouton Ajouter).
  const closePanel = () => { setShowAdd(false); setEditing(null); };

  const clearResult = (key: string) => {
    setTestResults(prev => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleDelete = async (id: string) => {
    setError(""); // toute nouvelle action repart d'une bannière propre
    try {
      const res = await fetch(`/api/providers/${id}`, { method: "DELETE" });
      if (!res.ok) {
        setError(await responseError(res, t));
        return;
      }
      setProviders(providers.filter(p => p.id !== id));
      clearResult(id);
    } catch (e: any) { setError(e.message); }
  };

  /**
   * Teste un fournisseur. `override` (panneau d'édition) permet de tester la
   * clé/URL SAISIE mais NON ENREGISTRÉE : la route accepte `req.body.apiKey` et
   * n'écrit alors pas le statut (persist:false côté serveur).
   */
  const runTest = async (id: string, key: string, override?: { baseUrl?: string; apiKey?: string }) => {
    setError("");
    setTestingKey(key);
    const startedAt = performance.now();
    const fail = (msg: string) => {
      setTestResults(prev => ({ ...prev, [key]: { ok: false, message: t('modelLibrary.testFailure', msg) } }));
      setError(msg);
    };
    try {
      const res = await fetch(`/api/providers/${id}/test`, {
        method: "POST",
        ...(override ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(override) } : {}),
      });
      const data: any = await res.json().catch(() => null);
      const durationMs = typeof data?.durationMs === "number" ? data.durationMs : Math.round(performance.now() - startedAt);
      if (!res.ok) {
        // Refus de la route (anti-SSRF, URL invalide…) : `code` traduit si connu.
        fail(resolveServerError(t, data, `HTTP ${res.status}`));
        return;
      }
      if (data?.ok) {
        const models = Array.isArray(data.models) ? data.models : [];
        setTestResults(prev => ({
          ...prev,
          [key]: { ok: true, message: t('modelLibrary.testSuccess', models.length, durationMs / 1000) },
        }));
        // Un test réussi EFFACE l'erreur antérieure (défaut : erreur collante).
        setError("");
        // Statut + modèles découverts ont changé côté serveur : on relit.
        const refreshRes = await fetch("/api/providers");
        if (refreshRes.ok) {
          const list = await refreshRes.json();
          if (Array.isArray(list)) setProviders(list);
        }
      } else {
        // Échec du test (HTTP non-OK, clé manquante, réseau…) : le résultat porte
        // `error` + `code` (doctrine) → traduction par code, sinon texte brut.
        fail(resolveServerError(t, data, t('modelLibrary.connectionFailed')));
      }
    } catch (e: any) {
      fail(e?.message || t('modelLibrary.connectionFailed'));
    } finally {
      setTestingKey(null);
    }
  };

  return (
    <div className="space-y-2">
      {providers.map(p => {
        const preset = PROVIDER_PRESETS[p.type] || PROVIDER_PRESETS["openai-compatible"];
        const rowTesting = testingKey === p.id;
        const result = testResults[p.id];
        return (
          <div key={p.id} className="border border-hacker-border bg-hacker-surface/50">
            <div className="flex items-center gap-2 px-3 py-2">
              <span className="text-sm">{p.type === "ollama" ? "🦙" : p.type === "anthropic" ? "☁" : p.type === "google" ? "✨" : "🔗"}</span>
              <div className="flex-1 min-w-0">
                <span className="text-hacker-accent text-xs font-bold">{p.name || p.type}</span>
                <span className="text-hacker-text-dim text-[0.6875rem] ml-2">{p.type}</span>
              </div>
              <span className={`text-[0.6875rem] px-1.5 py-0.5 border ${
                p.connectionStatus === "ok" ? "border-hacker-accent/50 text-hacker-accent" :
                p.connectionStatus === "error" ? "border-hacker-error/50 text-hacker-error" :
                "border-hacker-border text-hacker-text-dim"
              }`}>
                {p.connectionStatus === "ok" ? t('modelLibrary.connected') : p.connectionStatus === "error" ? t('modelLibrary.error') : t('modelLibrary.untested')}
              </span>
              <button onClick={() => runTest(p.id, p.id)}
                disabled={testingKey !== null}
                aria-busy={rowTesting}
                title={t('modelLibrary.testSavedConfig')}
                className="btn-hacker text-[0.6875rem] px-2 py-0.5 flex items-center gap-1 disabled:opacity-50">
                {rowTesting
                  ? <><HolafIcon name="refresh" size={10} className="animate-spin" /> {t('modelLibrary.testing')}</>
                  : <><HolafIcon name="test-tube" size={10} /> {t('modelLibrary.test')}</>}
              </button>
              <button onClick={() => openEdit(p)}
                className="text-hacker-text-dim hover:text-hacker-accent"><HolafIcon name="edit" size={11} /></button>
              <button onClick={() => handleDelete(p.id)}
                className="text-hacker-text-dim hover:text-hacker-error"><HolafIcon name="trash" size={11} /></button>
            </div>
            {p.baseUrl && <div className="px-3 pb-1.5 text-[0.6875rem] text-hacker-text-dim truncate">{p.baseUrl}</div>}
            {result && (
              <div role="status" aria-live="polite"
                className={`px-3 pb-1.5 text-[0.6875rem] break-words ${result.ok ? "text-hacker-accent" : "text-hacker-error"}`}>
                {result.message}
              </div>
            )}
          </div>
        );
      })}

      {providers.length === 0 && (
        <div className="text-center text-hacker-text-dim text-xs border border-hacker-border p-6">
          {t('modelLibrary.noProvidersAdd')}
        </div>
      )}

      {/* `key` distincte par branche : tout changement de provider (ou passage
          ajout↔édition) REMONTE ProviderEditPanel et réinitialise ses états.
          Sans cela, passer de editing=A à editing=B conservait les valeurs de A. */}
      {showAdd ? (
        <ProviderEditPanel
          key="new"
          provider={null}
          onSave={async (config) => {
            setError("");
            try {
              const res = await fetch("/api/providers", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(config),
              });
              if (!res.ok) {
                // Échec : le panneau RESTE ouvert et l'erreur du serveur s'affiche.
                setError(await responseError(res, t));
                return;
              }
              const newP = await res.json();
              setProviders([...providers, newP]);
              clearResult(newP?.id);
              closePanel();
            } catch (e: any) { setError(e.message); }
          }}
          onCancel={closePanel}
        />
      ) : editing ? (
        <ProviderEditPanel
          key={editing.id}
          provider={editing}
          testing={testingKey === `panel:${editing.id}`}
          testBusy={testingKey !== null}
          testResult={testResults[`panel:${editing.id}`]}
          onTest={(override) => runTest(editing.id, `panel:${editing.id}`, override)}
          onSave={async (config) => {
            setError("");
            try {
              const res = await fetch(`/api/providers/${editing.id}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(config),
              });
              if (!res.ok) {
                // Échec : le panneau RESTE ouvert et l'erreur du serveur s'affiche.
                setError(await responseError(res, t));
                return;
              }
              const updated = await res.json();
              setProviders(providers.map(p => p.id === editing.id ? updated : p));
              // Le fournisseur a changé : l'ancien résultat de test n'est plus valable.
              clearResult(editing.id);
              clearResult(`panel:${editing.id}`);
              closePanel();
            } catch (e: any) { setError(e.message); }
          }}
          onCancel={closePanel}
        />
      ) : (
        <button onClick={openAdd}
          className="mt-2 btn-hacker w-full text-xs py-2 flex items-center justify-center gap-1.5">
          <HolafIcon name="plus" size={12} /> {t('modelLibrary.addProvider')}
        </button>
      )}
    </div>
  );
}

// ── Provider Edit/Add Panel ──────────────────────────────

function ProviderEditPanel({ provider, onSave, onCancel, onTest, testing, testBusy, testResult }: {
  provider: ProviderConfig | null;
  onSave: (config: any) => void;
  onCancel: () => void;
  onTest?: (override: { baseUrl?: string; apiKey?: string }) => void;
  testing?: boolean;
  testBusy?: boolean;
  testResult?: TestResult;
}) {
  const { t } = useTranslation();
  const isEdit = !!provider;
  const preset = provider ? PROVIDER_PRESETS[provider.type] : null;
  // La clé n'est JAMAIS renvoyée en clair par l'API (seulement `hasApiKey`) :
  // le champ démarre donc TOUJOURS vide et non pré-rempli.
  const hasStoredKey = !!provider?.hasApiKey;

  const [name, setName] = useState(provider?.name || "");
  const [type, setType] = useState<ProviderType>(provider?.type || "ollama");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl || PROVIDER_PRESETS.ollama.defaultBaseUrl);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  // Appels LLM simultanés vers ce provider : pré-rempli avec la valeur du
  // provider, sinon le défaut (3). Champ vide/invalide → message clair.
  const [maxCalls, setMaxCalls] = useState(String(effectiveProviderCalls(provider?.maxConcurrentCalls)));
  const [maxCallsError, setMaxCallsError] = useState(false);

  // Ceinture et bretelles (en plus de la `key` posée par le parent) : si la
  // prop `provider` change sans remontage, on resynchronise TOUS les champs
  // depuis la nouvelle source et on efface l'erreur de validation. Empêche
  // toute fuite des valeurs d'un autre provider dans le PUT.
  useEffect(() => {
    setName(provider?.name || "");
    setType(provider?.type || "ollama");
    setBaseUrl(provider?.baseUrl || PROVIDER_PRESETS.ollama.defaultBaseUrl);
    setApiKey(""); // la clé n'est jamais renvoyée par l'API
    setMaxCalls(String(effectiveProviderCalls(provider?.maxConcurrentCalls)));
    setMaxCallsError(false);
  }, [provider?.id]);

  const handleTypeChange = (newType: ProviderType) => {
    setType(newType);
    const p = PROVIDER_PRESETS[newType];
    if (!isEdit) setBaseUrl(p.defaultBaseUrl);
    if (!isEdit) setName(p.description.split(" ")[0]);
  };

  const handleSave = () => {
    const parsedCalls = normalizeProviderCallsInput(maxCalls);
    if (parsedCalls === null) {
      // Entier ≥ 1 requis : on n'enregistre pas silencieusement une valeur invalide.
      setMaxCallsError(true);
      return;
    }
    onSave({
      name: name || type,
      type,
      baseUrl,
      apiKey: apiKey || undefined,
      maxConcurrentCalls: parsedCalls,
    });
  };

  return (
    <div className="border border-hacker-accent/30 bg-hacker-surface/80 p-3 mt-2">
      <div className="text-hacker-accent text-[0.6875rem] tracking-widest mb-2">
        {isEdit ? t('modelLibrary.editProvider') : t('modelLibrary.addProvider')}
      </div>

      <div className="grid grid-cols-2 gap-2 mb-2">
        <div>
          <label className="text-hacker-accent text-[0.6875rem] block mb-1">{t('modelLibrary.type')}</label>
          <select value={type} onChange={e => handleTypeChange(e.target.value as ProviderType)}
            className="select-hacker w-full text-xs" disabled={isEdit}>
            {Object.entries(PROVIDER_PRESETS).map(([k, v]) => (
              <option key={k} value={k}>{v.description}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-hacker-accent text-[0.6875rem] block mb-1">{t('modelLibrary.name')}</label>
          <input value={name} onChange={e => setName(e.target.value)}
            className="input-hacker w-full text-xs" placeholder={t('modelLibrary.myProvider')} />
        </div>
      </div>

      <div className="mb-2">
        <label className="text-hacker-accent text-[0.6875rem] flex items-center gap-1 mb-1">
          <HolafIcon name="wifi" size={10} /> {t('modelLibrary.baseUrl')}
        </label>
        <input value={baseUrl} onChange={e => setBaseUrl(e.target.value)}
          className="input-hacker w-full text-xs" placeholder={PROVIDER_PRESETS[type].defaultBaseUrl} />
      </div>

      {PROVIDER_PRESETS[type].requiresApiKey && (
        <div className="mb-2">
          <label className="text-hacker-accent text-[0.6875rem] flex items-center gap-1 mb-1">
            <HolafIcon name="key" size={10} /> {t('modelLibrary.apiKey')}
          </label>
          <div className="flex gap-1">
            <input value={apiKey} onChange={e => setApiKey(e.target.value)}
              type={showKey ? "text" : "password"}
              placeholder={hasStoredKey ? t('modelLibrary.apiKeyStoredPlaceholder') : ""}
              className="input-hacker flex-1 text-xs" />
            <button onClick={() => setShowKey(!showKey)}
              className="btn-hacker text-xs px-2">
              {showKey ? <HolafIcon name="eye-off" size={12} /> : <HolafIcon name="eye" size={12} />}
            </button>
          </div>
          {hasStoredKey && (
            <div className="text-hacker-text-dim/70 text-[0.6875rem] mt-1">
              {t('modelLibrary.apiKeyKeepHint')}
            </div>
          )}
        </div>
      )}

      {/* Limite de concurrence : nombre d'appels LLM menés en parallèle vers ce provider. */}
      <div className="mb-2">
        <label className="text-hacker-accent text-[0.6875rem] flex items-center gap-1 mb-1">
          <HolafIcon name="gauge" size={10} /> {t('modelLibrary.maxConcurrentCalls')}
        </label>
        <input
          type="number"
          min={1}
          max={MAX_PROVIDER_LIMIT}
          value={maxCalls}
          onChange={e => { setMaxCalls(e.target.value); setMaxCallsError(false); }}
          className={`input-hacker w-full text-xs ${maxCallsError ? "border-hacker-error" : ""}`}
        />
        {maxCallsError ? (
          <div className="text-hacker-error text-[0.6875rem] mt-1">
            {t('modelLibrary.maxConcurrentCallsError', MAX_PROVIDER_LIMIT)}
          </div>
        ) : (
          <div className="text-hacker-text-dim/70 text-[0.6875rem] mt-1">
            {t('modelLibrary.maxConcurrentCallsHelp')}
          </div>
        )}
      </div>

      <div className="flex gap-2">
        <button onClick={handleSave} className="btn-hacker flex-1 text-xs flex items-center justify-center gap-1">
          <HolafIcon name="check" size={12} /> {isEdit ? t('modelLibrary.save') : t('modelLibrary.add')}
        </button>
        <button onClick={onCancel} className="btn-hacker text-xs px-4">{t('modelLibrary.cancel')}</button>
      </div>

      {/* Test de la configuration SAISIE (clé non encore enregistrée comprise) :
          le serveur n'écrit alors pas le statut du provider. */}
      {isEdit && onTest && (
        <div className="mt-2">
          <button onClick={() => onTest({ baseUrl, ...(apiKey ? { apiKey } : {}) })}
            disabled={testBusy || testing}
            aria-busy={!!testing}
            title={t('modelLibrary.testDraftConfig')}
            className="btn-hacker text-xs px-3 flex items-center gap-1 disabled:opacity-50">
            {testing
              ? <><HolafIcon name="refresh" size={12} className="animate-spin" /> {t('modelLibrary.testing')}</>
              : <><HolafIcon name="test-tube" size={12} /> {t('modelLibrary.test')}</>}
          </button>
          {testResult && (
            <div role="status" aria-live="polite"
              className={`mt-1 text-[0.6875rem] break-words ${testResult.ok ? "text-hacker-accent" : "text-hacker-error"}`}>
              {testResult.message}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Models Tab ───────────────────────────────────────────

// ── Models Tab (two-column selector) ───────────────────────

export function ModelsTab({ library, providers, onAdd, onUpdate, onRemove, onSetDefault, loading, setLoading, setError, setStatus, refreshLibrary, onOpenMarginSettings }: {
  library: ModelLibrary;
  providers: ProviderConfig[];
  onAdd: (models: Omit<RegisteredModel, "id">[]) => Promise<void>;
  onUpdate: (id: string, updates: Partial<RegisteredModel>) => Promise<void>;
  onRemove: (id: string) => void;
  onSetDefault: (id: string) => void;
  loading: boolean;
  setLoading: (b: boolean) => void;
  setError: (e: string) => void;
  setStatus: (s: string) => void;
  refreshLibrary: () => Promise<void>;
  /** Renvoi vers le réglage de la marge (bloc « ⤒ PLAFOND DE SORTIE » de Réglages → Général). Absent = simple mention. */
  onOpenMarginSettings?: () => void;
}) {
  const { t } = useTranslation();
  const [selectedAvailable, setSelectedAvailable] = useState<Set<string>>(new Set());
  const [selectedConfigured, setSelectedConfigured] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [modelFilter, setModelFilter] = useState("");
  // Ajout manuel par identifiant (provider cible + id saisi)
  const [manualProviderId, setManualProviderId] = useState("");
  const [manualModelId, setManualModelId] = useState("");
  // Inline edit state for model properties (contextWindow, maxTokens, capability overrides)
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [editCtx, setEditCtx] = useState("");
  const [editMaxTokens, setEditMaxTokens] = useState("");
  // Indication du plafond de sortie pour le BROUILLON en cours d'édition
  // (fenêtre + sortie max saisies). Calculée par le SERVEUR
  // (`GET /api/model-library/output-cap`) → une seule source de la formule.
  const [draftCap, setDraftCap] = useState<OutputCapIndication | null>(null);
  const [editVisionOverride, setEditVisionOverride] = useState<"auto" | "yes" | "no">("auto");
  const [editAudioOverride, setEditAudioOverride] = useState<"auto" | "yes" | "no">("auto");
  const [editReasoningOverride, setEditReasoningOverride] = useState<"auto" | "yes" | "no">("auto");
  // Provider filters: separate for Available and Selected columns
  const [providerFilterAvailable, setProviderFilterAvailable] = useState<Set<string>>(() => new Set(providers.map(p => p.id)));
  const [providerFilterSelected, setProviderFilterSelected] = useState<Set<string>>(() => new Set(providers.map(p => p.id)));

  // Composite key helper: `${providerId}::${modelId}`
  const compKey = (provId: string, modelId: string) => `${provId}::${modelId}`;

  // Indication du plafond du modèle EN COURS D'ÉDITION : relue côté serveur à
  // chaque changement de brouillon (anti-rebond 200 ms). Le calcul n'est jamais
  // refait ici — le serveur applique la formule du clamp (`output-cap.ts`).
  useEffect(() => {
    if (!editingModelId) { setDraftCap(null); return; }
    const ctx = parseInt(editCtx, 10);
    const max = parseInt(editMaxTokens, 10);
    const params = new URLSearchParams();
    if (Number.isFinite(ctx) && ctx > 0) params.set("contextWindow", String(ctx));
    if (Number.isFinite(max) && max > 0) params.set("maxTokens", String(max));
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/model-library/output-cap?${params.toString()}`);
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        setDraftCap(asOutputCapIndication(data));
      } catch {
        // Indication FACULTATIVE : une lecture en échec n'empêche pas d'éditer.
        if (!cancelled) setDraftCap(null);
      }
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [editingModelId, editCtx, editMaxTokens]);

  // Sync filters when providers change (add new, remove gone)
  useEffect(() => {
    setProviderFilterAvailable(prev => {
      const next = new Set(prev);
      for (const p of providers) { if (!next.has(p.id)) next.add(p.id); }
      for (const id of next) { if (!providers.find(p => p.id === id)) next.delete(id); }
      return next;
    });
    setProviderFilterSelected(prev => {
      const next = new Set(prev);
      for (const p of providers) { if (!next.has(p.id)) next.add(p.id); }
      for (const id of next) { if (!providers.find(p => p.id === id)) next.delete(id); }
      return next;
    });
  }, [providers]);

  // All discovered models across all providers (cached) — deduplicated by composite key
  const [allDiscovered, setAllDiscovered] = useState<DiscoveredModel[]>(() => {
    const seen = new Set<string>();
    const cache: DiscoveredModel[] = [];
    for (const p of providers) {
      if (p.discoveredModels) {
        for (const dm of p.discoveredModels) {
          const key = `${p.id}::${dm.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            cache.push({ ...dm, _providerId: p.id } as any);
          }
        }
      }
    }
    return cache;
  });

  // Keep allDiscovered in sync when providers change
  useEffect(() => {
    setAllDiscovered(prev => {
      const existingKeys = new Set(prev.map(dm => `${(dm as any)._providerId}::${dm.id}`));
      const updated = prev.filter(dm => providers.some(p => p.id === (dm as any)._providerId));
      for (const p of providers) {
        if (p.discoveredModels) {
          for (const dm of p.discoveredModels) {
            const key = `${p.id}::${dm.id}`;
            if (!existingKeys.has(key)) {
              updated.push({ ...dm, _providerId: p.id } as any);
              existingKeys.add(key);
            }
          }
        }
      }
      return updated.length !== prev.length ? updated : prev;
    });
  }, [providers]);

  // Composite keys for deduplication
  const configuredCompositeIds = new Set(library.models.map(m => compKey(m.providerId, m.modelId)));

  const filteredAvailable = allDiscovered
    .filter(dm => {
      const provId = (dm as any)._providerId as string | undefined;
      return !configuredCompositeIds.has(compKey(provId || "", dm.id));
    })
    .filter(dm => {
      const provId = (dm as any)._providerId as string | undefined;
      if (!provId) return true;
      return providerFilterAvailable.has(provId);
    })
    .filter(dm => !modelFilter || (dm.name || dm.id).toLowerCase().includes(modelFilter.toLowerCase()))
    .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));

  const filteredConfigured = library.models
    .filter(m => providerFilterSelected.has(m.providerId))
    .filter(m => !modelFilter || (m.name || m.modelId).toLowerCase().includes(modelFilter.toLowerCase()))
    .sort((a, b) => (a.name || a.modelId).localeCompare(b.name || b.modelId));

  const getProviderName = (providerId: string) => {
    const p = providers.find(p => p.id === providerId);
    return p?.name || p?.type || providerId;
  };

  const getProviderNameForDiscovered = (dm: DiscoveredModel) => {
    const provId = (dm as any)._providerId;
    return provId ? getProviderName(provId) : "";
  };

  // Scan all providers
  const handleScanAll = async () => {
    setScanning(true);
    setError("");
    const failures: string[] = [];
    try {
      const seen = new Set<string>();
      const newDiscovered: DiscoveredModel[] = [];
      for (const p of providers) {
        const label = p.name || p.type;
        try {
          const res = await fetch(`/api/providers/${p.id}/test`, { method: "POST" });
          const data: any = await res.json().catch(() => null);
          // Un échec de scan ne doit pas être silencieux (statut HTTP ou ok:false).
          if (!res.ok || !data?.ok) {
            failures.push(`${label} : ${(data && typeof data.error === "string" && data.error) || `HTTP ${res.status}`}`);
            continue;
          }
          if (data.models) {
            for (const m of data.models) {
              const key = `${p.id}::${m.id}`;
              if (!seen.has(key)) {
                seen.add(key);
                newDiscovered.push({ ...m, _providerId: p.id } as any);
              }
            }
          }
        } catch (e: any) {
          failures.push(`${label} : ${e.message}`);
        }
      }
      setAllDiscovered(newDiscovered);
      // Refresh providers (to cache discovered models)
      await fetch("/api/providers").catch(() => {});

      // Update capabilities of existing configured models with fresh detected values
      let updatedExisting = 0;
      for (const model of library.models) {
        const dm = newDiscovered.find(
          m => (m as any)._providerId === model.providerId && m.id === model.modelId
        ) as any;
        if (dm) {
          const updates: Partial<RegisteredModel> = {};
          if (dm.contextWindow && dm.contextWindow !== model.contextWindow) updates.contextWindow = dm.contextWindow;
          if (dm.maxTokens && dm.maxTokens !== model.maxTokens) updates.maxTokens = dm.maxTokens;
          if (dm.vision !== undefined && dm.vision !== model.vision) updates.vision = dm.vision;
          if (dm.reasoning !== undefined && dm.reasoning !== model.reasoning) updates.reasoning = dm.reasoning;
          // Niveaux de réflexion supportés (Ollama /api/show → objet `thinking`) :
          // rétro-renseigne les modèles existants pour que le sélecteur n'expose
          // QUE les niveaux réellement déclarés. Comme le backfill backend, on ne
          // remplit QUE si l'information manque (jamais d'écrasement).
          if (
            !(Array.isArray(model.reasoningLevels) && model.reasoningLevels.length > 0) &&
            Array.isArray(dm.reasoningLevels) &&
            dm.reasoningLevels.length > 0
          ) {
            updates.reasoningLevels = dm.reasoningLevels as string[];
            if (typeof dm.reasoningDefault === "string") updates.reasoningDefault = dm.reasoningDefault;
          }
          if (Object.keys(updates).length > 0) {
            updatedExisting++;
            try {
              await fetch(`/api/model-library/models/${encodeURIComponent(model.id)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(updates),
              });
            } catch { /* ignore individual update errors during batch scan */ }
          }
        }
      }
      // Refresh the library state so the configured panel shows updated values
      if (updatedExisting > 0) await refreshLibrary();

      setStatus(t('modelLibrary.scanned', providers.length, newDiscovered.length, updatedExisting));
      if (failures.length > 0) setError(failures.join(" · "));
    } catch (e: any) { setError(e.message); }
    finally { setScanning(false); }
  };

  // Move selected available → configured
  const handleAddSelected = async () => {
    if (selectedAvailable.size === 0) return;
    const models: Omit<RegisteredModel, "id">[] = [];
    for (const compKeyVal of selectedAvailable) {
      // Parse composite key: "providerId::modelId"
      const sepIdx = compKeyVal.indexOf("::");
      if (sepIdx < 0) continue;
      const provId = compKeyVal.slice(0, sepIdx);
      const modelId = compKeyVal.slice(sepIdx + 2);
      const dm = allDiscovered.find(m => (m as any)._providerId === provId && m.id === modelId);
      models.push({
        providerId: provId,
        modelId,
        name: dm?.name || modelId,
        isDefault: false,
        // Use detected capabilities from the provider when available; fall back to heuristics
        reasoning: dm?.reasoning ?? inferReasoning(modelId),
        vision: dm?.vision ?? inferVision(modelId),
        audio: (dm as any)?.audio ?? false,
        contextWindow: dm?.contextWindow || inferContextWindow(modelId),
        // Plafond de sortie déclaré par le provider, sinon défaut historique.
        maxTokens: dm?.maxTokens || 16384,
        // Pas de thinkingLevel par défaut : « défaut » = niveau de réflexion du
        // mode. Évite de figer un niveau (ex. "medium") que le provider ne déclare
        // pas forcément (voir thinkingLevelsForModel).
        // Overrides manuels : "auto" (détection) à l'ajout — modifiable dans l'édition inline
        visionOverride: "auto",
        audioOverride: "auto",
        reasoningOverride: "auto",
        // Niveaux de réflexion découverts via l'API du provider (Ollama /api/show)
        reasoningLevels: dm?.reasoningLevels,
        reasoningDefault: dm?.reasoningDefault,
      });
    }
    await onAdd(models);
    setSelectedAvailable(new Set());
  };

  // Ajout manuel d'un modèle par identifiant (non listé par GET /models du provider)
  // Provider cible effectif : repli sur le premier si la sélection a disparu.
  const manualTargetId = providers.some(p => p.id === manualProviderId) ? manualProviderId : (providers[0]?.id || "");
  const handleManualAdd = async () => {
    const modelId = manualModelId.trim();
    const provId = manualTargetId;
    if (!modelId || !provId) return;
    if (configuredCompositeIds.has(compKey(provId, modelId))) {
      setError(t('modelLibrary.manualAddDuplicate', modelId));
      return;
    }
    setError("");
    await onAdd([{
      providerId: provId,
      modelId,
      name: modelId,
      isDefault: false,
      reasoning: inferReasoning(modelId),
      vision: inferVision(modelId),
      audio: false,
      contextWindow: inferContextWindow(modelId),
      maxTokens: 16384,
      visionOverride: "auto",
      audioOverride: "auto",
      reasoningOverride: "auto",
    }]);
    setManualModelId("");
  };

  // Move selected configured → remove
  const handleRemoveSelected = async () => {
    if (selectedConfigured.size === 0) return;
    for (const id of selectedConfigured) {
      await onRemove(id);
    }
    setSelectedConfigured(new Set());
  };

  const toggleAvailable = (compKeyVal: string) => {
    const next = new Set(selectedAvailable);
    if (next.has(compKeyVal)) next.delete(compKeyVal); else next.add(compKeyVal);
    setSelectedAvailable(next);
  };

  const toggleConfigured = (id: string) => {
    const next = new Set(selectedConfigured);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelectedConfigured(next);
  };

  const isOllamaProvider = (provId: string) => {
    return providers.find(p => p.id === provId)?.type === "ollama";
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Model filter */}
      <div className="flex items-center gap-2 mb-1">
        <input
          type="text"
          value={modelFilter}
          onChange={e => setModelFilter(e.target.value)}
          placeholder={t('modelLibrary.filterModels')}
          className="flex-1 bg-hacker-bg border border-hacker-border px-2 py-1 text-[0.6875rem] text-hacker-text-bright focus:outline-none focus:border-hacker-accent"
        />
        {modelFilter && (
          <button onClick={() => setModelFilter("")} className="text-hacker-text-dim hover:text-hacker-accent">
            <HolafIcon name="x" size={12} />
          </button>
        )}
      </div>

      {/* Three-column layout: available | actions | selected */}
      <div className="flex gap-1 min-h-[300px]">
        {/* Left column: Available models */}
        <div className="flex-1 border border-hacker-border bg-hacker-surface/50 flex flex-col min-w-0">
          <div className="flex items-center gap-2 px-3 py-1.5 border-b border-hacker-border bg-hacker-bg/50">
            <span className="text-hacker-accent text-[0.6875rem] font-bold tracking-wider flex-1">{t('modelLibrary.available')}</span>
            <span className="text-hacker-text-dim text-[0.6875rem]">{filteredAvailable.length}</span>
            <button onClick={handleScanAll} disabled={scanning} aria-busy={scanning}
              className="btn-hacker text-[0.6875rem] px-1.5 py-0.5 flex items-center gap-0.5 disabled:opacity-50" title={t('modelLibrary.rescan')}>
              <HolafIcon name="refresh" size={9} className={scanning ? "animate-spin" : ""} /> {scanning ? t('modelLibrary.testing') : t('modelLibrary.update')}
            </button>
          </div>
          {/* Available provider filter (above list) */}
          {providers.length > 1 && (
            <div className="flex flex-wrap gap-x-2 gap-y-0.5 px-2 py-1 border-b border-hacker-border/30 bg-hacker-bg/30">
              <span className="text-[0.6875rem] text-hacker-text-dim mr-1">{t('modelLibrary.filter')}:</span>
              {providers.map(p => {
                const checked = providerFilterAvailable.has(p.id);
                const count = allDiscovered.filter(dm => (dm as any)._providerId === p.id && !configuredCompositeIds.has(compKey(p.id, dm.id))).length;
                return (
                  <label key={`avail-${p.id}`} className="flex items-center gap-1 cursor-pointer group">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        setProviderFilterAvailable(prev => {
                          const next = new Set(prev);
                          if (next.has(p.id)) next.delete(p.id); else next.add(p.id);
                          return next;
                        });
                      }}
                      className="accent-[var(--accent)] w-3 h-3"
                    />
                    <span className={`text-[0.6875rem] ${checked ? "text-hacker-text-bright" : "text-hacker-text-dim"} group-hover:text-hacker-accent`}>
                      {p.name || p.type}
                    </span>
                    {count > 0 && <span className="text-[0.75rem] text-hacker-text-dim">({count})</span>}
                  </label>
                );
              })}
            </div>
          )}
          <div className="flex-1 overflow-y-auto max-h-[400px]">
            {filteredAvailable.length === 0 ? (
              <div className="text-hacker-text-dim text-[0.6875rem] italic p-3 text-center">
                {allDiscovered.length === 0 ? t('modelLibrary.clickUpdate') : modelFilter ? t('modelLibrary.noMatches') : t('modelLibrary.allAdded')}
              </div>
            ) : (
              filteredAvailable.map(dm => {
                const provId = (dm as any)._providerId as string || "";
                const ck = compKey(provId, dm.id);
                const isSelected = selectedAvailable.has(ck);
                const provName = getProviderNameForDiscovered(dm);
                return (
                  <button key={ck} onClick={() => toggleAvailable(ck)}
                    className={`w-full text-left px-3 py-1 text-[0.6875rem] flex items-center gap-1.5 border-b border-hacker-border/50 last:border-0 ${
                      isSelected ? "bg-hacker-accent/10 text-hacker-accent" : "text-hacker-text-dim hover:bg-hacker-border/30"
                    }`}>
                    <span className="text-[0.6875rem]">{isSelected ? "☑" : "☐"}</span>
                    <span className="truncate flex-1">{dm.name || dm.id}</span>
                    {provName && <span className="text-[0.6875rem] text-hacker-text-dim">({provName})</span>}
                    {dm.size ? <span className="text-[0.6875rem] text-hacker-text-dim shrink-0">{formatSize(dm.size)}</span> : null}
                    {/* Capability badges */}
                    <span className="flex items-center gap-1 shrink-0">
                      {((dm as any).vision ?? inferVision(dm.id)) && <span className="text-[0.6875rem]" title={t('modelLibrary.vision')}>👁️</span>}
                      {((dm as any).reasoning ?? inferReasoning(dm.id)) && <span className="text-[0.6875rem]" title={t('modelLibrary.reasoning')}>🧠</span>}
                      <span className="text-[0.6875rem] text-hacker-text-dim/70" title={t('modelLibrary.contextWindow')}>{fmtCtx((dm as any).contextWindow || inferContextWindow(dm.id))}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Middle: Action buttons */}
        <div className="flex flex-col justify-center gap-1 px-0.5">
          <button onClick={handleAddSelected} disabled={selectedAvailable.size === 0}
            className="btn-hacker text-[0.6875rem] px-1.5 py-1.5 flex items-center justify-center gap-0.5 disabled:opacity-30"
            title={t('modelLibrary.addSelected')}>
            ▶
          </button>
          <button onClick={handleRemoveSelected} disabled={selectedConfigured.size === 0}
            className="btn-hacker text-[0.6875rem] px-1.5 py-1.5 flex items-center justify-center gap-0.5 disabled:opacity-30"
            title={t('modelLibrary.removeSelected')}>
            ◀
          </button>
        </div>

        {/* Right column: Configured models */}
        <div className="flex-1 border border-hacker-border bg-hacker-surface/50 flex flex-col min-w-0">
          <div className="flex items-center gap-2 px-3 py-1.5 border-b border-hacker-border bg-hacker-bg/50">
            <span className="text-hacker-accent text-[0.6875rem] font-bold tracking-wider flex-1">{t('modelLibrary.selected')}</span>
            <span className="text-hacker-text-dim text-[0.6875rem]">{filteredConfigured.length}</span>
          </div>
          {/* Selected provider filter (above list) */}
          {providers.length > 1 && (
            <div className="flex flex-wrap gap-x-2 gap-y-0.5 px-2 py-1 border-b border-hacker-border/30 bg-hacker-bg/30">
              <span className="text-[0.6875rem] text-hacker-text-dim mr-1">{t('modelLibrary.filter')}:</span>
              {providers.map(p => {
                const checked = providerFilterSelected.has(p.id);
                const count = library.models.filter(m => m.providerId === p.id).length;
                return (
                  <label key={`sel-${p.id}`} className="flex items-center gap-1 cursor-pointer group">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        setProviderFilterSelected(prev => {
                          const next = new Set(prev);
                          if (next.has(p.id)) next.delete(p.id); else next.add(p.id);
                          return next;
                        });
                      }}
                      className="accent-[var(--accent)] w-3 h-3"
                    />
                    <span className={`text-[0.6875rem] ${checked ? "text-hacker-text-bright" : "text-hacker-text-dim"} group-hover:text-hacker-accent`}>
                      {p.name || p.type}
                    </span>
                    {count > 0 && <span className="text-[0.75rem] text-hacker-text-dim">({count})</span>}
                  </label>
                );
              })}
            </div>
          )}
          <div className="flex-1 overflow-y-auto max-h-[400px]">
            {filteredConfigured.length === 0 ? (
              <div className="text-hacker-text-dim text-[0.6875rem] italic p-3 text-center">
                {library.models.length === 0 ? t('modelLibrary.noSelected') : t('modelLibrary.noMatches')}
              </div>
            ) : (
              filteredConfigured.map(m => {
                const isSelected = selectedConfigured.has(m.id);
                const isDef = m.id === library.defaultModelId;
                // Capacités résolues : override manuel d'abord, inférence sinon
                const resolvedVision = m.visionOverride === "yes" ? true : m.visionOverride === "no" ? false : m.vision === true;
                const resolvedAudio = m.audioOverride === "yes" ? true : m.audioOverride === "no" ? false : m.audio === true;
                const resolvedReasoning = resolveModelCapability(m, "reasoning");
                return (
                  <div key={m.id}>
                    <button onClick={() => toggleConfigured(m.id)}
                      className={`w-full text-left px-3 py-1 text-[0.6875rem] flex items-center gap-1.5 border-b border-hacker-border/50 last:border-0 ${
                        isSelected ? "bg-hacker-error/10 text-hacker-error" : isDef ? "bg-hacker-accent/5" : "hover:bg-hacker-border/30"
                      }`}>
                      <span className="text-[0.6875rem]">{isSelected ? "☑" : "☐"}</span>
                      <HolafIcon name="star" size={10} className={isDef ? "text-hacker-accent fill-hacker-accent shrink-0" : "text-hacker-text-dim/30 shrink-0"}
                        onClick={(e) => { e.stopPropagation(); onSetDefault(m.id); }} />
                      <span className={`truncate flex-1 ${isDef ? "text-hacker-accent font-bold" : ""}`}>{m.name}</span>
                      <span className="text-[0.6875rem] text-hacker-text-dim">({getProviderName(m.providerId)})</span>
                      {/* Capability badges (capacité résolue : override puis inférence) */}
                      <span className="flex items-center gap-1 shrink-0">
                        {resolvedVision && <span className="text-[0.6875rem]" title={t('modelLibrary.vision')}>👁️</span>}
                        {resolvedAudio && <span className="text-[0.6875rem]" title={t('modelLibrary.audio')}>🔊</span>}
                        {resolvedReasoning && <span className="text-[0.6875rem]" title={t('modelLibrary.reasoning')}>🧠</span>}
                        <span className="text-[0.6875rem] text-hacker-text-dim/70" title={t('modelLibrary.contextWindow')}>{fmtCtx(m.contextWindow)}</span>
                        <HolafIcon name="edit" size={10} className="text-hacker-text-dim/50 hover:text-hacker-accent shrink-0"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (editingModelId === m.id) {
                              setEditingModelId(null);
                            } else {
                              setEditingModelId(m.id);
                              setEditCtx(String(m.contextWindow || ""));
                              setEditMaxTokens(String(m.maxTokens || ""));
                              setEditVisionOverride(m.visionOverride || "auto");
                              setEditAudioOverride(m.audioOverride || "auto");
                              setEditReasoningOverride(m.reasoningOverride || "auto");
                            }
                          }}
                        />
                      </span>
                    </button>
                    {editingModelId === m.id && (
                      <div className="px-3 py-1.5 bg-hacker-surface border-b border-hacker-border/50 text-[0.6875rem] space-y-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <label className="text-hacker-text-dim whitespace-nowrap">{t('modelLibrary.ctx')}</label>
                        <input
                          type="number"
                          value={editCtx}
                          onChange={(e) => setEditCtx(e.target.value)}
                          placeholder={String(m.contextWindow || 0)}
                          className="w-24 bg-hacker-bg border border-hacker-border rounded px-1.5 py-0.5 text-hacker-text-bright focus:border-hacker-accent focus:outline-none"
                        />
                        <label className="text-hacker-text-dim whitespace-nowrap">{t('modelLibrary.maxOut')}</label>
                        <input
                          type="number"
                          value={editMaxTokens}
                          onChange={(e) => setEditMaxTokens(e.target.value)}
                          placeholder={String(m.maxTokens || 0)}
                          className="w-24 bg-hacker-bg border border-hacker-border rounded px-1.5 py-0.5 text-hacker-text-bright focus:border-hacker-accent focus:outline-none"
                        />
                        {/* Overrides de capacités : utile quand l'inférence par nom échoue (ex. GLM5.3 flash a la vision) */}
                        <label className="text-hacker-text-dim whitespace-nowrap" title={t('modelLibrary.capabilitiesHelp')}>{t('modelLibrary.vision')}</label>
                        <select
                          value={editVisionOverride}
                          onChange={(e) => setEditVisionOverride(e.target.value as "auto" | "yes" | "no")}
                          className="bg-hacker-bg border border-hacker-border rounded px-1.5 py-0.5 text-hacker-text-bright focus:border-hacker-accent focus:outline-none"
                        >
                          <option value="auto">{t('modelLibrary.overrideAuto')}</option>
                          <option value="yes">{t('modelLibrary.overrideYes')}</option>
                          <option value="no">{t('modelLibrary.overrideNo')}</option>
                        </select>
                        <label className="text-hacker-text-dim whitespace-nowrap" title={t('modelLibrary.capabilitiesHelp')}>{t('modelLibrary.audio')}</label>
                        <select
                          value={editAudioOverride}
                          onChange={(e) => setEditAudioOverride(e.target.value as "auto" | "yes" | "no")}
                          className="bg-hacker-bg border border-hacker-border rounded px-1.5 py-0.5 text-hacker-text-bright focus:border-hacker-accent focus:outline-none"
                        >
                          <option value="auto">{t('modelLibrary.overrideAuto')}</option>
                          <option value="yes">{t('modelLibrary.overrideYes')}</option>
                          <option value="no">{t('modelLibrary.overrideNo')}</option>
                        </select>
                        {/* Raisonnement : détection par nom fragile (ex. deepseek-v4.1-flash) — l'override prime */}
                        <label className="text-hacker-text-dim whitespace-nowrap" title={t('modelLibrary.capabilitiesHelp')}>{t('modelLibrary.reasoning')}</label>
                        <select
                          value={editReasoningOverride}
                          onChange={(e) => setEditReasoningOverride(e.target.value as "auto" | "yes" | "no")}
                          className="bg-hacker-bg border border-hacker-border rounded px-1.5 py-0.5 text-hacker-text-bright focus:border-hacker-accent focus:outline-none"
                        >
                          <option value="auto">{t('modelLibrary.overrideAuto')}</option>
                          <option value="yes">{t('modelLibrary.overrideYes')}</option>
                          <option value="no">{t('modelLibrary.overrideNo')}</option>
                        </select>
                        <button
                          onClick={async () => {
                            const updates: Partial<RegisteredModel> = {};
                            const ctx = parseInt(editCtx, 10);
                            const max = parseInt(editMaxTokens, 10);
                            if (ctx && ctx > 0 && ctx !== m.contextWindow) updates.contextWindow = ctx;
                            if (max && max > 0 && max !== m.maxTokens) updates.maxTokens = max;
                            if (editVisionOverride !== (m.visionOverride || "auto")) updates.visionOverride = editVisionOverride;
                            if (editAudioOverride !== (m.audioOverride || "auto")) updates.audioOverride = editAudioOverride;
                            if (editReasoningOverride !== (m.reasoningOverride || "auto")) updates.reasoningOverride = editReasoningOverride;
                            if (Object.keys(updates).length > 0) {
                              await onUpdate(m.id, updates);
                            }
                            setEditingModelId(null);
                          }}
                          className="px-2 py-0.5 bg-hacker-accent/20 border border-hacker-accent/50 text-hacker-accent rounded hover:bg-hacker-accent/30"
                        >{t('modelLibrary.saveInline')}</button>
                        <button
                          onClick={() => setEditingModelId(null)}
                          className="px-2 py-0.5 text-hacker-text-dim hover:text-hacker-text"
                        >{t('modelLibrary.cancelInline')}</button>
                      </div>
                      {/* Indication du PLAFOND DE SORTIE, pleine largeur, sous la case « sortie max » :
                          ce que la valeur saisie donnera réellement à l'envoi. */}
                      <OutputCapHint indication={draftCap} onOpenMarginSettings={onOpenMarginSettings} />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Ajout manuel par identifiant : pour les modèles servis par le provider
          mais absents de son GET /models (ex. Claude derrière un gateway
          d'entreprise). Capacités par heuristique de nom, modifiables ensuite. */}
      {providers.length > 0 && (
        <div className="flex items-center gap-1.5">
          <span className="text-[0.6875rem] text-hacker-text-dim shrink-0">{t('modelLibrary.manualAdd')}:</span>
          <select
            value={manualTargetId}
            onChange={e => setManualProviderId(e.target.value)}
            className="bg-hacker-bg border border-hacker-border px-1.5 py-1 text-[0.6875rem] text-hacker-text-bright focus:outline-none focus:border-hacker-accent"
          >
            {providers.map(p => <option key={p.id} value={p.id}>{p.name || p.type}</option>)}
          </select>
          <input
            type="text"
            value={manualModelId}
            onChange={e => setManualModelId(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") handleManualAdd(); }}
            placeholder={t('modelLibrary.manualAddPlaceholder')}
            className="flex-1 min-w-0 bg-hacker-bg border border-hacker-border px-2 py-1 text-[0.6875rem] text-hacker-text-bright focus:outline-none focus:border-hacker-accent"
          />
          <button onClick={handleManualAdd} disabled={!manualModelId.trim()}
            className="btn-hacker text-[0.6875rem] px-2 py-1 disabled:opacity-30">
            {t('modelLibrary.manualAddButton')}
          </button>
        </div>
      )}

      {/* Set default hint */}
      {library.models.length > 0 && (
        <div className="text-hacker-text-dim text-[0.6875rem] text-center">
          {t('modelLibrary.hint')}
        </div>
      )}
    </div>
  );
}
// ── Plafond de sortie : indication sous la case « sortie max » ─────────────

/**
 * Normalise la réponse de `GET /api/model-library/output-cap` (contrat tolérant :
 * toute réponse inattendue → `null`, jamais un chiffre fabriqué).
 */
export function asOutputCapIndication(data: any): OutputCapIndication | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (!("plafond" in data) || !("sortieEffective" in data)) return null;
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  return {
    fenetre: numOrNull(data.fenetre),
    marge: numOrNull(data.marge),
    margeSource: data.margeSource === "reglee" ? "reglee" : data.margeSource === "auto" ? "auto" : null,
    plafond: numOrNull(data.plafond),
    sortieEffective: numOrNull(data.sortieEffective),
    plafonne: data.plafonne === true,
  };
}

/**
 * Bloc « ⤒ PLAFOND DE SORTIE » affiché pleine largeur sous la case « sortie max »
 * du modèle en cours d'édition : fenêtre, marge, plafond, maximum effectif, et
 * l'alerte « plafonné à X » quand la valeur saisie dépasse le plafond.
 *
 * Fenêtre inconnue ⇒ mention explicite et AUCUN chiffre de plafond (on n'invente
 * jamais une capacité). Les valeurs viennent du serveur : aucune formule ici.
 */
export function OutputCapHint({ indication, onOpenMarginSettings }: {
  indication: OutputCapIndication | null;
  onOpenMarginSettings?: () => void;
}) {
  const { t } = useTranslation();
  // Indication pas encore reçue du serveur : rien plutôt qu'un chiffre faux.
  if (!indication) return null;
  const fenetre = indication.fenetre;
  const plafond = indication.plafond;
  const connue = fenetre !== null && plafond !== null;

  return (
    <div className="w-full border border-hacker-border/60 bg-hacker-bg/40 px-2 py-1.5 space-y-1" data-testid="output-cap-hint">
      <div className="text-hacker-accent/80 tracking-widest text-[0.625rem]">
        ⤒ {t('modelLibrary.outputCap.title')}
      </div>
      {connue ? (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-hacker-text-dim">
          <span>{t('modelLibrary.outputCap.window', fmtTokens(fenetre))}</span>
          <span>
            {indication.margeSource === "reglee"
              ? t('modelLibrary.outputCap.marginSet', fmtTokens(indication.marge ?? 0))
              : t('modelLibrary.outputCap.marginAuto', fmtTokens(indication.marge ?? 0))}
          </span>
          <span>{t('modelLibrary.outputCap.cap', fmtTokens(plafond))}</span>
          {indication.sortieEffective !== null ? (
            <span className="text-hacker-text-bright">
              {t('modelLibrary.outputCap.effective', fmtTokens(indication.sortieEffective))}
              {indication.plafonne && (
                <span className="text-hacker-error ml-1">
                  ⚠ {t('modelLibrary.outputCap.clamped', fmtTokens(plafond))}
                </span>
              )}
            </span>
          ) : (
            <span className="italic">{t('modelLibrary.outputCap.noMax')}</span>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-hacker-text-dim">
          {/* Fenêtre inconnue : mention seule, AUCUN plafond chiffré. */}
          <span className="text-hacker-error">⚠ {t('modelLibrary.outputCap.windowUnknown')}</span>
          {indication.sortieEffective !== null && (
            <span className="text-hacker-text-bright">
              {t('modelLibrary.outputCap.effective', fmtTokens(indication.sortieEffective))}
            </span>
          )}
        </div>
      )}
      {connue && (
        <div className="text-hacker-text-dim/70">{t('modelLibrary.outputCap.perRequest')}</div>
      )}
      {onOpenMarginSettings ? (
        <button onClick={onOpenMarginSettings} className="text-hacker-accent hover:underline">
          {t('modelLibrary.outputCap.marginLinkButton')}
        </button>
      ) : (
        <div className="text-hacker-text-dim/70">{t('modelLibrary.outputCap.marginLink')}</div>
      )}
    </div>
  );
}

// ── Helpers ────────────────────────────────────────────────

/**
 * Nombre de tokens lisible, séparateur de milliers stable (indépendant de la
 * locale et du système d'ICU) : `126720` → `126 720`.
 */
function fmtTokens(tokens: number): string {
  return String(Math.round(tokens)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

function fmtCtx(tokens: number): string {
  if (tokens >= 1024 * 1024) return `${(tokens / (1024 * 1024)).toFixed(1)}M`;
  if (tokens >= 1024) return `${Math.round(tokens / 1024)}K`;
  return `${tokens}`;
}

function formatSize(bytes: number): string {
  if (bytes > 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes > 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
  if (!bytes) return "";
  return `${(bytes / 1e3).toFixed(0)} KB`;
}

function inferReasoning(modelId: string): boolean {
  const name = modelId.toLowerCase();
  // ⚠️ HEURISTIQUE DE NOM (miroir de backend/src/pi/providers.ts#inferReasoning) :
  // simple DÉFAUT, à mettre à jour au fil des sorties. L'override manuel
  // (`reasoningOverride`) et la détection autoritaire du provider (Ollama /api/show)
  // PRIMENT. Ajouts récents : DeepSeek v3/v3.1/v4 (pas `deepseek-chat`), Qwen 3, GPT-OSS, GLM 4/5.
  return /deepseek.*(?:r1|v[34])|qwq|qwen.*think|qwen-?3|openthinker|deepscaler|marco-o1|glm[-_]?[45]|glm.*think|gpt[-_]?oss|o1(?=[-_]|$)|o3(?=[-_]|$)|o4(?=[-_]|mini|$)|claude.*3[._-]?5.*sonnet|claude.*4|gemini.*2[._-]?5|gemini.*think|kimi|reason|llama-?4.*maverick|phi-?4.*reason/i.test(name);
}

function inferVision(modelId: string): boolean {
  const name = modelId.toLowerCase();
  const visionFamilies = /^(gemma3|gemma4|llama4|pixtral|llava|minicpm|moondream|phi-4|phi4)/i;
  if (visionFamilies.test(name)) return true;
  return /llava|llama.*vision|llama3[._-]?2[._-]?9|qwen.*vl|qwen.*vision|pixtral|phi[-_.]?3[._-]?5|phi[-_.]?4.*vision|internvl|idefics|cogvlm|molmo|glm.*4v|gpt[-_.]?4[-_.]?o|gpt[-_.]?4[-_.]?vision|vision|kimi|multimodal|claude.*sonnet|claude.*opus|claude.*haiku|command-r.*plus|gemini.*2[._-]?5.*(pro|flash)|gemini.*1[._-]?5.*(pro|flash)|minicpm|gemma[-_.]?3|gemma[-_.]?4|llama[-_.]?4/i.test(name);
}

function inferContextWindow(modelId: string): number {
  const key = modelId.toLowerCase().replace(/[:_]/g, "-");
  const overrides: Record<string, number> = {
    "gemma4": 262144, "gemma-4": 262144,
    "gemma3": 128000, "gemma2": 128000,
    "llama4": 1048576, "llama-4": 1048576,
    "llama4-scout": 10485760, "llama-4-scout": 10485760,
    "llama3.3": 128000, "llama3.2": 128000, "llama3.1": 128000, "llama3": 128000,
    "claude-sonnet-4": 200000, "claude-opus-4": 200000,
    "gpt-4o": 128000, "gpt-4o-mini": 128000, "gpt-4-turbo": 128000, "gpt-4": 8192,
    "o1": 200000, "o1-mini": 128000, "o3": 200000, "o3-mini": 200000, "o4-mini": 200000,
    "deepseek-r1": 128000, "deepseek-v3": 128000,
    "qwq": 128000, "qwq-32b": 128000,
    "qwen3.5": 128000, "qwen3": 128000, "qwen2.5": 128000, "qwen2": 128000,
    "mistral": 128000, "mixtral": 64000, "pixtral": 128000, "codestral": 32000,
    "command-r": 128000, "aya": 256000,
    "phi3": 128000, "phi4": 128000, "granite3": 128000, "nemotron": 128000,
    "llava": 4096, "bakllava": 4096, "moondream": 8192,
    "kimi-k2.6": 256000, "kimi-k2.5": 256000, "kimi-k2.0": 200000, "kimi-k1.5": 256000,
  };
  if (overrides[key] !== undefined) return overrides[key];
  for (const [prefix, ctx] of Object.entries(overrides)) {
    if (key.startsWith(prefix + "-")) return ctx;
  }
  if (key.includes("kimi")) return 256000;
  if (key.includes("deepseek-r1")) return 128000;
  if (key.includes("deepseek-v3")) return 128000;
  if (key.includes("qwq")) return 128000;
  if (key.includes("qwen3")) return 128000;
  if (key.includes("qwen2.5")) return 128000;
  if (key.includes("qwen2")) return 128000;
  if (key.includes("gemma4") || key.includes("gemma-4")) return 262144;
  if (key.includes("gemma3")) return 128000;
  if (key.includes("gemma2")) return 128000;
  if (key.includes("gemma")) return 8192;
  if (key.includes("llama4") || key.includes("llama-4")) return 1048576;
  if (key.includes("llama3")) return 128000;
  if (key.includes("llama2")) return 4096;
  if (key.includes("claude")) return 200000;
  if (key.includes("gpt-4o")) return 128000;
  if (key.includes("gpt-4")) return 8192;
  if (key.includes("o1") || key.includes("o3") || key.includes("o4")) return 200000;
  if (key.includes("deepseek-r1")) return 128000;
  if (key.includes("deepseek-v3")) return 128000;
  if (key.includes("deepseek")) return 64000;
  if (key.includes("qwq")) return 128000;
  if (key.includes("qwen3")) return 128000;
  if (key.includes("qwen2.5")) return 128000;
  if (key.includes("qwen2")) return 128000;
  if (key.includes("qwen")) return 32000;
  if (key.includes("kimi")) return 256000;
  if (key.includes("mistral")) return 128000;
  if (key.includes("mixtral")) return 64000;
  if (key.includes("pixtral")) return 128000;
  if (key.includes("command-r")) return 128000;
  if (key.includes("aya")) return 256000;
  if (key.includes("phi4") || key.includes("phi-4")) return 128000;
  if (key.includes("phi3") || key.includes("phi-3")) return 128000;
  if (key.includes("granite")) return 128000;
  if (key.includes("codestral")) return 32000;
  if (key.includes("codellama")) return 16384;
  if (key.includes("nemotron")) return 128000;
  if (key.includes("llava")) return 4096;
  if (key.includes("bakllava")) return 4096;
  if (key.includes("moondream")) return 8192;
  if (key.includes("minicpm")) return 128000;
  if (key.includes("embed")) return 8192;
  if (key.includes("gemini")) return 1048576;
  return 128000;
}