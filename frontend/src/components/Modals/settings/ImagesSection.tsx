import { useState, useCallback, useEffect } from "react";
import { useTranslation } from "../../../i18n";
import { resolveServerError } from "../../../i18n/error-codes";
import { toast } from "../../../utils/holaf-toast";
import ImagesWorkflowsSection from "./ImagesWorkflowsSection";
import ImagesTrySection from "./ImagesTrySection";

// ── Images — génération d'images via un serveur ComfyUI ────────────────
// Même contrat que les blocs Libry/WebClaw/Tavily de SettingsModal :
//  - GET/PUT /api/images/config, la clé n'est JAMAIS réaffichée en clair
//    (champ vide au chargement, champ vide = clé conservée au save) ;
//  - la réponse du PUT est appliquée telle quelle (pas d'état optimiste faux) ;
//  - un échec d'enregistrement (res.ok === false) est TOUJOURS signalé.
//
// Le délai est saisi en SECONDES dans l'interface (millisecondes côté API).
//
// « Tester la connexion » interroge le serveur avec les valeurs SAISIES (non
// enregistrées : URL + clé) — le résultat reste affiché (succès ou cause réelle
// de l'échec traduite par `code`).

interface ImagesPublicConfig {
  url: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  timeoutMs: number;
  outputDir: string;
  urlFromEnv: boolean;
  apiKeyFromEnv: boolean;
  timeoutFromEnv: boolean;
  outputDirFromEnv: boolean;
}

interface TestResult {
  ok: boolean;
  message: string;
}

interface Props {
  /** Projet courant (session) : ses workflows ComfyUI sont gérés sous ce bloc. */
  activeProjectId?: string;
}

