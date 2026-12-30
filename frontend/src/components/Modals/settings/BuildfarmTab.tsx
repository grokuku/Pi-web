import { useState, useCallback, useEffect, useMemo } from "react";
import { HolafIcon } from "../../icons/HolafIcon";
import { useTranslation } from "../../../i18n";
import { resolveServerError } from "../../../i18n/error-codes";

// ── Buildfarm Tab (autotest en fond : réglage) ───────────────────────────────
// Réglage PERSISTANT lu/écrit par `GET`/`PUT /api/settings/buildfarm`
// (backend : routes/settings.ts + routes/buildfarm-settings.ts, fichier
// `.data/buildfarm.json`). Le module `pi/buildfarm.ts` relit ce fichier à
// chaque déclenchement : enregistrer prend effet IMMÉDIATEMENT, sans
// redémarrage.
//
// ⚠️ Aucun bouton « lancer l'autotest » ici (décision utilisateur) :
// l'autotest se DEMANDE à l'orchestrateur (outils `lancer_autotest` /
// `arreter_autotest`). Cet écran ne fait que RÉGLER ce qui sera exécuté.

interface Step {
  name: string;
  cwd: string;
  cmd: string;
}

interface ConfiguredStep {
  nom?: string;
  commande: string;
  dossier?: string;
}

interface ProjectView {
  id: string;
  name: string;
  storage: string;
  linked: boolean;
  enabled: boolean;
  commandes: ConfiguredStep[] | null;
  exclusions: string[];
  exclusionsCustom: boolean;
  /** Délai max PROPRE au projet (secondes) — null ⇒ délai global. */
  timeoutSec: number | null;
  /** Limite par étape PROPRE au projet (secondes) — null ⇒ globale. */
  stepTimeoutSec: number | null;
  /** Délais EFFECTIFS du projet (project, sinon global, sinon défaut). */
  effectiveTimeoutSec: number;
  effectiveStepTimeoutSec: number;
  detection: { steps: Step[]; nodeModulesDirs: string[] } | null;
  effectiveSteps: Step[];
  detectionError: string | null;
}

interface BuildfarmView {
  enabled: boolean;
  maxSteps: number;
  /** Délai max d'un autotest (secondes). */
  timeoutSec: number;
  /** Limite par étape (secondes). */
  stepTimeoutSec: number;
  timeoutDefaults: { timeoutSec: number; stepTimeoutSec: number };
  timeoutBounds: {
    timeoutMinSec: number;
    timeoutMaxSec: number;
    stepTimeoutMinSec: number;
    stepTimeoutMaxSec: number;
  };
  /** true : la variable d'env du serveur impose le délai max. */
  timeoutEnvOverride: boolean;
  defaultExclusions: string[];
  projects: ProjectView[];
}

/** Secondes → minutes entières (l'interface parle en minutes, lisible). */
function toMinutes(sec: number): number {
  return Math.max(1, Math.round(sec / 60));
}

/** Édition locale d'un projet (brouillon avant « Enregistrer »). */
interface ProjectEdit {
  id: string;
  enabled: boolean;
  commandes: { nom: string; commande: string; dossier: string }[];
  exclusionsText: string;
  /** Délais du projet en MINUTES (texte : vide ⇒ on utilise le global). */
  timeoutMinText: string;
  stepTimeoutMinText: string;
}

/** « 10 » → 10 ; "" → null (délai global) ; texte invalide/non entier → NaN. */
function minutesFromText(text: string): number | null {
  const value = String(text ?? "").trim();
  if (!value) return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : NaN;
}

/** Secondes → texte de champ minutes ("" si absent). */
function minutesText(sec: number | null): string {
  return typeof sec === "number" && Number.isFinite(sec) && sec > 0 ? String(toMinutes(sec)) : "";
}

