import { useState, useCallback, useEffect } from "react";
import { useTranslation } from "../../../i18n";
import { resolveServerError } from "../../../i18n/error-codes";
import { toast } from "../../../utils/holaf-toast";

// ── Workflows ComfyUI PAR PROJET ───────────────────────────────────────
// Complète le bloc « Génération d'images » des Réglages : chaque PROJET a ses
// propres workflows (stockés côté serveur, hors du dépôt du projet).
//
//  - GET    /api/images/projects/:projectId/workflows
//  - POST   /api/images/projects/:projectId/workflows
//  - PUT    /api/images/projects/:projectId/workflows/:workflowId
//  - DELETE /api/images/projects/:projectId/workflows/:workflowId
//
// Comme pour l'onglet Mémoire, le « projet courant » est celui de la session
// (prop `activeProjectId`) : pas de sélecteur en double dans les Réglages.
//
// Le GRAPHE n'est jamais renvoyé par la liste : à la modification, le champ
// « graphe » reste vide et n'est envoyé que si l'utilisateur colle un nouveau
// graphe (le graphe actuel est alors conservé tel quel).
//
// Les étiquettes `PIWEB_*` du graphe sont affichées trouvées / manquantes ; un
// refus du serveur porte la liste des étiquettes manquantes, affichée elle
// aussi.

/** Étiquettes du graphe (ordre d'affichage) et celles qui sont OBLIGATOIRES. */
const ALL_LABELS = [
  "PIWEB_PROMPT",
  "PIWEB_NEGATIVE",
  "PIWEB_WIDTH",
  "PIWEB_HEIGHT",
  "PIWEB_SEED",
  "PIWEB_MODEL",
  "PIWEB_OUTPUT",
] as const;
const REQUIRED_LABELS: ReadonlySet<string> = new Set(["PIWEB_PROMPT", "PIWEB_OUTPUT"]);

interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  instructions: string;
  isDefault: boolean;
  ratio?: string;
  addedAt: string;
  updatedAt: string;
  bytes: number;
  nodes: number;
  found: string[];
  missing: string[];
}

interface FormState {
  name: string;
  description: string;
  instructions: string;
  ratio: string;
  isDefault: boolean;
  graph: string;
}

const EMPTY_FORM: FormState = {
  name: "",
  description: "",
  instructions: "",
  ratio: "",
  isDefault: false,
  graph: "",
};

interface Props {
  /** Projet courant (session) : `undefined` = aucun projet sélectionné. */
  projectId?: string;
}

