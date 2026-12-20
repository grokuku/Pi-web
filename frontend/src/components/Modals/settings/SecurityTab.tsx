import { useState, useCallback, useEffect } from "react";
import { HolafIcon } from "../../icons/HolafIcon";
import { useTranslation } from "../../../i18n";
import { resolveServerError } from "../../../i18n/error-codes";

// ── Security Tab ──────────────────────────────────────

// État renvoyé par GET/PUT /api/settings/allowed-origins.
interface AllowedOriginsData {
  origins: string[];
  effectiveOrigins: string[];
  allowAll: boolean;
  sources: string[];
}

// État renvoyé par GET/PUT /api/settings/isolation (isolation disque du LLM).
// `available` = le bac à sable `bwrap` est utilisable ; `reason` = explication
// anglaise de son absence (le PUT { enabled: true } est alors refusé).
interface IsolationData {
  enabled: boolean;
  available: boolean;
  reason: string | null;
}

function parseIsolation(data: any): IsolationData {
  return {
    enabled: data?.enabled === true,
    available: data?.available === true,
    reason: typeof data?.reason === "string" && data.reason ? data.reason : null,
  };
}

function SecurityTab() {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [origins, setOrigins] = useState<string[]>([]);
  const [effective, setEffective] = useState<AllowedOriginsData | null>(null);
  // Isolation disque du LLM (bloc séparé, même carte que les origines).
  const [isolation, setIsolation] = useState<IsolationData | null>(null);
  const [isolationLoading, setIsolationLoading] = useState(true);
  const [isolationLoadError, setIsolationLoadError] = useState(false);
  const [isolationSaving, setIsolationSaving] = useState(false);
  const [isolationError, setIsolationError] = useState("");

  const loadOrigins = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch("/api/settings/allowed-origins");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: AllowedOriginsData = await res.json();
      setOrigins(data.origins || []);
      setEffective(data);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadIsolation = useCallback(async () => {
    setIsolationLoading(true);
    setIsolationLoadError(false);
    try {
      const res = await fetch("/api/settings/isolation");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setIsolation(parseIsolation(await res.json()));
    } catch {
      setIsolationLoadError(true);
    } finally {
      setIsolationLoading(false);
    }
  }, []);

  useEffect(() => { loadOrigins(); loadIsolation(); }, [loadOrigins, loadIsolation]);

  // Changement de la case : PUT immédiat (pas de bouton « enregistrer ») ;
  // un refus serveur (ex. bwrap indisponible) laisse la case à son état réel.
  const toggleIsolation = async (next: boolean) => {
    if (isolationSaving) return;
    // Garde : la case est déjà `disabled` quand bwrap manque, mais un
    // changement d'état entre-temps ne doit pas déclencher un PUT voué au refus.
    if (!isolation?.available) return;
    setIsolationSaving(true);
    setIsolationError("");
    try {
      const res = await fetch("/api/settings/isolation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(resolveServerError(t, data, t("settings.security.isolation.saveError")));
      }
      setIsolation(parseIsolation(data));
    } catch (e: any) {
      setIsolationError(e.message);
    } finally {
      setIsolationSaving(false);
    }
  };

  const updateOrigin = (index: number, value: string) =>
    setOrigins(prev => prev.map((o, i) => (i === index ? value : o)));
  const removeOrigin = (index: number) =>
    setOrigins(prev => prev.filter((_, i) => i !== index));
  const addOrigin = () => setOrigins(prev => [...prev, ""]);

  const saveOrigins = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings/allowed-origins", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ origins: origins.map(o => o.trim()).filter(Boolean) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.error === "invalid_origin_list" && Array.isArray(data.details)) {
          // Entrées invalides remontées par le backend → message localisé.
          const bad = data.details
            .map((d: any) => t("settings.security.origins.invalidOrigin", String(d.origin)))
            .join(" · ");
          throw new Error(`${t("settings.security.origins.saveError")} — ${bad}`);
        }
        // Doctrine (docs/api-errors.md) : `code` traduit si connu, sinon
        // le texte `error` du serveur tel quel.
        throw new Error(resolveServerError(t, data, t("settings.security.origins.saveError")));
      }
      setOrigins(data.origins || []);
      setEffective(data);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  // Libellé localisé de la source de la valeur effective (env / UI / union).
  const sourceLabel = (sources: string[] | undefined): string => {
    const hasEnv = !!sources?.includes("env");
    const hasUi = !!sources?.includes("ui");
    if (hasEnv && hasUi) return t("settings.security.origins.sourceEnvUi");
    if (hasEnv) return t("settings.security.origins.sourceEnv");
    if (hasUi) return t("settings.security.origins.sourceUi");
    return t("settings.security.origins.sourceDefault");
  };

  return (
    <div className="p-3 space-y-4">
      <div className="border border-hacker-border bg-hacker-surface/50">
        <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
          <HolafIcon name="shield" size={14} className="text-hacker-accent" />
          <span className="text-xs font-bold text-hacker-accent tracking-wider">{t('settings.security.origins.title')}</span>
        </div>
        <div className="p-3 space-y-3">
          <p className="text-[11px] text-hacker-text-dim">
            {t('settings.security.origins.description')}
          </p>

          {loading ? (
            <div className="text-xs text-hacker-text-dim py-2">{t('settings.security.origins.loading')}</div>
          ) : loadError ? (
            <div className="text-xs text-hacker-error py-2">{t('settings.security.origins.loadError')}</div>
          ) : (
            <>
              {/* Liste éditable d'origines */}
              <div className="space-y-1.5">
                {origins.map((o, i) => (
                  <div key={i} className="flex gap-2 items-center">
                    <input
                      type="text"
                      value={o}
                      onChange={e => updateOrigin(i, e.target.value)}
                      onKeyDown={e => e.key === "Enter" && saveOrigins()}
                      placeholder={t('settings.security.origins.placeholder')}
                      spellCheck={false}
                      className="input-hacker flex-1 text-xs py-1.5 px-2 font-mono"
                    />
                    <button
                      onClick={() => removeOrigin(i)}
                      className="text-hacker-text-dim hover:text-hacker-error shrink-0"
                      title={t('settings.security.origins.remove')}
                    >
                      <HolafIcon name="trash" size={14} />
                    </button>
                  </div>
                ))}
              </div>

              <button onClick={addOrigin} className="btn-hacker text-xs px-3 py-1.5 flex items-center gap-1">
                <HolafIcon name="plus" size={12} /> {t('settings.security.origins.add')}
              </button>

              {error && (
                <div className="text-hacker-error text-[11px] border border-hacker-error/30 p-2">
                  {error}
                  <button onClick={() => setError("")} className="ml-2 text-hacker-text-dim hover:text-hacker-error">✕</button>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <button
                  onClick={saveOrigins}
                  disabled={saving}
                  className={`btn-hacker text-xs px-4 py-1.5 disabled:opacity-30 ${saved ? "text-hacker-accent border-hacker-accent" : ""}`}
                >
                  {saving ? t('settings.security.origins.saving') : saved ? t('settings.security.origins.saved') : t('settings.security.origins.save')}
                </button>
                <span className="text-[10px] text-hacker-text-dim">{t('settings.security.origins.wildcardHint')}</span>
              </div>

              {/* Valeur effective + source (lecture seule) */}
              {effective && (
                <div className="text-[10px] text-hacker-text-dim space-y-1 mt-2 pt-2 border-t border-hacker-border/30">
                  <div className="flex items-baseline gap-1">
                    <span className="shrink-0">{t('settings.security.origins.effectiveValue')} :</span>
                    <code className="text-hacker-accent break-all">
                      {effective.allowAll ? "*" : (effective.effectiveOrigins.join(", ") || "—")}
                    </code>
                  </div>
                  <div>{t('settings.security.origins.source')} : {sourceLabel(effective.sources)}</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* ── Isolation disque du LLM (bac à sable `bwrap`) ── */}
      <div className="border border-hacker-border bg-hacker-surface/50">
        <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
          <HolafIcon name="lock" size={14} className="text-hacker-accent" />
          <span className="text-xs font-bold text-hacker-accent tracking-wider">{t('settings.security.isolation.title')}</span>
        </div>
        <div className="p-3 space-y-3">
          <p className="text-[11px] text-hacker-text-dim">
            {t('settings.security.isolation.description')}
          </p>

          {isolationLoading ? (
            <div className="text-xs text-hacker-text-dim py-2">{t('settings.security.isolation.loading')}</div>
          ) : isolationLoadError ? (
            <div className="text-xs text-hacker-error py-2">{t('settings.security.isolation.loadError')}</div>
          ) : isolation && (
            <>
              <label className={`flex items-start gap-2 text-xs ${isolation.available ? "cursor-pointer text-hacker-text" : "cursor-not-allowed text-hacker-text-dim"}`}>
                <input
                  type="checkbox"
                  data-testid="isolation-toggle"
                  className="mt-0.5 accent-hacker-accent shrink-0"
                  checked={isolation.enabled}
                  disabled={!isolation.available || isolationSaving}
                  onChange={e => toggleIsolation(e.target.checked)}
                />
                <span>{t('settings.security.isolation.label')}</span>
              </label>

              {/* État de disponibilité : case grisée + message si bwrap manque. */}
              {isolation.available ? (
                <p className="text-[11px] text-hacker-text-dim">{t('settings.security.isolation.availableHint')}</p>
              ) : (
                <div className="text-hacker-error text-[11px] border border-hacker-error/30 p-2 space-y-1">
                  <div>{t('settings.security.isolation.unavailable')}</div>
                  {isolation.reason && (
                    <div className="text-[10px] text-hacker-text-dim">
                      {t('settings.security.isolation.reason')} :{" "}
                      <code className="text-hacker-accent break-all">{isolation.reason}</code>
                    </div>
                  )}
                </div>
              )}

              {isolationError && (
                <div className="text-hacker-error text-[11px] border border-hacker-error/30 p-2">
                  {isolationError}
                  <button onClick={() => setIsolationError("")} className="ml-2 text-hacker-text-dim hover:text-hacker-error">✕</button>
                </div>
              )}

              {/* Ce que l'isolation fait — et ce qu'elle ne fait PAS. */}
              <p className="text-[10px] text-hacker-text-dim pt-2 border-t border-hacker-border/30">
                {t('settings.security.isolation.help')}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default SecurityTab;