function parseView(data: any): BuildfarmView {
  // Délais globaux résolus AVANT les projets : l'aperçu d'un projet qui
  // n'a pas de délai propre retombe sur le global.
  const globalTimeoutSec =
    typeof data?.timeoutSec === "number" && data.timeoutSec > 0 ? data.timeoutSec : 1200;
  const globalStepTimeoutSec =
    typeof data?.stepTimeoutSec === "number" && data.stepTimeoutSec > 0 ? data.stepTimeoutSec : 300;
  const projects: ProjectView[] = Array.isArray(data?.projects)
    ? data.projects.map((p: any) => ({
        id: String(p?.id ?? ""),
        name: String(p?.name ?? p?.id ?? ""),
        storage: String(p?.storage ?? "local"),
        linked: p?.linked === true,
        enabled: p?.enabled !== false,
        commandes: Array.isArray(p?.commandes)
          ? p.commandes.map((c: any) => ({
              ...(typeof c?.nom === "string" && c.nom ? { nom: c.nom } : {}),
              commande: String(c?.commande ?? ""),
              ...(typeof c?.dossier === "string" && c.dossier ? { dossier: c.dossier } : {}),
            }))
          : null,
        exclusions: Array.isArray(p?.exclusions) ? p.exclusions.map(String) : [],
        exclusionsCustom: p?.exclusionsCustom === true,
        timeoutSec: typeof p?.timeoutSec === "number" && p.timeoutSec > 0 ? p.timeoutSec : null,
        stepTimeoutSec:
          typeof p?.stepTimeoutSec === "number" && p.stepTimeoutSec > 0 ? p.stepTimeoutSec : null,
        effectiveTimeoutSec:
          typeof p?.effectiveTimeoutSec === "number" && p.effectiveTimeoutSec > 0
            ? p.effectiveTimeoutSec
            : globalTimeoutSec,
        effectiveStepTimeoutSec:
          typeof p?.effectiveStepTimeoutSec === "number" && p.effectiveStepTimeoutSec > 0
            ? p.effectiveStepTimeoutSec
            : globalStepTimeoutSec,
        detection: p?.detection
          ? {
              steps: Array.isArray(p.detection.steps) ? p.detection.steps : [],
              nodeModulesDirs: Array.isArray(p.detection.nodeModulesDirs)
                ? p.detection.nodeModulesDirs
                : [],
            }
          : null,
        effectiveSteps: Array.isArray(p?.effectiveSteps) ? p.effectiveSteps : [],
        detectionError: typeof p?.detectionError === "string" ? p.detectionError : null,
      }))
    : [];
  const timeoutSec = globalTimeoutSec;
  const stepTimeoutSec = globalStepTimeoutSec;
  const b = data?.timeoutBounds ?? {};
  const num = (value: any, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
  return {
    enabled: data?.enabled !== false,
    maxSteps: typeof data?.maxSteps === "number" && data.maxSteps > 0 ? data.maxSteps : 8,
    timeoutSec,
    stepTimeoutSec,
    timeoutDefaults: {
      timeoutSec: num(data?.timeoutDefaults?.timeoutSec, 1200),
      stepTimeoutSec: num(data?.timeoutDefaults?.stepTimeoutSec, 300),
    },
    timeoutBounds: {
      timeoutMinSec: num(b.timeoutMinSec, 60),
      timeoutMaxSec: num(b.timeoutMaxSec, 7200),
      stepTimeoutMinSec: num(b.stepTimeoutMinSec, 30),
      stepTimeoutMaxSec: num(b.stepTimeoutMaxSec, 3600),
    },
    timeoutEnvOverride: data?.timeoutEnvOverride === true,
    defaultExclusions: Array.isArray(data?.defaultExclusions) ? data.defaultExclusions.map(String) : [],
    projects,
  };
}

/** « a b, c » → ["a","b","c"] (séparateurs : espaces et/ou virgules). */
function parseExclusions(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function editFromView(view: BuildfarmView): ProjectEdit[] {
  return view.projects.map((p) => ({
    id: p.id,
    enabled: p.enabled,
    commandes: (p.commandes ?? []).map((c) => ({
      nom: c.nom ?? "",
      commande: c.commande,
      dossier: c.dossier ?? "",
    })),
    exclusionsText: p.exclusions.join(" "),
    timeoutMinText: minutesText(p.timeoutSec),
    stepTimeoutMinText: minutesText(p.stepTimeoutSec),
  }));
}

function BuildfarmTab() {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState<BuildfarmView | null>(null);
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [edits, setEdits] = useState<ProjectEdit[]>([]);
  // Délais : l'interface parle en MINUTES (lisible) ; le serveur en secondes.
  const [timeoutMin, setTimeoutMin] = useState(20);
  const [stepTimeoutMin, setStepTimeoutMin] = useState(5);

  const applyView = useCallback((next: BuildfarmView) => {
    setView(next);
    setGlobalEnabled(next.enabled);
    setEdits(editFromView(next));
    setTimeoutMin(toMinutes(next.timeoutSec));
    setStepTimeoutMin(toMinutes(next.stepTimeoutSec));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch("/api/settings/buildfarm");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      applyView(parseView(await res.json()));
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [applyView]);

  useEffect(() => { load(); }, [load]);

  const patchProject = (id: string, patch: Partial<ProjectEdit>) =>
    setEdits((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const updateCommand = (id: string, index: number, patch: Partial<ProjectEdit["commandes"][number]>) =>
    setEdits((prev) =>
      prev.map((p) =>
        p.id === id
          ? { ...p, commandes: p.commandes.map((c, i) => (i === index ? { ...c, ...patch } : c)) }
          : p,
      ),
    );

  const addCommand = (id: string) =>
    setEdits((prev) =>
      prev.map((p) =>
        p.id === id ? { ...p, commandes: [...p.commandes, { nom: "", commande: "", dossier: "" }] } : p,
      ),
    );

  const removeCommand = (id: string, index: number) =>
    setEdits((prev) =>
      prev.map((p) => (p.id === id ? { ...p, commandes: p.commandes.filter((_, i) => i !== index) } : p)),
    );

  const moveCommand = (id: string, index: number, delta: -1 | 1) =>
    setEdits((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const target = index + delta;
        if (target < 0 || target >= p.commandes.length) return p;
        const next = [...p.commandes];
        [next[index], next[target]] = [next[target], next[index]];
        return { ...p, commandes: next };
      }),
    );

  // « Reprendre la détection » : relit la détection fraîche puis la copie dans
  // l'éditeur (l'utilisateur retire ensuite ce qu'il ne veut pas — utile sur un
  // workspace LIÉ où la détection couvre tout).
  const useDetection = async (id: string) => {
    try {
      const res = await fetch("/api/settings/buildfarm");
      if (res.ok) {
        const fresh = parseView(await res.json());
        setView(fresh);
        const project = fresh.projects.find((p) => p.id === id);
        const steps = project?.detection?.steps ?? [];
        patchProject(id, {
          commandes: steps.map((s) => ({
            nom: s.name,
            commande: s.cmd,
            dossier: s.cwd === "." ? "" : s.cwd,
          })),
        });
      } else {
        patchProject(id, {
          commandes: (view?.projects.find((p) => p.id === id)?.detection?.steps ?? []).map((s) => ({
            nom: s.name,
            commande: s.cmd,
            dossier: s.cwd === "." ? "" : s.cwd,
          })),
        });
      }
    } catch {
      /* détection fraîche indisponible : on garde la détection déjà chargée */
    }
  };

  const resetProject = (id: string) => {
    patchProject(id, {
      commandes: [],
      exclusionsText: (view?.defaultExclusions ?? []).join(" "),
      timeoutMinText: "",
      stepTimeoutMinText: "",
    });
  };

  const save = async () => {
    if (saving || !view) return;
    // Bornes converties en minutes (l'utilisateur saisit des minutes entières).
    const bounds = view.timeoutBounds;
    const tMin = Math.max(Math.ceil(bounds.timeoutMinSec / 60), 1);
    const tMax = Math.floor(bounds.timeoutMaxSec / 60);
    const sMin = Math.max(Math.ceil(bounds.stepTimeoutMinSec / 60), 1);
    const sMax = Math.floor(bounds.stepTimeoutMaxSec / 60);
    if (
      !Number.isInteger(timeoutMin) ||
      timeoutMin < tMin ||
      timeoutMin > tMax ||
      !Number.isInteger(stepTimeoutMin) ||
      stepTimeoutMin < sMin ||
      stepTimeoutMin > sMax
    ) {
      setError(t("settings.buildfarm.timeoutInvalid"));
      return;
    }
    // Délais PAR PROJET : vide ⇒ global ; sinon entier de minutes dans les bornes.
    for (const edit of edits) {
      const tMinP = minutesFromText(edit.timeoutMinText);
      const sMinP = minutesFromText(edit.stepTimeoutMinText);
      if (
        (tMinP !== null && (Number.isNaN(tMinP) || tMinP < tMin || tMinP > tMax)) ||
        (sMinP !== null && (Number.isNaN(sMinP) || sMinP < sMin || sMinP > sMax))
      ) {
        setError(t("settings.buildfarm.projectTimeoutInvalid"));
        return;
      }
    }
    setSaving(true);
    setError("");
    try {
      const projets: Record<string, unknown> = {};
      for (const edit of edits) {
        const commandes = edit.commandes
          .filter((c) => c.commande.trim() !== "")
          .map((c) => ({
            ...(c.nom.trim() ? { nom: c.nom.trim() } : {}),
            commande: c.commande.trim(),
            ...(c.dossier.trim() ? { dossier: c.dossier.trim() } : {}),
          }));
        const exclusions = parseExclusions(edit.exclusionsText);
        const projectTimeout = minutesFromText(edit.timeoutMinText);
        const projectStepTimeout = minutesFromText(edit.stepTimeoutMinText);
        projets[edit.id] = {
          enabled: edit.enabled,
          ...(commandes.length > 0 ? { commandes } : {}),
          ...(exclusions.length > 0 ? { exclusions } : {}),
          // Absent ⇒ le délai global s'applique à ce projet.
          ...(projectTimeout !== null ? { timeoutSec: projectTimeout * 60 } : {}),
          ...(projectStepTimeout !== null ? { stepTimeoutSec: projectStepTimeout * 60 } : {}),
        };
      }
      const res = await fetch("/api/settings/buildfarm", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: globalEnabled,
          timeoutSec: timeoutMin * 60,
          stepTimeoutSec: stepTimeoutMin * 60,
          projets,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(resolveServerError(t, data, t("settings.buildfarm.saveError")));
      }
      applyView(parseView(data));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const viewById = useMemo(() => {
    const map = new Map<string, ProjectView>();
    for (const p of view?.projects ?? []) map.set(p.id, p);
    return map;
  }, [view]);

  return (
    <div className="p-3 space-y-4">
      <div className="border border-hacker-border bg-hacker-surface/50">
        <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
          <HolafIcon name="terminal" size={14} className="text-hacker-accent" />
          <span className="text-xs font-bold text-hacker-accent tracking-wider">
            {t("settings.buildfarm.title")}
          </span>
        </div>
        <div className="p-3 space-y-3">
          <p className="text-[11px] text-hacker-text-dim">{t("settings.buildfarm.description")}</p>

          {loading ? (
            <div className="text-xs text-hacker-text-dim py-2">{t("settings.buildfarm.loading")}</div>
          ) : loadError ? (
            <div className="text-xs text-hacker-error py-2">{t("settings.buildfarm.loadError")}</div>
          ) : (
            <>
              {/* Interrupteur GLOBAL */}
              <label className="flex items-start gap-2 text-xs cursor-pointer text-hacker-text">
                <input
                  type="checkbox"
                  data-testid="buildfarm-global-toggle"
                  className="mt-0.5 accent-hacker-accent shrink-0"
                  checked={globalEnabled}
                  disabled={saving}
                  onChange={(e) => setGlobalEnabled(e.target.checked)}
                />
                <span>{t("settings.buildfarm.globalToggle")}</span>
              </label>
              {!globalEnabled && (
                <p className="text-[11px] text-hacker-warn">{t("settings.buildfarm.globalOffHint")}</p>
              )}

              {/* Délais (globaux) : délai max d'un autotest + limite par étape */}
              <div
                data-testid="buildfarm-timeouts"
                className="border border-hacker-border/60 bg-hacker-bg/30 p-3 space-y-2"
              >
                <div className="text-[11px] font-bold text-hacker-accent tracking-wider">
                  {t("settings.buildfarm.timeoutsTitle")}
                </div>
                <div className="space-y-1 w-full">
                  <label className="block text-[11px] text-hacker-text" htmlFor="buildfarm-timeout-min">
                    {t("settings.buildfarm.timeoutLabel")}
                  </label>
                  <div className="flex items-center gap-2 flex-wrap">
                    <input
                      id="buildfarm-timeout-min"
                      type="number"
                      min={Math.ceil((view?.timeoutBounds.timeoutMinSec ?? 60) / 60)}
                      max={Math.floor((view?.timeoutBounds.timeoutMaxSec ?? 7200) / 60)}
                      step={1}
                      data-testid="buildfarm-timeout-min"
                      value={Number.isFinite(timeoutMin) ? timeoutMin : ""}
                      disabled={saving}
                      onChange={(e) =>
                        setTimeoutMin(e.target.value === "" ? NaN : Number(e.target.value))
                      }
                      className="input-hacker text-xs py-1.5 px-2 w-24 shrink-0"
                    />
                    <span className="text-[11px] text-hacker-text-dim">
                      min{" "}
                      {Number.isFinite(timeoutMin) ? (
                        <span className="text-hacker-accent">
                          — {t("settings.buildfarm.timeoutSecondsEquivalent", String(timeoutMin * 60))}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <p className="text-[10px] text-hacker-text-dim">
                    {t(
                      "settings.buildfarm.timeoutHint",
                      String(Math.ceil((view?.timeoutBounds.timeoutMinSec ?? 60) / 60)),
                      String(Math.floor((view?.timeoutBounds.timeoutMaxSec ?? 7200) / 60)),
                      String(Math.round((view?.timeoutDefaults.timeoutSec ?? 1200) / 60)),
                    )}
                  </p>
                  {view?.timeoutEnvOverride && (
                    <p className="text-[10px] text-hacker-warn">
                      {t("settings.buildfarm.timeoutEnvOverride")}
                    </p>
                  )}
                </div>
                <div className="space-y-1 w-full pt-2 border-t border-hacker-border/30">
                  <label
                    className="block text-[11px] text-hacker-text"
                    htmlFor="buildfarm-step-timeout-min"
                  >
                    {t("settings.buildfarm.stepTimeoutLabel")}
                  </label>
                  <div className="flex items-center gap-2 flex-wrap">
                    <input
                      id="buildfarm-step-timeout-min"
                      type="number"
                      min={Math.ceil((view?.timeoutBounds.stepTimeoutMinSec ?? 30) / 60)}
                      max={Math.floor((view?.timeoutBounds.stepTimeoutMaxSec ?? 3600) / 60)}
                      step={1}
                      data-testid="buildfarm-step-timeout-min"
                      value={Number.isFinite(stepTimeoutMin) ? stepTimeoutMin : ""}
                      disabled={saving}
                      onChange={(e) =>
                        setStepTimeoutMin(e.target.value === "" ? NaN : Number(e.target.value))
                      }
                      className="input-hacker text-xs py-1.5 px-2 w-24 shrink-0"
                    />
                    <span className="text-[11px] text-hacker-text-dim">
                      min{" "}
                      {Number.isFinite(stepTimeoutMin) ? (
                        <span className="text-hacker-accent">
                          — {t("settings.buildfarm.timeoutSecondsEquivalent", String(stepTimeoutMin * 60))}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <p className="text-[10px] text-hacker-text-dim">
                    {t(
                      "settings.buildfarm.stepTimeoutHint",
                      String(Math.ceil((view?.timeoutBounds.stepTimeoutMinSec ?? 30) / 60)),
                      String(Math.floor((view?.timeoutBounds.stepTimeoutMaxSec ?? 3600) / 60)),
                      String(Math.round((view?.timeoutDefaults.stepTimeoutSec ?? 300) / 60)),
                    )}
                  </p>
                </div>
              </div>

              {edits.length === 0 ? (
                <div className="text-xs text-hacker-text-dim py-2">{t("settings.buildfarm.noProjects")}</div>
              ) : (
                <div className="space-y-3">
                  {edits.map((edit) => {
                    const project = viewById.get(edit.id);
                    const detection = project?.detection ?? null;
                    const maxSteps = view?.maxSteps ?? 8;
                    // Étapes qui seront RÉELLEMENT exécutées (aperçu local) :
                    // les commandes saisies, sinon la détection.
                    const typed = edit.commandes.filter((c) => c.commande.trim() !== "");
                    const preview: { name: string; cmd: string; cwd: string }[] =
                      typed.length > 0
                        ? typed.slice(0, maxSteps).map((c) => ({
                            name: c.nom.trim() || c.commande.trim(),
                            cmd: c.commande.trim(),
                            cwd: c.dossier.trim() || ".",
                          }))
                        : (detection?.steps ?? []).map((s) => ({ name: s.name, cmd: s.cmd, cwd: s.cwd }));

                    return (
                      <div
                        key={edit.id}
                        data-testid={`buildfarm-project-${edit.id}`}
                        className="border border-hacker-border/60 bg-hacker-bg/30"
                      >
                        {/* En-tête : nom du projet + interrupteur */}
                        <div className="px-3 py-2 border-b border-hacker-border/40 flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-hacker-text-bright">{project?.name || edit.id}</span>
                          {project?.linked && (
                            <span className="text-[10px] px-1.5 py-0.5 border border-hacker-warn/50 text-hacker-warn">
                              {t("settings.buildfarm.linkedBadge")}
                            </span>
                          )}
                          {!globalEnabled && (
                            <span className="text-[10px] text-hacker-text-dim">
                              {t("settings.buildfarm.projectInactiveGlobal")}
                            </span>
                          )}
                          <label className="ml-auto flex items-center gap-2 text-[11px] cursor-pointer text-hacker-text">
                            <input
                              type="checkbox"
                              data-testid={`buildfarm-project-toggle-${edit.id}`}
                              className="accent-hacker-accent"
                              checked={edit.enabled}
                              disabled={saving}
                              onChange={(e) => patchProject(edit.id, { enabled: e.target.checked })}
                            />
                            <span>{t("settings.buildfarm.projectEnabled")}</span>
                          </label>
                        </div>

                        <div className="p-3 space-y-3">
                          {project?.linked && (
                            <p className="text-[11px] text-hacker-warn">{t("settings.buildfarm.linkedHint")}</p>
                          )}

                          {/* Détection automatique */}
                          <div className="space-y-1">
                            <div className="text-[11px] font-bold text-hacker-accent tracking-wider">
                              {t("settings.buildfarm.detectionTitle")}
                            </div>
                            {project?.detectionError ? (
                              <div className="text-[11px] text-hacker-error">
                                {t("settings.buildfarm.detectionError")} :{" "}
                                <code className="break-all">{project.detectionError}</code>
                              </div>
                            ) : detection && detection.steps.length > 0 ? (
                              <ul className="space-y-1">
                                {detection.steps.map((s, i) => (
                                  <li key={i} className="text-[11px] text-hacker-text-dim flex items-baseline gap-2">
                                    <span className="text-hacker-accent shrink-0">{s.name}</span>
                                    <code className="text-hacker-text break-all">
                                      {s.cwd && s.cwd !== "." ? `[${s.cwd}] ` : ""}
                                      {s.cmd}
                                    </code>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-[11px] text-hacker-text-dim">
                                {t("settings.buildfarm.detectionNone")}
                              </div>
                            )}
                            <div className="text-[10px] text-hacker-text-dim">
                              {t("settings.buildfarm.detectionHint")}
                            </div>
                          </div>

                          {/* Commandes configurées (remplacent la détection) */}
                          <div className="space-y-1.5 pt-2 border-t border-hacker-border/30">
                            <div className="text-[11px] font-bold text-hacker-accent tracking-wider">
                              {t("settings.buildfarm.commandsTitle")}
                            </div>
                            {edit.commandes.length === 0 && (
                              <div className="text-[11px] text-hacker-text-dim">
                                {t("settings.buildfarm.commandsNone")}
                              </div>
                            )}
                            {edit.commandes.map((c, i) => (
                              <div key={i} className="flex gap-1.5 items-center flex-wrap sm:flex-nowrap">
                                <input
                                  type="text"
                                  data-testid={`buildfarm-cmd-name-${edit.id}-${i}`}
                                  value={c.nom}
                                  onChange={(e) => updateCommand(edit.id, i, { nom: e.target.value })}
                                  placeholder={t("settings.buildfarm.commandNamePlaceholder")}
                                  spellCheck={false}
                                  className="input-hacker text-xs py-1.5 px-2 w-44 shrink-0"
                                />
                                <input
                                  type="text"
                                  data-testid={`buildfarm-cmd-${edit.id}-${i}`}
                                  value={c.commande}
                                  onChange={(e) => updateCommand(edit.id, i, { commande: e.target.value })}
                                  placeholder={t("settings.buildfarm.commandPlaceholder")}
                                  spellCheck={false}
                                  className="input-hacker text-xs py-1.5 px-2 flex-1 min-w-0 font-mono"
                                />
                                <input
                                  type="text"
                                  data-testid={`buildfarm-cmd-folder-${edit.id}-${i}`}
                                  value={c.dossier}
                                  onChange={(e) => updateCommand(edit.id, i, { dossier: e.target.value })}
                                  placeholder={t("settings.buildfarm.commandFolderPlaceholder")}
                                  spellCheck={false}
                                  className="input-hacker text-xs py-1.5 px-2 w-40 shrink-0 font-mono"
                                />
                                <button
                                  onClick={() => moveCommand(edit.id, i, -1)}
                                  disabled={i === 0}
                                  className="text-hacker-text-dim hover:text-hacker-accent disabled:opacity-30 shrink-0"
                                  title={t("settings.buildfarm.moveUp")}
                                >
                                  ▲
                                </button>
                                <button
                                  onClick={() => moveCommand(edit.id, i, 1)}
                                  disabled={i === edit.commandes.length - 1}
                                  className="text-hacker-text-dim hover:text-hacker-accent disabled:opacity-30 shrink-0"
                                  title={t("settings.buildfarm.moveDown")}
                                >
                                  ▼
                                </button>
                                <button
                                  onClick={() => removeCommand(edit.id, i)}
                                  data-testid={`buildfarm-cmd-remove-${edit.id}-${i}`}
                                  className="text-hacker-text-dim hover:text-hacker-error shrink-0"
                                  title={t("settings.buildfarm.removeCommand")}
                                >
                                  <HolafIcon name="trash" size={14} />
                                </button>
                              </div>
                            ))}
                            <div className="flex items-center gap-3 flex-wrap">
                              <button
                                onClick={() => addCommand(edit.id)}
                                data-testid={`buildfarm-cmd-add-${edit.id}`}
                                disabled={edit.commandes.length >= maxSteps || saving}
                                className="btn-hacker text-xs px-3 py-1.5 flex items-center gap-1 disabled:opacity-30"
                              >
                                <HolafIcon name="plus" size={12} /> {t("settings.buildfarm.addCommand")}
                              </button>
                              <button
                                onClick={() => useDetection(edit.id)}
                                data-testid={`buildfarm-use-detection-${edit.id}`}
                                disabled={saving || !detection || detection.steps.length === 0}
                                className="btn-hacker text-xs px-3 py-1.5 disabled:opacity-30"
                              >
                                {t("settings.buildfarm.useDetection")}
                              </button>
                              <button
                                onClick={() => resetProject(edit.id)}
                                data-testid={`buildfarm-reset-${edit.id}`}
                                disabled={saving}
                                className="btn-hacker text-xs px-3 py-1.5 disabled:opacity-30"
                              >
                                {t("settings.buildfarm.resetProject")}
                              </button>
                              <span className="text-[10px] text-hacker-text-dim">
                                {t("settings.buildfarm.maxStepsHint", String(maxSteps))}
                              </span>
                            </div>
                          </div>

                          {/* Délais de CE projet (remplacent les délais globaux) */}
                          <div
                            data-testid={`buildfarm-project-timeouts-${edit.id}`}
                            className="space-y-1.5 pt-2 border-t border-hacker-border/30"
                          >
                            <div className="text-[11px] font-bold text-hacker-accent tracking-wider">
                              {t("settings.buildfarm.projectTimeoutsTitle")}
                            </div>
                            <div className="space-y-1 w-full">
                              <label
                                className="block text-[11px] text-hacker-text"
                                htmlFor={`buildfarm-project-timeout-${edit.id}`}
                              >
                                {t("settings.buildfarm.projectTimeoutLabel")}
                              </label>
                              <input
                                id={`buildfarm-project-timeout-${edit.id}`}
                                type="number"
                                min={Math.ceil((view?.timeoutBounds.timeoutMinSec ?? 60) / 60)}
                                max={Math.floor((view?.timeoutBounds.timeoutMaxSec ?? 7200) / 60)}
                                step={1}
                                data-testid={`buildfarm-project-timeout-${edit.id}`}
                                value={edit.timeoutMinText}
                                placeholder={t("settings.buildfarm.projectTimeoutPlaceholder")}
                                disabled={saving}
                                onChange={(e) =>
                                  patchProject(edit.id, { timeoutMinText: e.target.value })
                                }
                                className="input-hacker text-xs py-1.5 px-2 w-full"
                              />
                            </div>
                            <div className="space-y-1 w-full">
                              <label
                                className="block text-[11px] text-hacker-text"
                                htmlFor={`buildfarm-project-step-timeout-${edit.id}`}
                              >
                                {t("settings.buildfarm.projectStepTimeoutLabel")}
                              </label>
                              <input
                                id={`buildfarm-project-step-timeout-${edit.id}`}
                                type="number"
                                min={Math.ceil((view?.timeoutBounds.stepTimeoutMinSec ?? 30) / 60)}
                                max={Math.floor((view?.timeoutBounds.stepTimeoutMaxSec ?? 3600) / 60)}
                                step={1}
                                data-testid={`buildfarm-project-step-timeout-${edit.id}`}
                                value={edit.stepTimeoutMinText}
                                placeholder={t("settings.buildfarm.projectTimeoutPlaceholder")}
                                disabled={saving}
                                onChange={(e) =>
                                  patchProject(edit.id, { stepTimeoutMinText: e.target.value })
                                }
                                className="input-hacker text-xs py-1.5 px-2 w-full"
                              />
                            </div>
                            <p className="text-[10px] text-hacker-text-dim">
                              {t(
                                "settings.buildfarm.projectTimeoutHint",
                                String(Math.round((view?.timeoutSec ?? 1200) / 60)),
                              )}
                            </p>
                          </div>

                          {/* Exclusions du snapshot tar */}
                          <div className="space-y-1 pt-2 border-t border-hacker-border/30">
                            <div className="text-[11px] font-bold text-hacker-accent tracking-wider">
                              {t("settings.buildfarm.exclusionsTitle")}
                            </div>
                            <input
                              type="text"
                              data-testid={`buildfarm-exclusions-${edit.id}`}
                              value={edit.exclusionsText}
                              onChange={(e) => patchProject(edit.id, { exclusionsText: e.target.value })}
                              placeholder={t("settings.buildfarm.exclusionsPlaceholder")}
                              spellCheck={false}
                              className="input-hacker text-xs py-1.5 px-2 w-full font-mono"
                            />
                            <div className="text-[10px] text-hacker-text-dim">
                              {t("settings.buildfarm.exclusionsHint")}{" "}
                              <code className="text-hacker-accent">
                                {(view?.defaultExclusions ?? []).join(" ")}
                              </code>
                            </div>
                            {project?.exclusionsCustom && (
                              <p className="text-[10px] text-hacker-warn">
                                {t("settings.buildfarm.exclusionsCustomWarning")}
                              </p>
                            )}
                          </div>

                          {/* Aperçu : ce qui sera exécuté au prochain autotest */}
                          <div className="pt-2 border-t border-hacker-border/30">
                            <div className="text-[11px] font-bold text-hacker-accent tracking-wider">
                              {t("settings.buildfarm.previewTitle")}
                            </div>
                            {preview.length === 0 ? (
                              <div className="text-[11px] text-hacker-text-dim">
                                {t("settings.buildfarm.previewEmpty")}
                              </div>
                            ) : (
                              <ol className="mt-1 space-y-0.5 list-decimal list-inside">
                                {preview.map((s, i) => (
                                  <li key={i} className="text-[11px] text-hacker-text-dim">
                                    <span className="text-hacker-text">{s.name}</span>{" "}
                                    <code className="break-all">
                                      {s.cwd !== "." ? `[${s.cwd}] ` : ""}
                                      {s.cmd}
                                    </code>
                                  </li>
                                ))}
                              </ol>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {error && (
                <div className="text-hacker-error text-[11px] border border-hacker-error/30 p-2">
                  {error}
                  <button onClick={() => setError("")} className="ml-2 text-hacker-text-dim hover:text-hacker-error">
                    ✕
                  </button>
                </div>
              )}

              <div className="flex items-center gap-3 pt-1">
                <button
                  onClick={save}
                  data-testid="buildfarm-save"
                  disabled={saving || loading}
                  className={`btn-hacker text-xs px-4 py-1.5 disabled:opacity-30 ${saved ? "text-hacker-accent border-hacker-accent" : ""}`}
                >
                  {saving
                    ? t("settings.buildfarm.saving")
                    : saved
                      ? t("settings.buildfarm.saved")
                      : t("settings.buildfarm.save")}
                </button>
                <span className="text-[10px] text-hacker-text-dim">{t("settings.buildfarm.saveHint")}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default BuildfarmTab;