function ImagesWorkflowsSection({ projectId }: Props) {
  const { t } = useTranslation();

  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [limit, setLimit] = useState(20);
  const [listError, setListError] = useState("");

  // Formulaire (création ou modification) — `editingId` null = création.
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const base = projectId ? `/api/images/projects/${encodeURIComponent(projectId)}/workflows` : "";

  const loadWorkflows = useCallback(async () => {
    if (!base) return;
    try {
      const res = await fetch(base);
      const data: any = await res.json().catch(() => null);
      if (!res.ok) {
        setListError(resolveServerError(t, data, t("settings.images.workflows.loadError")));
        return;
      }
      setWorkflows(Array.isArray(data?.workflows) ? data.workflows : []);
      if (typeof data?.limit === "number" && data.limit > 0) setLimit(data.limit);
      setListError("");
    } catch {
      setListError(t("settings.images.workflows.loadError"));
    }
  }, [base, t]);

  useEffect(() => {
    // Changement de projet : on repart d'une liste vide et d'un formulaire fermé.
    setWorkflows([]);
    setListError("");
    setFormOpen(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError("");
    loadWorkflows();
  }, [loadWorkflows]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError("");
    setFormOpen(true);
  };

  const openEdit = (wf: WorkflowSummary) => {
    setEditingId(wf.id);
    setForm({
      name: wf.name,
      description: wf.description,
      instructions: wf.instructions || "",
      ratio: wf.ratio || "",
      isDefault: wf.isDefault,
      // Le graphe n'est jamais renvoyé par la liste : vide = inchangé.
      graph: "",
    });
    setFormError("");
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError("");
  };

  const submitForm = async () => {
    if (!base || saving) return;
    setSaving(true);
    setFormError("");
    try {
      const body: Record<string, unknown> = {
        name: form.name,
        description: form.description,
        instructions: form.instructions,
        ratio: form.ratio,
        isDefault: form.isDefault,
      };
      // Le graphe n'est envoyé QUE s'il est fourni (création : obligatoire côté
      // serveur ; modification : vide = graphe actuel conservé).
      if (form.graph.trim() !== "" || editingId === null) body.workflow = form.graph;

      const res = await fetch(editingId ? `${base}/${encodeURIComponent(editingId)}` : base, {
        method: editingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok) {
        const message = resolveServerError(t, data, t("settings.images.workflows.saveError"));
        const missing: string[] = Array.isArray(data?.missing) ? data.missing : [];
        setFormError(
          missing.length > 0
            ? `${message} — ${t("settings.images.workflows.missingLabels", missing.join(", "))}`
            : message,
        );
        return;
      }
      closeForm();
      toast(t("settings.images.workflows.saved"), "success");
      await loadWorkflows();
    } catch {
      setFormError(t("settings.images.workflows.saveError"));
    } finally {
      setSaving(false);
    }
  };

  const removeWorkflow = async (wf: WorkflowSummary) => {
    if (!base) return;
    const confirmFn = (globalThis as any).confirm;
    if (typeof confirmFn === "function" && !confirmFn(t("settings.images.workflows.deleteConfirm", wf.name))) {
      return;
    }
    try {
      const res = await fetch(`${base}/${encodeURIComponent(wf.id)}`, { method: "DELETE" });
      const data: any = await res.json().catch(() => null);
      if (!res.ok) {
        setListError(resolveServerError(t, data, t("settings.images.workflows.deleteError")));
        return;
      }
      setListError("");
      toast(t("settings.images.workflows.deleted"), "success");
      if (editingId === wf.id) closeForm();
      await loadWorkflows();
    } catch {
      setListError(t("settings.images.workflows.deleteError"));
    }
  };

  const makeDefault = async (wf: WorkflowSummary) => {
    if (!base) return;
    try {
      const res = await fetch(`${base}/${encodeURIComponent(wf.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isDefault: true }),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok) {
        setListError(resolveServerError(t, data, t("settings.images.workflows.saveError")));
        return;
      }
      setListError("");
      await loadWorkflows();
    } catch {
      setListError(t("settings.images.workflows.saveError"));
    }
  };

  const inputClass =
    "w-full bg-hacker-bg border border-hacker-border text-hacker-text-bright text-xs px-3 py-1.5 rounded focus:border-hacker-accent outline-none";

  return (
    <div className="border border-hacker-border rounded p-3 mt-3" data-testid="workflows-section">
      <div className="mb-2">
        <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
          <span>🧩</span> {t("settings.images.workflows.title")}
        </div>
        <div className="text-[10px] text-hacker-text-dim mt-0.5">
          {t("settings.images.workflows.description")}
        </div>
      </div>

      {/* Aucun projet actif : rien à gérer (comme l'onglet Mémoire). */}
      {!projectId ? (
        <div
          className="text-[11px] text-hacker-text-dim italic border border-hacker-border/40 border-dashed rounded p-2"
          data-testid="workflows-no-project"
        >
          {t("settings.images.workflows.noProject")}
        </div>
      ) : (
        <div className="space-y-2">
          {/* Erreur de liste (chargement / suppression) */}
          {listError && (
            <div
              data-testid="workflows-error"
              className="text-xs px-3 py-1.5 rounded border border-hacker-error text-hacker-error bg-hacker-error/10"
            >
              {listError}
            </div>
          )}

          {/* En-tête : compteur + bouton d'ajout */}
          <div className="flex items-center justify-between gap-2">
            <div className="text-[10px] text-hacker-text-dim">
              {t("settings.images.workflows.count", String(workflows.length), String(limit))}
            </div>
            <button
              onClick={openCreate}
              data-testid="workflow-add"
              className="btn-hacker text-xs px-3 py-1.5"
            >
              + {t("settings.images.workflows.add")}
            </button>
          </div>

          {/* Liste vide */}
          {workflows.length === 0 && !formOpen && (
            <div
              className="text-[11px] text-hacker-text-dim italic"
              data-testid="workflows-empty"
            >
              {t("settings.images.workflows.empty")}
            </div>
          )}

          {/* Liste des workflows du projet */}
          {workflows.map((wf) => (
            <div
              key={wf.id}
              data-testid="workflow-item"
              className="border border-hacker-border rounded p-2 space-y-1"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
                    <span className="truncate">{wf.name}</span>
                    {wf.isDefault && (
                      <span
                        data-testid="workflow-default-badge"
                        className="text-[9px] border border-hacker-accent text-hacker-accent rounded px-1"
                      >
                        {t("settings.images.workflows.defaultBadge")}
                      </span>
                    )}
                    {wf.ratio && (
                      <span className="text-[9px] text-hacker-text-dim border border-hacker-border rounded px-1">
                        {wf.ratio}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-hacker-text-dim break-words">{wf.description}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {!wf.isDefault && (
                    <button
                      onClick={() => makeDefault(wf)}
                      data-testid="workflow-set-default"
                      className="btn-hacker text-[10px] px-2 py-1"
                    >
                      {t("settings.images.workflows.setDefault")}
                    </button>
                  )}
                  <button
                    onClick={() => openEdit(wf)}
                    data-testid="workflow-edit"
                    className="btn-hacker text-[10px] px-2 py-1"
                  >
                    {t("settings.images.workflows.edit")}
                  </button>
                  <button
                    onClick={() => removeWorkflow(wf)}
                    data-testid="workflow-delete"
                    className="btn-hacker text-[10px] px-2 py-1 text-hacker-error"
                  >
                    {t("settings.images.workflows.remove")}
                  </button>
                </div>
              </div>

              {/* Étiquettes trouvées / manquantes du graphe */}
              <div className="flex flex-wrap items-center gap-1" data-testid="workflow-labels">
                <span className="text-[10px] text-hacker-text-dim">
                  {t("settings.images.workflows.labelsTitle")} :
                </span>
                {ALL_LABELS.map((label) => {
                  const present = wf.found.includes(label);
                  const required = REQUIRED_LABELS.has(label);
                  return (
                    <span
                      key={label}
                      data-testid={`label-${label}`}
                      data-state={present ? "found" : "missing"}
                      title={required ? t("settings.images.workflows.labelRequired", label) : label}
                      className={`text-[9px] border rounded px-1 ${
                        present
                          ? "border-hacker-accent/60 text-hacker-accent"
                          : required
                            ? "border-hacker-error text-hacker-error"
                            : "border-hacker-border text-hacker-text-dim"
                      }`}
                    >
                      {label}
                    </span>
                  );
                })}
              </div>
              {wf.missing.length > 0 && (
                <div
                  data-testid="workflow-missing-labels"
                  className="text-[10px] text-hacker-text-dim"
                >
                  {t("settings.images.workflows.missingLabels", wf.missing.join(", "))}
                </div>
              )}
              <div className="text-[10px] text-hacker-text-dim">
                {t("settings.images.workflows.nodes", String(wf.nodes))}
              </div>
            </div>
          ))}

          {/* Formulaire d'ajout / de modification */}
          {formOpen && (
            <div
              data-testid="workflow-form"
              className="border border-hacker-accent/40 rounded p-2 space-y-2"
            >
              <div className="text-xs font-bold text-hacker-text-bright">
                {editingId
                  ? t("settings.images.workflows.editTitle", form.name)
                  : `+ ${t("settings.images.workflows.addTitle")}`}
              </div>

              {formError && (
                <div
                  data-testid="workflow-form-error"
                  className="text-xs px-3 py-1.5 rounded border border-hacker-error text-hacker-error bg-hacker-error/10"
                >
                  {formError}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2">
                <div className="flex-1">
                  <label className="text-hacker-text-dim text-xs block mb-1">
                    {t("settings.images.workflows.nameLabel")}
                  </label>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder={t("settings.images.workflows.namePlaceholder")}
                    data-testid="workflow-name"
                    className={inputClass}
                  />
                </div>
                <div className="w-full sm:w-32">
                  <label className="text-hacker-text-dim text-xs block mb-1">
                    {t("settings.images.workflows.ratioLabel")}
                  </label>
                  <input
                    type="text"
                    value={form.ratio}
                    onChange={(e) => setForm({ ...form, ratio: e.target.value })}
                    placeholder={t("settings.images.workflows.ratioPlaceholder")}
                    data-testid="workflow-ratio"
                    className={inputClass}
                  />
                </div>
              </div>

              <div>
                <label className="text-hacker-text-dim text-xs block mb-1">
                  {t("settings.images.workflows.descriptionLabel")}
                </label>
                <input
                  type="text"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder={t("settings.images.workflows.descriptionPlaceholder")}
                  data-testid="workflow-description"
                  className={inputClass}
                />
              </div>

              <div>
                <label className="text-hacker-text-dim text-xs block mb-1">
                  {t("settings.images.workflows.instructionsLabel")}
                </label>
                <textarea
                  value={form.instructions}
                  onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                  placeholder={t("settings.images.workflows.instructionsPlaceholder")}
                  data-testid="workflow-instructions"
                  rows={3}
                  className={inputClass}
                />
              </div>

              <div>
                <label className="text-hacker-text-dim text-xs block mb-1">
                  {t("settings.images.workflows.graphLabel")}
                </label>
                <textarea
                  value={form.graph}
                  onChange={(e) => setForm({ ...form, graph: e.target.value })}
                  placeholder={t("settings.images.workflows.graphPlaceholder")}
                  data-testid="workflow-graph"
                  rows={6}
                  className={`${inputClass} font-mono`}
                />
                {editingId && (
                  <div className="text-[10px] text-hacker-text-dim mt-0.5">
                    {t("settings.images.workflows.graphEditHint")}
                  </div>
                )}
                <div className="text-[10px] text-hacker-text-dim mt-0.5">
                  {t("settings.images.workflows.labelsRequiredHint")}
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-hacker-text-dim">
                <input
                  type="checkbox"
                  checked={form.isDefault}
                  onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
                  data-testid="workflow-default"
                />
                {t("settings.images.workflows.defaultLabel")}
              </label>

              <div className="flex items-center gap-2">
                <button
                  onClick={submitForm}
                  disabled={saving}
                  data-testid="workflow-submit"
                  className="btn-hacker text-xs px-4 py-1.5 disabled:opacity-50"
                >
                  {saving
                    ? t("settings.images.workflows.saving")
                    : editingId
                      ? t("settings.images.workflows.save")
                      : t("settings.images.workflows.create")}
                </button>
                <button
                  onClick={closeForm}
                  data-testid="workflow-cancel"
                  className="btn-hacker text-xs px-4 py-1.5"
                >
                  {t("settings.images.workflows.cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default ImagesWorkflowsSection;
