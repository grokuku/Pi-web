/**
 * tool-core.ts — LOGIQUE des 2 outils du modèle pour la génération d'images (lot 5).
 *
 * `generer_image` et `consulter_workflow` sont exposés par l'extension
 * `extensions/image-generation/index.ts` (l'extension n'est pas importable par
 * les tests backend : elle dépend du SDK Pi). La LOGIQUE vit donc ici, pure et
 * testable, avec des dépendances INJECTABLES (store des workflows + générateur) :
 * les tests passent un faux générateur, aucun appel réseau.
 *
 * Contrats :
 *  - `generer_image` : choisit le workflow (`chooseWorkflow` — jamais au hasard),
 *    appelle `generateImage` (qui écrit le PNG DANS le projet), et rend un texte
 *    COURT et utile : chemin RELATIF, dimensions RÉELLES, workflow, durée, seed.
 *    Un refus de sélection rend la LISTE des workflows disponibles (le modèle
 *    peut corriger). Un échec de génération rend un texte court avec le `code`
 *    stable, SANS pile d'appel, SANS la clé d'API, SANS l'URL du serveur.
 *  - `consulter_workflow` : rend nom, description, CONSIGNES, format/ratio et
 *    « par défaut » d'un workflow — ou la liste nom + description si aucun nom
 *    n'est donné. Le GRAPHE n'est jamais rendu.
 *
 * ⚠️ Les textes rendus au modèle sont en ANGLAIS (cohérence des prompts Pi-Web)
 * et les `code` entre crochets sont STABLES (diagnostic, pas d'API HTTP ici).
 */

import { getWorkflow, listWorkflows, listWorkflowCandidates } from "./workflows.js";
import type { ImagesWorkflowEntry, ImagesWorkflowSummary } from "./workflows.js";
import {
  chooseWorkflow,
  formatCandidateList,
  type WorkflowCandidate,
  type WorkflowSelectionFailure,
} from "./selection.js";
import { generateImage, type GenerateImageInput, type GeneratedImage } from "./generator.js";
import { DEFAULT_IMAGES_TIMEOUT_MS, getImagesConfig } from "./config.js";
import { acquireStreamWait } from "../pi/stream-wait.js";

/** Noms des 2 outils (source unique côté extension ET côté rôles). */
export const GENERATE_IMAGE_TOOL_NAME = "generer_image";
export const CONSULT_WORKFLOW_TOOL_NAME = "consulter_workflow";

/** Longueur max d'un texte de résultat d'outil (le prompt reste économe). */
const MAX_TOOL_TEXT_CHARS = 2_000;

// ── Dépendances injectables ────────────────────────────────────────────────

export interface ImagesToolDeps {
  /** Candidats du projet (nom + description, jamais les consignes). */
  candidates?: (projectId: string) => WorkflowCandidate[];
  /** Résumés des workflows du projet (sans le graphe). */
  summaries?: (projectId: string) => ImagesWorkflowSummary[];
  /** Workflow complet (graphe + étiquettes) ou `null`. */
  workflow?: (projectId: string, workflowId: string) => ImagesWorkflowEntry | null;
  /** Générateur (doublé dans les tests). Défaut : `generateImage`. */
  generate?: (input: GenerateImageInput) => Promise<GeneratedImage>;
  /** Secrets à masquer dans les textes d'erreur (clé d'API). */
  secrets?: string[];
  /**
   * Plafond (ms) de l'ATTENTE LÉGITIME déclarée au détecteur de silence pendant
   * la génération. Défaut : `timeoutMs` de la config images (900 000 ms).
   * Au-delà, la pause expire et le détecteur coupe le run (jamais d'attente
   * infinie).
   */
  waitCeilingMs?: () => number;
}

interface ResolvedDeps {
  candidates: (projectId: string) => WorkflowCandidate[];
  summaries: (projectId: string) => ImagesWorkflowSummary[];
  workflow: (projectId: string, workflowId: string) => ImagesWorkflowEntry | null;
  generate: (input: GenerateImageInput) => Promise<GeneratedImage>;
  secrets: string[];
  waitCeilingMs: () => number;
}

/** Plafond d'attente lu au RUNTIME (config modifiable à chaud), jamais d'exception. */
function defaultWaitCeilingMs(): number {
  try {
    const value = getImagesConfig().timeoutMs;
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : DEFAULT_IMAGES_TIMEOUT_MS;
  } catch {
    return DEFAULT_IMAGES_TIMEOUT_MS;
  }
}