function ImagesSection({ activeProjectId }: Props = {}) {
  const { t } = useTranslation();

  // Formulaire
  const [url, setUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [timeoutSeconds, setTimeoutSeconds] = useState("");
  const [outputDir, setOutputDir] = useState("");

  // Vue serveur (clé en clair jamais renvoyée : hasApiKey + aperçu masqué)
  const [hasApiKey, setHasApiKey] = useState(false);
  const [keyPreview, setKeyPreview] = useState("");
  const [envManaged, setEnvManaged] = useState({
    url: false,
    apiKey: false,
    timeout: false,
    outputDir: false,
  });

  // Test de connexion : résultat PERSISTANT + verrou pendant l'appel
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);

  const applyResponse = useCallback((data: ImagesPublicConfig) => {
    setUrl(data.url || "");
    setApiKey(""); // clé jamais renvoyée : champ vide = inchangée au save
    setHasApiKey(!!data.hasApiKey);
    setKeyPreview(data.apiKeyPreview || "");
    // Millisecondes (API) → secondes (interface).
    const ms = typeof data.timeoutMs === "number" ? data.timeoutMs : 0;
    setTimeoutSeconds(ms > 0 ? String(Math.round(ms / 1000)) : "");
    setOutputDir(data.outputDir || "");
    setEnvManaged({
      url: !!data.urlFromEnv,
      apiKey: !!data.apiKeyFromEnv,
      timeout: !!data.timeoutFromEnv,
      outputDir: !!data.outputDirFromEnv,
    });
  }, []);

  const loadImagesConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/images/config");
      if (res.ok) applyResponse(await res.json());
    } catch {}
  }, [applyResponse]);

  const saveImagesConfig = async () => {
    try {
      const seconds = Number(timeoutSeconds);
      const body: Record<string, unknown> = {
        url,
        outputDir,
        // apiKey omis si le champ est vide → le backend garde la clé existante
        ...(apiKey ? { apiKey } : {}),
        // Secondes (interface) → millisecondes (API).
        ...(timeoutSeconds.trim() !== "" && Number.isFinite(seconds)
          ? { timeoutMs: Math.round(seconds * 1000) }
          : {}),
      };
      const res = await fetch("/api/images/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        applyResponse(data as ImagesPublicConfig);
        toast(t("common.saved"), "success");
      } else {
        // Refus serveur (URL invalide, lien-local bloqué, délai hors bornes…)
        toast(resolveServerError(t, data, t("settings.images.saveError")), "error");
      }
    } catch (e: any) {
      console.error("[images] Failed to save:", e);
      toast(t("settings.images.saveError"), "error");
    }
  };

  const runTest = async () => {
    if (testing) return;
    setTesting(true);
    try {
      const res = await fetch("/api/images/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, ...(apiKey ? { apiKey } : {}) }),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok) {
        // Refus de la route (URL invalide, lien-local bloqué, URL absente…)
        setTestResult({
          ok: false,
          message: t(
            "settings.images.testFailure",
            resolveServerError(t, data, t("settings.images.testDefaultError")),
          ),
        });
        return;
      }
      if (data?.ok) {
        const seconds = typeof data.durationMs === "number" ? (data.durationMs / 1000).toFixed(1) : "?";
        setTestResult({
          ok: true,
          message: t("settings.images.testSuccess", data.version || "", seconds),
        });
      } else {
        setTestResult({
          ok: false,
          message: t(
            "settings.images.testFailure",
            resolveServerError(t, data, t("settings.images.testDefaultError")),
          ),
        });
      }
    } catch (e: any) {
      setTestResult({
        ok: false,
        message: t(
          "settings.images.testFailure",
          e?.message || t("settings.images.testDefaultError"),
        ),
      });
    } finally {
      setTesting(false);
    }
  };

  useEffect(() => { loadImagesConfig(); }, [loadImagesConfig]);

  return (
    <div className="border border-hacker-border rounded p-3" data-testid="images-section">
      <div className="flex items-center justify-between mb-2">
        <div>
          <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
            <span>🖼</span> {t("settings.images.title")}
          </div>
          <div className="text-[10px] text-hacker-text-dim mt-0.5">
            {t("settings.images.description")}
          </div>
        </div>
      </div>
      <div className="space-y-2">
        {/* URL du serveur ComfyUI */}
        <div>
          <label className="text-hacker-text-dim text-xs block mb-1">
            {t("settings.images.urlLabel")}
          </label>
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t("settings.images.urlPlaceholder")}
            data-testid="images-url"
            className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
          />
          {envManaged.url && (
            <div className="text-[10px] text-yellow-400 mt-0.5">
              {t("settings.images.envManaged")}
            </div>
          )}
        </div>

        {/* Clé API — jamais réaffichée en clair (aperçu masqué uniquement) */}
        <div>
          <label className="text-hacker-text-dim text-xs block mb-1">
            {t("settings.images.apiKeyLabel")}
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={hasApiKey ? keyPreview : "••••••••"}
            data-testid="images-api-key"
            className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
          />
          <div className="text-[10px] text-hacker-text-dim mt-0.5">
            {t("settings.images.apiKeyHint")}
          </div>
          {envManaged.apiKey && (
            <div className="text-[10px] text-yellow-400 mt-0.5">
              {t("settings.images.envManaged")}
            </div>
          )}
        </div>

        {/* Délai max (secondes) + sous-dossier des images */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="flex-1">
            <label className="text-hacker-text-dim text-xs block mb-1">
              {t("settings.images.timeoutLabel")}
            </label>
            <input
              type="number"
              min={10}
              max={3600}
              value={timeoutSeconds}
              onChange={(e) => setTimeoutSeconds(e.target.value)}
              data-testid="images-timeout"
              className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
            />
            <div className="text-[10px] text-hacker-text-dim mt-0.5">
              {t("settings.images.timeoutHint")}
            </div>
            {envManaged.timeout && (
              <div className="text-[10px] text-yellow-400 mt-0.5">
                {t("settings.images.envManaged")}
              </div>
            )}
          </div>
          <div className="flex-1">
            <label className="text-hacker-text-dim text-xs block mb-1">
              {t("settings.images.outputDirLabel")}
            </label>
            <input
              type="text"
              value={outputDir}
              onChange={(e) => setOutputDir(e.target.value)}
              data-testid="images-output-dir"
              className="w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none"
            />
            <div className="text-[10px] text-hacker-text-dim mt-0.5">
              {t("settings.images.outputDirHint")}
            </div>
            {envManaged.outputDir && (
              <div className="text-[10px] text-yellow-400 mt-0.5">
                {t("settings.images.envManaged")}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button onClick={saveImagesConfig} className="btn-hacker text-xs px-4 py-1.5">
            {t("settings.images.save")}
          </button>
          <button
            onClick={runTest}
            disabled={testing}
            data-testid="images-test"
            className="btn-hacker text-xs px-4 py-1.5 disabled:opacity-50"
          >
            {testing ? t("settings.images.testing") : t("settings.images.test")}
          </button>
        </div>

        {/* Résultat PERSISTANT du test de connexion */}
        {testResult && (
          <div
            data-testid="images-test-result"
            className={`text-xs px-3 py-1.5 rounded border ${
              testResult.ok
                ? "border-hacker-accent text-hacker-accent bg-hacker-accent/5"
                : "border-hacker-error text-hacker-error bg-hacker-error/10"
            }`}
          >
            {testResult.message}
          </div>
        )}
      </div>

      {/* Workflows ComfyUI du PROJET courant (lot 3) */}
      <ImagesWorkflowsSection projectId={activeProjectId} />

      {/* « Essayer un workflow » — panneau de la brique HolafImagegen (lot 7) */}
      <ImagesTrySection projectId={activeProjectId} />
    </div>
  );
}

export default ImagesSection;