function resolveDeps(deps: ImagesToolDeps | undefined): ResolvedDeps {
  return {
    candidates: deps?.candidates ?? listWorkflowCandidates,
    summaries: deps?.summaries ?? listWorkflows,
    workflow: deps?.workflow ?? getWorkflow,
    generate: deps?.generate ?? ((input) => generateImage(input)),
    secrets: deps?.secrets ?? [],
    waitCeilingMs: deps?.waitCeilingMs ?? defaultWaitCeilingMs,
  };
}

// ── Résultat d'outil ────────────────────────────────────────────────────────

/** Image produite : ce que l'appelant (extension) injecte dans le fil. */
export interface ToolImageRef {
  /** Chemin RELATIF à la racine du projet (séparateurs « / »). */
  path: string;
  /** URL d'aperçu (route /api/preview/:projectId/*path) — le FICHIER, pas une copie. */
  url: string;
  /** Nom du fichier (base). */
  name: string;
  /** Dimensions réelles (absentes si l'en-tête PNG est illisible). */
  width?: number;
  height?: number;
  /** Taille du fichier écrit (octets). */
  bytes: number;
  workflowName: string;
}

export interface ToolOutcome {
  ok: boolean;
  /** Texte rendu au modèle (court, anglais). */
  text: string;
  /** Renseigné quand `ok` : l'image à afficher dans le fil. */
  image?: ToolImageRef;
}

// ── Aides ───────────────────────────────────────────────────────────────────

/** Tronque un texte sans casser une paire de substitution. */
function cutText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end - 1)}…`;
}

/** Durée lisible (« 42 s », « 3.4 min ») — jamais « 900000 ms ». */
export function readableDuration(ms: number): string {
  const value = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  if (value < 1_000) return `${value} ms`;
  if (value < 60_000) return `${Math.round(value / 1_000)} s`;
  return `${Math.round((value / 60_000) * 10) / 10} min`;
}

/**
 * Retire d'un texte ce qui ne doit JAMAIS atteindre le modèle : la clé d'API
 * (même partielle : on masque toute occurrence des secrets fournis) et les URL
 * de serveur (`http(s)://…`), qui pointent vers un service interne.
 */
export function redactSensitive(text: string, secrets: readonly string[] = []): string {
  let out = String(text ?? "");
  for (const secret of secrets) {
    const value = typeof secret === "string" ? secret.trim() : "";
    if (value.length >= 4) out = out.split(value).join("[hidden]");
  }
  return out.replace(/https?:\/\/[^\s),]+/gi, "[server]");
}

/** Code lisible d'une erreur (chaîne stable du module émetteur), sinon `null`. */
function codeOf(error: unknown): string | null {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" && code !== "" ? code : null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** URL d'aperçu d'un fichier du projet (chemin encodé segment par segment). */
export function previewUrlFor(projectId: string, relativePath: string): string {
  const encoded = String(relativePath ?? "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/api/preview/${encodeURIComponent(projectId)}/${encoded}`;
}

/** Bloc « workflows disponibles » (nom + description, borné, sans consignes). */
function availableListText(candidates: readonly WorkflowCandidate[]): string {
  const lines = formatCandidateList(candidates);
  if (lines.length === 0) return "No image workflow is configured for this project.";
  return `Available workflows in this project:\n${lines.join("\n")}`;
}

/** Pourquoi la sélection a échoué → code stable + phrase actionnable. */
function selectionFailure(failure: WorkflowSelectionFailure, requested?: string): { code: string; text: string } {
  switch (failure) {
    case "none":
      return {
        code: "IMAGES_WORKFLOW_NONE",
        text: "this project has no image workflow yet. Ask the user to add one in Settings → Images (Workflows).",
      };
    case "explicit-not-found":
      return {
        code: "IMAGES_WORKFLOW_EXPLICIT_NOT_FOUND",
        text: `workflow "${cutText(requested ?? "", 60)}" does not exist in this project. Pick a name from the list below and pass it as \`workflow\`.`,
      };
    case "no-default":
    default:
      return {
        code: "IMAGES_WORKFLOW_NO_DEFAULT",
        text: "no workflow matched the scene and none is marked as the project default. Pick a name from the list below and pass it as `workflow`.",
      };
  }
}

// ── consulter_workflow ──────────────────────────────────────────────────────

export interface ConsultWorkflowRequest {
  projectId: string;
  /** Nom (ou id) du workflow à détailler ; absent → liste des workflows. */
  workflow?: string;
}

/**
 * Rend la liste des workflows (nom + description) ou, si un nom est donné, le
 * détail : nom, description, consignes, format/ratio, « par défaut ».
 * Le GRAPHE ComfyUI n'est jamais rendu (inutile au modèle, volumineux).
 */
export function runConsulterWorkflow(
  request: ConsultWorkflowRequest,
  deps?: ImagesToolDeps,
): ToolOutcome {
  const resolved = resolveDeps(deps);
  const projectId = request.projectId;
  const requested = typeof request.workflow === "string" ? request.workflow.trim() : "";

  let candidates: WorkflowCandidate[];
  try {
    candidates = resolved.candidates(projectId);
  } catch (error) {
    return {
      ok: false,
      text: `Workflow details unavailable${codeOf(error) ? ` [${codeOf(error)}]` : ""}: ${cutText(
        redactSensitive(messageOf(error), resolved.secrets),
        300,
      )}`,
    };
  }

  if (!requested) {
    if (candidates.length === 0) {
      return {
        ok: true,
        text: "No image workflow is configured for this project. Ask the user to add one in Settings → Images (Workflows).",
      };
    }
    return {
      ok: true,
      text: cutText(
        `${availableListText(candidates)}\nPass a name to consulter_workflow for its instructions, or pass it as \`workflow\` to generer_image.`,
        MAX_TOOL_TEXT_CHARS,
      ),
    };
  }

  const selection = chooseWorkflow(candidates, { name: requested });
  if (!selection.ok) {
    const failure = selectionFailure(selection.reason, selection.requested);
    return {
      ok: false,
      text: cutText(
        `No workflow to describe [${failure.code}]: ${failure.text}\n${availableListText(candidates)}`,
        MAX_TOOL_TEXT_CHARS,
      ),
    };
  }

  const entry = resolved.workflow(projectId, selection.choice.id);
  if (!entry) {
    // Le candidat existait mais l'entrée complète a disparu entre-temps.
    return {
      ok: false,
      text: cutText(
        `No workflow to describe [IMAGES_WORKFLOW_EXPLICIT_NOT_FOUND]: workflow "${cutText(
          selection.choice.name,
          60,
        )}" is no longer available.\n${availableListText(candidates)}`,
        MAX_TOOL_TEXT_CHARS,
      ),
    };
  }

  const lines: string[] = [];
  lines.push(`Workflow: ${entry.name}`);
  lines.push(`Description: ${entry.description || "(none)"}`);
  lines.push(`Default: ${entry.isDefault ? "yes" : "no"}`);
  lines.push(
    entry.ratio
      ? `Format: ${entry.ratio} (used when you do not pass \`format\`)`
      : "Format: not fixed by this workflow (1024x1024 unless you pass `format`)",
  );
  lines.push(
    entry.instructions
      ? `Instructions (how to write the scene for this workflow):\n${entry.instructions}`
      : "Instructions: none — describe the scene plainly.",
  );
  lines.push(`Call generer_image with workflow "${entry.name}" to use this workflow.`);

  return { ok: true, text: cutText(lines.join("\n"), MAX_TOOL_TEXT_CHARS) };
}

// ── generer_image ───────────────────────────────────────────────────────────

export interface GenerateImageToolRequest {
  projectId: string;
  /** Racine (cwd) du projet : l'image est écrite SOUS ce dossier. */
  projectRoot: string;
  /** La scène = le prompt de l'image. */
  scene: string;
  /** Format/ratio demandé (« 16:9 »…). Absent → ratio du workflow, sinon 1024×1024. */
  format?: string;
  /** Nom explicite du workflow (facultatif : sélection automatique sinon). */
  workflow?: string;
  signal?: AbortSignal;
}

/** Raison lisible du choix de workflow. */
function reasonLabel(reason: "explicit" | "proximity" | "default"): string {
  if (reason === "explicit") return "named explicitly";
  if (reason === "proximity") return "closest match";
  return "project default";
}

/**
 * Choisit un workflow, génère l'image (écrite DANS le projet) et rend un texte
 * court + la référence d'image à afficher dans le fil.
 *
 * Ne lève jamais : toute erreur devient un texte court (code stable, sans pile
 * ni secret) pour que le modèle puisse corriger seul.
 */
export async function runGenererImage(
  request: GenerateImageToolRequest,
  deps?: ImagesToolDeps,
): Promise<ToolOutcome> {
  const resolved = resolveDeps(deps);
  const projectId = request.projectId;

  let candidates: WorkflowCandidate[];
  try {
    candidates = resolved.candidates(projectId);
  } catch (error) {
    return {
      ok: false,
      text: `Image not generated${codeOf(error) ? ` [${codeOf(error)}]` : ""}: ${cutText(
        redactSensitive(messageOf(error), resolved.secrets),
        300,
      )}`,
    };
  }

  // ① Choix du workflow : nom explicite → proximité (la scène sert d'intention)
  //    → défaut du projet → REFUS (jamais un choix au hasard).
  const selection = chooseWorkflow(candidates, {
    ...(request.workflow !== undefined ? { name: request.workflow } : {}),
    intent: request.scene,
  });
  if (!selection.ok) {
    const failure = selectionFailure(selection.reason, selection.requested);
    return {
      ok: false,
      text: cutText(
        `Image not generated [${failure.code}]: ${failure.text}\n${availableListText(candidates)}`,
        MAX_TOOL_TEXT_CHARS,
      ),
    };
  }

  const entry = resolved.workflow(projectId, selection.choice.id);
  if (!entry) {
    return {
      ok: false,
      text: cutText(
        `Image not generated [IMAGES_WORKFLOW_EXPLICIT_NOT_FOUND]: workflow "${cutText(
          selection.choice.name,
          60,
        )}" disappeared before generation.\n${availableListText(candidates)}`,
        MAX_TOOL_TEXT_CHARS,
      ),
    };
  }

  // ② Génération : le PNG est écrit DANS le projet (aucune copie ailleurs).
  //    Le ratio du workflow s'applique si le modèle n'en demande pas.
  const ratio =
    typeof request.format === "string" && request.format.trim() !== ""
      ? request.format.trim()
      : entry.ratio;
  let produced: GeneratedImage;
  // ② bis — LOT 6 : la génération ComfyUI peut durer des minutes SANS émettre
  //    le moindre événement : sans canal, le détecteur de silence couperait le
  //    run à 15 min. On DÉCLARE l'attente légitime (registre partagé, clé =
  //    projectId) et on la LIBÈRE TOUJOURS ensuite — succès, erreur ou annulation.
  let waitCeiling: number;
  try {
    waitCeiling = resolved.waitCeilingMs();
  } catch {
    waitCeiling = DEFAULT_IMAGES_TIMEOUT_MS;
  }
  const releaseWait = acquireStreamWait(projectId, {
    maxMs: waitCeiling,
    label: GENERATE_IMAGE_TOOL_NAME,
  });
  try {
    produced = await resolved.generate({
      projectId,
      projectRoot: request.projectRoot,
      workflow: entry,
      prompt: request.scene,
      ...(ratio ? { ratio } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    });
  } catch (error) {
    const code = codeOf(error);
    const detail = cutText(redactSensitive(messageOf(error), resolved.secrets), 400);
    return {
      ok: false,
      text: `Image not generated${code ? ` [${code}]` : ""}: ${detail}`,
    };
  } finally {
    // Toujours appelé (idempotent) : la pause ne survit JAMAIS à l'appel.
    releaseWait();
  }

  // ③ Texte de résultat : court, factuel, avec les dimensions RÉELLES.
  const dimensions =
    typeof produced.width === "number" && typeof produced.height === "number"
      ? `${produced.width}x${produced.height}`
      : "unknown size";
  const lines: string[] = [];
  lines.push(`Image generated in the project: ${produced.path}`);
  lines.push(`Workflow: ${produced.workflowName} (${reasonLabel(selection.choice.reason)})`);
  lines.push(`Size: ${dimensions} · ${readableDuration(produced.durationMs)}${typeof produced.seed === "number" ? ` · seed ${produced.seed}` : ""}`);
  lines.push(
    "The file is stored in the project (git-versioned, not copied) and is already displayed in the chat thread.",
  );

  const name = produced.path.split("/").pop() || produced.path;
  return {
    ok: true,
    text: cutText(lines.join("\n"), MAX_TOOL_TEXT_CHARS),
    image: {
      path: produced.path,
      url: previewUrlFor(projectId, produced.path),
      name,
      ...(typeof produced.width === "number" ? { width: produced.width } : {}),
      ...(typeof produced.height === "number" ? { height: produced.height } : {}),
      bytes: produced.bytes,
      workflowName: produced.workflowName,
    },
  };
}
