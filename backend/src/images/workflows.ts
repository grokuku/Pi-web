/**
 * workflows.ts — Workflows ComfyUI **par projet** du générateur d'images de Pi-Web.
 *
 * Persistance : `.data/images/projects/<projectId>/workflows.json` (hors du
 * dépôt du projet : les workflows sont des RÉGLAGES, pas du contenu versionné).
 * Un fichier par projet ⇒ l'isolation entre projets est STRUCTURELLE (le
 * workflow du projet A n'est jamais lu pour le projet B).
 *
 * Forme d'un workflow :
 *   id · name (nom d'usage) · description (≤ 200 car., sert au choix) ·
 *   instructions (≤ 8 000 car., lues par le modèle à la demande) · isDefault ·
 *   ratio? (« 16:9 »…) · le GRAPHE ComfyUI au format API (JSON ≤ 2 Mo).
 *
 * Plafonds : 20 workflows par projet, 2 Mo par graphe, 200 car. de description,
 * 8 000 car. de consignes, 8 Mo pour le fichier complet.
 *
 * ⚠️ ÉTIQUETTES `PIWEB_*` (convention PROPRE à Pi-Web, ≠ celles de Yuki) :
 *   PIWEB_PROMPT    (OBLIGATOIRE) prompt positif
 *   PIWEB_NEGATIVE  (facultatif)  prompt négatif
 *   PIWEB_WIDTH     (facultatif)  largeur
 *   PIWEB_HEIGHT    (facultatif)  hauteur
 *   PIWEB_SEED      (facultatif)  graine
 *   PIWEB_MODEL     (facultatif)  modèle / checkpoint
 *   PIWEB_OUTPUT    (OBLIGATOIRE) nœud qui enregistre l'image finale
 *
 * Comme chez Yuki (`src/comfy/validate.ts`), les nœuds sont retrouvés **par leur
 * TITRE** (`_meta.title`), jamais par leur numéro (les identifiants changent dès
 * qu'on retouche le graphe) et la casse compte. Les étiquettes sont
 * RE-VÉRIFIÉES à l'enregistrement : un graphe importé puis modifié à la main ne
 * peut pas passer pour valide. Un refus LISTE les étiquettes manquantes.
 *
 * Les messages d'erreur sont en ANGLAIS et portent un `code` stable (doctrine
 * docs/api-errors.md). Le graphe n'est JAMAIS renvoyé par la liste (résumé).
 *
 * ⚠️ Fichier illisible / corrompu : on LÈVE (503 `IMAGES_WORKFLOWS_STORAGE_CORRUPT`)
 * au lieu de repartir d'une liste vide — repartir de vide écraserait des graphes
 * peut-être récupérables.
 */

import { existsSync, mkdirSync, readFileSync } from "fs";
import { randomBytes } from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import { writeFileAtomicSync } from "../utils/atomic-store.js";
import { logger } from "../utils/logger.js";
import type { WorkflowCandidate } from "./selection.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Même convention que config.ts : <racine projet>/.data (dev tsx comme prod node).
const DATA_DIR = path.join(__dirname, "..", "..", "..", ".data");
/** Racine des workflows par projet : `.data/images/projects/<projectId>/`. */
export const IMAGES_WORKFLOWS_ROOT = path.join(DATA_DIR, "images", "projects");

/** Version de schéma du fichier des workflows. */
export const IMAGES_WORKFLOWS_SCHEMA_VERSION = 1;
/** Nombre maximal de workflows PAR PROJET. */
export const MAX_IMAGES_WORKFLOWS = 20;
/** Taille maximale d'UN graphe sérialisé (octets). */
export const MAX_IMAGES_WORKFLOW_BYTES = 2 * 1024 * 1024;
/** Taille maximale du fichier complet d'un projet (garde-fou de volume). */
export const MAX_IMAGES_WORKFLOWS_FILE_BYTES = 8 * 1024 * 1024;
/** Longueur maximale de la description courte (sert au choix). */
export const MAX_IMAGES_DESCRIPTION_CHARS = 200;
/** Longueur maximale des consignes (lues par le modèle à la demande). */
export const MAX_IMAGES_INSTRUCTIONS_CHARS = 8_000;
/** Longueur maximale du nom d'usage. */
export const MAX_IMAGES_WORKFLOW_NAME_CHARS = 60;
/** Forme d'un ratio accepté (`16:9`, `1:1`, `1024:1024`…). */
const RATIO_PATTERN = /^[0-9]{1,5}:[0-9]{1,5}$/;
/** Un identifiant de projet ne doit jamais permettre de sortir de son dossier. */
const PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

// ── Étiquettes du graphe ────────────────────────────────────────────────────

/** Étiquettes reconnues, dans l'ordre d'affichage. */
export const PIWEB_NODE_LABELS = [
  "PIWEB_PROMPT",
  "PIWEB_NEGATIVE",
  "PIWEB_WIDTH",
  "PIWEB_HEIGHT",
  "PIWEB_SEED",
  "PIWEB_MODEL",
  "PIWEB_OUTPUT",
] as const;

export type PiwebNodeLabel = (typeof PIWEB_NODE_LABELS)[number];

/** Étiquettes OBLIGATOIRES : le prompt à écrire ET le nœud qui enregistre l'image. */
export const PIWEB_REQUIRED_LABELS: readonly PiwebNodeLabel[] = ["PIWEB_PROMPT", "PIWEB_OUTPUT"];

/** Nœud retenu pour une étiquette : identifiant, type et champ d'accueil. */
export interface WorkflowNodeRef {
  nodeId: string;
  classType: string;
  /** Champ d'entrée réellement écrit (`text`, `seed`, `width`…). Absent pour `PIWEB_OUTPUT` (nœud lu). */
  field?: string;
}

export type WorkflowLabels = Partial<Record<PiwebNodeLabel, WorkflowNodeRef>>;

// ── Erreurs typées ──────────────────────────────────────────────────────────

export type ImagesWorkflowErrorCode =
  | "IMAGES_PROJECT_INVALID"
  | "IMAGES_WORKFLOW_NOT_FOUND"
  | "IMAGES_WORKFLOW_INVALID"
  | "IMAGES_WORKFLOW_FORMAT_UNSUPPORTED"
  | "IMAGES_WORKFLOW_LABEL_DUPLICATE"
  | "IMAGES_WORKFLOW_LABEL_UNSUPPORTED"
  | "IMAGES_WORKFLOW_LABELS_MISSING"
  | "IMAGES_WORKFLOW_NAME_INVALID"
  | "IMAGES_WORKFLOW_NAME_DUPLICATE"
  | "IMAGES_WORKFLOW_DESCRIPTION_INVALID"
  | "IMAGES_WORKFLOW_DESCRIPTION_TOO_LONG"
  | "IMAGES_WORKFLOW_INSTRUCTIONS_INVALID"
  | "IMAGES_WORKFLOW_INSTRUCTIONS_TOO_LONG"
  | "IMAGES_WORKFLOW_RATIO_INVALID"
  | "IMAGES_WORKFLOW_TOO_LARGE"
  | "IMAGES_WORKFLOW_LIMIT_REACHED"
  | "IMAGES_WORKFLOWS_STORAGE_CORRUPT"
  | "IMAGES_WORKFLOWS_STORAGE_FAILED";

/** Refus explicite (texte ANGLAIS + code stable, + étiquettes pour l'interface). */
export class ImagesWorkflowError extends Error {
  override readonly name = "ImagesWorkflowError";
  readonly httpStatus: number;
  readonly found: PiwebNodeLabel[];
  readonly missing: PiwebNodeLabel[];

  constructor(
    readonly code: ImagesWorkflowErrorCode,
    message: string,
    opts: { httpStatus?: number; found?: PiwebNodeLabel[]; missing?: PiwebNodeLabel[] } = {},
  ) {
    super(message);
    this.httpStatus = opts.httpStatus ?? 400;
    this.found = opts.found ?? [];
    this.missing = opts.missing ?? [];
  }
}

// ── Validation du graphe (format API + étiquettes) ──────────────────────────

type NodeMap = Record<string, unknown>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Déballe une enveloppe `{ prompt: {…} }` ; renvoie le graphe tel quel sinon. */
function unwrapWorkflow(raw: unknown): NodeMap | null {
  if (!isPlainObject(raw)) return null;
  const prompt = raw.prompt;
  if (isPlainObject(prompt) && !("class_type" in raw)) return prompt;
  return raw;
}

/** Ordre STABLE des nœuds : numérique quand possible, sinon lexical. */
function sortedNodeIds(nodes: NodeMap): string[] {
  return Object.keys(nodes).sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    if (Number.isFinite(na)) return -1;
    if (Number.isFinite(nb)) return 1;
    return a.localeCompare(b);
  });
}

/** Titre déclaré par le nœud (`_meta.title`), chaîne vide s'il est absent. */
function nodeTitle(node: Record<string, unknown>): string {
  const meta = node._meta;
  if (!isPlainObject(meta)) return "";
  const title = meta.title;
  return typeof title === "string" ? title.trim() : "";
}

/** Champ TEXTE d'un nœud : noms préférés d'abord, puis le 1er champ texte. */
function pickTextField(inputs: Record<string, unknown>, preferred: readonly string[]): string | undefined {
  for (const name of preferred) {
    if (typeof inputs[name] === "string") return name;
  }
  for (const [name, value] of Object.entries(inputs)) {
    if (typeof value === "string") return name;
  }
  return undefined;
}

/** Champ ENTIER d'un nœud : noms préférés d'abord, puis le 1er champ entier. */
function pickIntField(inputs: Record<string, unknown>, preferred: readonly string[]): string | undefined {
  for (const name of preferred) {
    const value = inputs[name];
    if (typeof value === "number" && Number.isInteger(value)) return name;
  }
  for (const name of preferred) {
    const value = inputs[name];
    if (typeof value === "number" && Number.isFinite(value)) return name;
  }
  for (const [name, value] of Object.entries(inputs)) {
    if (typeof value === "number" && Number.isInteger(value)) return name;
  }
  return undefined;
}

/** Ce que l'on attend d'un champ (message d'import, en anglais). */
function describeExpectedField(label: PiwebNodeLabel): string {
  switch (label) {
    case "PIWEB_PROMPT":
    case "PIWEB_NEGATIVE":
      return 'a text field ("text" or "prompt")';
    case "PIWEB_MODEL":
      return 'a text field ("ckpt_name", "model" or "model_name")';
    case "PIWEB_SEED":
      return 'an integer field ("seed" or "noise_seed")';
    case "PIWEB_WIDTH":
      return 'an integer field ("width")';
    case "PIWEB_HEIGHT":
      return 'an integer field ("height")';
    case "PIWEB_OUTPUT":
      return "a node producing an image (no field to write)";
  }
}

/** Résout le champ d'accueil d'une étiquette : `null` = aucun champ attendu. */
function resolveField(label: PiwebNodeLabel, inputs: Record<string, unknown>): string | null | undefined {
  switch (label) {
    case "PIWEB_PROMPT":
    case "PIWEB_NEGATIVE":
      return pickTextField(inputs, ["text", "prompt"]);
    case "PIWEB_MODEL":
      return pickTextField(inputs, ["ckpt_name", "model", "model_name", "unet_name", "lora_name"]);
    case "PIWEB_SEED":
      return pickIntField(inputs, ["seed", "noise_seed"]);
    case "PIWEB_WIDTH":
      return pickIntField(inputs, ["width"]);
    case "PIWEB_HEIGHT":
      return pickIntField(inputs, ["height"]);
    case "PIWEB_OUTPUT":
      return null;
  }
}

export interface WorkflowCheckOk {
  ok: true;
  /** Graphe au format API, prêt à être envoyé (`prompt` du POST /prompt). */
  workflow: Record<string, unknown>;
  labels: WorkflowLabels;
  found: PiwebNodeLabel[];
  missing: PiwebNodeLabel[];
  nodes: number;
}

export interface WorkflowCheckKo {
  ok: false;
  code: ImagesWorkflowErrorCode;
  message: string;
  labels: WorkflowLabels;
  found: PiwebNodeLabel[];
  missing: PiwebNodeLabel[];
  nodes: number;
}

export type WorkflowCheck = WorkflowCheckOk | WorkflowCheckKo;

/**
 * Valide un graphe au format API et résout les étiquettes `PIWEB_*`.
 *
 * Règles :
 *  - objet racine (une enveloppe `{ prompt }` est acceptée) ;
 *  - chaque nœud : `{ class_type: string, inputs: objet }` ;
 *  - un titre d'étiquette = UN SEUL nœud (doublon ambigu ⇒ refus) ;
 *  - `PIWEB_PROMPT` ET `PIWEB_OUTPUT` sont OBLIGATOIRES ;
 *  - les autres étiquettes sont FACULTATIVES ; si présentes, leur champ doit
 *    être résoluble (sinon refus explicite plutôt qu'une écriture au hasard) ;
 *  - `PIWEB_OUTPUT` ne demande aucun champ : elle désigne le nœud de sortie.
 */
export function validateApiWorkflow(raw: unknown): WorkflowCheck {
  const emptyLabels: WorkflowLabels = {};
  const nodes = unwrapWorkflow(raw);
  if (!nodes) {
    return {
      ok: false,
      code: "IMAGES_WORKFLOW_INVALID",
      message:
        "A JSON object is expected: the ComfyUI workflow in API format (one entry per node).",
      labels: emptyLabels,
      found: [],
      missing: [...PIWEB_NODE_LABELS],
      nodes: 0,
    };
  }

  // Format INTERFACE (celui de l'éditeur) : `nodes` (tableau) + `links`.
  if (Array.isArray((nodes as NodeMap).nodes) || Array.isArray((nodes as NodeMap).links)) {
    return {
      ok: false,
      code: "IMAGES_WORKFLOW_FORMAT_UNSUPPORTED",
      message:
        'This file is an INTERFACE workflow ("nodes"/"links"), not an API-format workflow. ' +
        'In ComfyUI, use "Save (API Format)" and paste that file instead.',
      labels: emptyLabels,
      found: [],
      missing: [...PIWEB_NODE_LABELS],
      nodes: 0,
    };
  }

  const ids = sortedNodeIds(nodes);
  if (ids.length === 0) {
    return {
      ok: false,
      code: "IMAGES_WORKFLOW_INVALID",
      message: "The workflow is EMPTY: no node.",
      labels: emptyLabels,
      found: [],
      missing: [...PIWEB_NODE_LABELS],
      nodes: 0,
    };
  }

  // 1) Forme de chaque nœud (refus net avant toute analyse d'étiquette).
  const problems: string[] = [];
  for (const id of ids) {
    const node = nodes[id];
    if (!isPlainObject(node)) {
      problems.push(`node ${id}: an object is expected.`);
      continue;
    }
    const classType = node.class_type;
    if (typeof classType !== "string" || classType.trim() === "") {
      problems.push(`node ${id}: "class_type" (text) is missing.`);
      continue;
    }
    if (!isPlainObject(node.inputs)) {
      problems.push(`node ${id} (${classType}): "inputs" (object) is missing.`);
    }
  }
  if (problems.length > 0) {
    return {
      ok: false,
      code: "IMAGES_WORKFLOW_INVALID",
      message:
        "This JSON is not a ComfyUI workflow in API format: " +
        problems.slice(0, 3).join(" ") +
        (problems.length > 3 ? ` (${problems.length - 3} more problem(s).)` : ""),
      labels: emptyLabels,
      found: [],
      missing: [...PIWEB_NODE_LABELS],
      nodes: ids.length,
    };
  }

  // 2) Présence de chaque étiquette, PAR TITRE (bilan complet d'abord).
  const matchingByLabel = new Map<PiwebNodeLabel, string[]>();
  const found: PiwebNodeLabel[] = [];
  const missing: PiwebNodeLabel[] = [];
  for (const label of PIWEB_NODE_LABELS) {
    const matching = ids.filter((id) => nodeTitle(nodes[id] as Record<string, unknown>) === label);
    matchingByLabel.set(label, matching);
    if (matching.length === 0) missing.push(label);
    else found.push(label);
  }

  // 3) Doublons (un titre d'étiquette doit désigner UN SEUL nœud).
  for (const label of PIWEB_NODE_LABELS) {
    const matching = matchingByLabel.get(label) ?? [];
    if (matching.length > 1) {
      return {
        ok: false,
        code: "IMAGES_WORKFLOW_LABEL_DUPLICATE",
        message:
          `The title "${label}" is carried by ${matching.length} nodes ` +
          `(${matching.join(", ")}). A label title must designate exactly ONE node: rename the others.`,
        labels: emptyLabels,
        found,
        missing,
        nodes: ids.length,
      };
    }
  }

  // 4) Champ d'accueil de chaque étiquette présente.
  const labels: WorkflowLabels = {};
  for (const label of found) {
    const id = (matchingByLabel.get(label) ?? [])[0] as string;
    const node = nodes[id] as Record<string, unknown>;
    const classType = String(node.class_type);
    const inputs = node.inputs as Record<string, unknown>;
    const field = resolveField(label, inputs);
    if (field === null) {
      labels[label] = { nodeId: id, classType };
      continue;
    }
    if (!field) {
      return {
        ok: false,
        code: "IMAGES_WORKFLOW_LABEL_UNSUPPORTED",
        message:
          `The node "${label}" (${classType}, id ${id}) has no writable field for this label ` +
          `(${describeExpectedField(label)}). Put the label on the node that CARRIES the value.`,
        labels,
        found,
        missing,
        nodes: ids.length,
      };
    }
    labels[label] = { nodeId: id, classType, field };
  }

  // 5) Étiquettes obligatoires : le refus LISTE celles qui manquent.
  const missingRequired = PIWEB_REQUIRED_LABELS.filter((label) => !labels[label]);
  if (missingRequired.length > 0) {
    const foundText = found.length > 0 ? ` (found: ${found.join(", ")})` : "";
    return {
      ok: false,
      code: "IMAGES_WORKFLOW_LABELS_MISSING",
      message:
        `Missing required workflow label(s): ${missingRequired.join(", ")}${foundText}. ` +
        "In ComfyUI, set the node TITLE (_meta.title) to the exact label " +
        `(for example ${PIWEB_REQUIRED_LABELS.join(" and ")}).`,
      labels,
      found,
      missing,
      nodes: ids.length,
    };
  }

  return { ok: true, workflow: nodes, labels, found, missing, nodes: ids.length };
}

// ── Normalisation des champs ────────────────────────────────────────────────

/** Nom d'usage : texte libre, espaces normalisés, borné. */
export function normalizeWorkflowName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_NAME_INVALID",
      "The workflow name must be text.",
    );
  }
  const name = raw.trim().replace(/\s+/g, " ");
  if (name === "") {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_NAME_INVALID",
      "The workflow name is required.",
    );
  }
  if (name.length > MAX_IMAGES_WORKFLOW_NAME_CHARS) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_NAME_INVALID",
      `The workflow name is too long (${name.length} characters, maximum ${MAX_IMAGES_WORKFLOW_NAME_CHARS}).`,
    );
  }
  return name;
}

/** Clé de comparaison d'un nom (casse, accents et espaces neutralisés). */
export function workflowNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Description courte (obligatoire : elle sert au choix du workflow). */
export function normalizeWorkflowDescription(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_DESCRIPTION_INVALID",
      "The workflow description must be text.",
    );
  }
  const description = raw.trim().replace(/\s+/g, " ");
  if (description === "") {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_DESCRIPTION_INVALID",
      "The workflow description is REQUIRED: it is what allows picking this workflow by keywords " +
        '(for example "Logo — flat vector mark on a plain background").',
    );
  }
  if (description.length > MAX_IMAGES_DESCRIPTION_CHARS) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_DESCRIPTION_TOO_LONG",
      `The workflow description is too long (${description.length} characters, maximum ${MAX_IMAGES_DESCRIPTION_CHARS}).`,
    );
  }
  return description;
}

/**
 * Consignes d'écriture (facultatives, lues par le modèle à la demande).
 * ⚠️ REFUS au-delà de la borne, avec la longueur RÉELLE : jamais de troncature
 * silencieuse d'un texte que le modèle devra suivre.
 */
export function normalizeWorkflowInstructions(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_INSTRUCTIONS_INVALID",
      "The workflow instructions must be text.",
    );
  }
  const instructions = raw.trim();
  if (instructions.length > MAX_IMAGES_INSTRUCTIONS_CHARS) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_INSTRUCTIONS_TOO_LONG",
      `The workflow instructions are ${instructions.length} characters: the limit is ` +
        `${MAX_IMAGES_INSTRUCTIONS_CHARS}. Shorten them and save again (nothing is truncated silently).`,
    );
  }
  return instructions;
}

/** Coupe un texte à `limit` caractères sans séparer une paire de substitution. */
function cutText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let cut = limit;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/** Ratio (facultatif) : « 16:9 »… ; `undefined` si absent ou vide. */
export function normalizeWorkflowRatio(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_RATIO_INVALID",
      'The ratio must be text in the form "16:9" (or empty).',
    );
  }
  const ratio = raw.trim();
  if (ratio === "") return undefined;
  if (!RATIO_PATTERN.test(ratio)) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_RATIO_INVALID",
      `Invalid ratio "${cutText(ratio, 20)}": expected "width:height" (for example 16:9).`,
    );
  }
  return ratio;
}

// ── Formes publiques ────────────────────────────────────────────────────────

/** Résumé d'un workflow (ce que la liste expose : JAMAIS le graphe). */
export interface ImagesWorkflowSummary {
  id: string;
  name: string;
  description: string;
  /** Consignes lues par le modèle à la demande (`""` si aucune). */
  instructions: string;
  isDefault: boolean;
  ratio?: string;
  addedAt: string;
  updatedAt: string;
  /** Taille du graphe sérialisé (octets). */
  bytes: number;
  /** Nombre de nœuds. */
  nodes: number;
  /** Étiquettes trouvées / manquantes (affichées dans l'interface). */
  found: PiwebNodeLabel[];
  missing: PiwebNodeLabel[];
}

/** Entrée complète (usage interne / génération : le graphe reste sur le serveur). */
export interface ImagesWorkflowEntry extends ImagesWorkflowSummary {
  workflow: Record<string, unknown>;
  labels: WorkflowLabels;
}

interface StoredWorkflow {
  id: string;
  name: string;
  description: string;
  instructions: string;
  isDefault: boolean;
  ratio?: string;
  addedAt: string;
  updatedAt: string;
  bytes: number;
  workflow: unknown;
}

export interface CreateWorkflowInput {
  name: unknown;
  description: unknown;
  instructions?: unknown;
  isDefault?: unknown;
  ratio?: unknown;
  /** Graphe au format API : objet déjà parsé OU texte JSON collé. */
  workflow: unknown;
}

export interface UpdateWorkflowInput {
  name?: unknown;
  description?: unknown;
  instructions?: unknown;
  isDefault?: unknown;
  ratio?: unknown;
  workflow?: unknown;
}

// ── Accès fichier (par projet) ──────────────────────────────────────────────

/** Vrai si l'identifiant de projet est sûr pour un chemin de fichier. */
export function isSafeProjectId(projectId: unknown): boolean {
  return typeof projectId === "string" && PROJECT_ID_PATTERN.test(projectId);
}

function assertSafeProjectId(projectId: string): void {
  if (!isSafeProjectId(projectId)) {
    throw new ImagesWorkflowError("IMAGES_PROJECT_INVALID", "Invalid project id.");
  }
}

/** Chemin du fichier des workflows d'un projet. */
export function workflowsFilePath(projectId: string): string {
  assertSafeProjectId(projectId);
  return path.join(IMAGES_WORKFLOWS_ROOT, projectId, "workflows.json");
}

function corrupt(file: string, reason: string): ImagesWorkflowError {
  logger.warn("images-workflows", "fichier de workflows illisible", { file, reason });
  return new ImagesWorkflowError(
    "IMAGES_WORKFLOWS_STORAGE_CORRUPT",
    `The workflows file "${file}" exists but could not be read (${reason}). ` +
      "Repair or remove it; it is NOT overwritten automatically.",
    { httpStatus: 503 },
  );
}

/**
 * Lit une entrée brute du fichier (forme DÉFENSIVE : un fichier retouché à la
 * main ne doit pas empêcher la lecture du reste).
 */
function readStored(raw: unknown): StoredWorkflow | null {
  if (!isPlainObject(raw)) return null;
  const id = raw.id;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  let name: string;
  let description: string;
  try {
    name = normalizeWorkflowName(raw.name);
    description = normalizeWorkflowDescription(raw.description);
  } catch (e) {
    logger.warn("images-workflows", "entrée de workflow ignorée", {
      id,
      reason: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
  // Consignes : LENIENTES et bornées (une valeur trop longue est tronquée ET journalisée).
  let instructions = "";
  if (typeof raw.instructions === "string") {
    const text = raw.instructions.trim();
    if (text.length > MAX_IMAGES_INSTRUCTIONS_CHARS) {
      logger.warn("images-workflows", "consignes tronquées à la lecture", {
        name,
        chars: text.length,
        limit: MAX_IMAGES_INSTRUCTIONS_CHARS,
      });
      instructions = cutText(text, MAX_IMAGES_INSTRUCTIONS_CHARS);
    } else {
      instructions = text;
    }
  }
  let ratio: string | undefined;
  try {
    ratio = normalizeWorkflowRatio(raw.ratio);
  } catch {
    ratio = undefined;
  }
  const now = new Date(0).toISOString();
  return {
    id,
    name,
    description,
    instructions,
    isDefault: raw.isDefault === true,
    ...(ratio !== undefined ? { ratio } : {}),
    addedAt: typeof raw.addedAt === "string" ? raw.addedAt : now,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : now,
    bytes: typeof raw.bytes === "number" && raw.bytes >= 0 ? raw.bytes : -1,
    workflow: raw.workflow,
  };
}

/** Charge les entrées d'un projet (fichier absent ⇒ liste vide). */
function loadEntries(projectId: string): StoredWorkflow[] {
  const file = workflowsFilePath(projectId);
  if (!existsSync(file)) return [];
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (e: any) {
    throw corrupt(file, e?.message || String(e));
  }
  if (typeof text !== "string") throw corrupt(file, "unreadable content");
  if (Buffer.byteLength(text, "utf8") > MAX_IMAGES_WORKFLOWS_FILE_BYTES) {
    throw corrupt(file, `file larger than ${MAX_IMAGES_WORKFLOWS_FILE_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e: any) {
    throw corrupt(file, e?.message || String(e));
  }
  if (
    !isPlainObject(parsed) ||
    parsed.schemaVersion !== IMAGES_WORKFLOWS_SCHEMA_VERSION ||
    !Array.isArray(parsed.workflows)
  ) {
    throw corrupt(file, "unexpected structure (schemaVersion/workflows)");
  }
  const entries: StoredWorkflow[] = [];
  const seen = new Set<string>();
  for (const item of parsed.workflows) {
    const entry = readStored(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  // Un SEUL « par défaut » : le premier rencontré gagne (fichier retouché à la main).
  let sawDefault = false;
  for (const entry of entries) {
    if (!entry.isDefault) continue;
    if (sawDefault) entry.isDefault = false;
    else sawDefault = true;
  }
  return entries;
}

/** Écrit le fichier du projet (atomique). */
function persist(projectId: string, entries: StoredWorkflow[]): void {
  const file = workflowsFilePath(projectId);
  const payload =
    JSON.stringify(
      {
        schemaVersion: IMAGES_WORKFLOWS_SCHEMA_VERSION,
        workflows: [...entries].sort((a, b) => a.name.localeCompare(b.name)),
      },
      null,
      2,
    ) + "\n";
  if (Buffer.byteLength(payload, "utf8") > MAX_IMAGES_WORKFLOWS_FILE_BYTES) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_TOO_LARGE",
      "The stored workflows exceed the maximum file size " +
        `(${MAX_IMAGES_WORKFLOWS_FILE_BYTES} bytes): delete one workflow first.`,
      { httpStatus: 413 },
    );
  }
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomicSync(file, payload, { mode: 0o600 });
  } catch (e: any) {
    logger.error("images-workflows", "échec d'écriture des workflows", {
      file,
      error: e?.message,
    });
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOWS_STORAGE_FAILED",
      `Could not save the workflows (${e?.message ?? "write error"}).`,
      { httpStatus: 500 },
    );
  }
}

// ── Résumés ─────────────────────────────────────────────────────────────────

/** Résumé d'une entrée : les étiquettes sont RE-RÉSOLUES depuis le graphe. */
function toSummary(entry: StoredWorkflow): ImagesWorkflowSummary {
  const check = validateApiWorkflow(entry.workflow);
  const bytes =
    entry.bytes >= 0
      ? entry.bytes
      : (() => {
          try {
            return Buffer.byteLength(JSON.stringify(entry.workflow ?? null), "utf8");
          } catch {
            return 0;
          }
        })();
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    instructions: entry.instructions,
    isDefault: entry.isDefault,
    ...(entry.ratio !== undefined ? { ratio: entry.ratio } : {}),
    addedAt: entry.addedAt,
    updatedAt: entry.updatedAt,
    bytes,
    nodes: check.nodes,
    found: check.found,
    missing: check.missing,
  };
}

function toEntry(entry: StoredWorkflow): ImagesWorkflowEntry {
  const check = validateApiWorkflow(entry.workflow);
  return {
    ...toSummary(entry),
    workflow: check.ok ? check.workflow : (entry.workflow as Record<string, unknown>),
    labels: check.labels,
  };
}

/**
 * Prépare un graphe : JSON texte éventuel, borne de taille, validation des
 * étiquettes. Lève une `ImagesWorkflowError` (message anglais + code).
 */
function prepareWorkflow(raw: unknown): {
  workflow: Record<string, unknown>;
  labels: WorkflowLabels;
  found: PiwebNodeLabel[];
  missing: PiwebNodeLabel[];
  nodes: number;
  bytes: number;
} {
  let graph: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (text === "") {
      throw new ImagesWorkflowError(
        "IMAGES_WORKFLOW_INVALID",
        "The workflow graph is required (paste the ComfyUI API-format JSON).",
      );
    }
    try {
      graph = JSON.parse(text);
    } catch (e: any) {
      throw new ImagesWorkflowError(
        "IMAGES_WORKFLOW_INVALID",
        `The workflow is not valid JSON: ${e?.message ?? "parse error"}.`,
      );
    }
  }
  if (graph === undefined || graph === null) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_INVALID",
      "The workflow graph is required (paste the ComfyUI API-format JSON).",
    );
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(graph) ?? "";
  } catch (e: any) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_INVALID",
      `The workflow is not JSON-serializable: ${e?.message ?? "error"}.`,
    );
  }
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > MAX_IMAGES_WORKFLOW_BYTES) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_TOO_LARGE",
      `The workflow is too large (${bytes} bytes, maximum ${MAX_IMAGES_WORKFLOW_BYTES}).`,
      { httpStatus: 413 },
    );
  }
  const check = validateApiWorkflow(graph);
  if (!check.ok) {
    throw new ImagesWorkflowError(check.code, check.message, {
      found: check.found,
      missing: check.missing,
    });
  }
  return {
    workflow: check.workflow,
    labels: check.labels,
    found: check.found,
    missing: check.missing,
    nodes: check.nodes,
    bytes,
  };
}

function newWorkflowId(existing: readonly StoredWorkflow[]): string {
  const taken = new Set(existing.map((e) => e.id));
  for (let i = 0; i < 20; i++) {
    const id = `wf_${randomBytes(6).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
  // Cas extrême (20 tirages en collision) : identifiant déterministe unique.
  return `wf_${Date.now().toString(36)}${taken.size}`;
}

// ── API du store (par projet) ───────────────────────────────────────────────

/** Liste les workflows d'un projet (résumés, sans le graphe). */
export function listWorkflows(projectId: string): ImagesWorkflowSummary[] {
  return loadEntries(projectId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(toSummary);
}

/** Workflow complet (graphe + champs résolus) ou `null`. */
export function getWorkflow(projectId: string, workflowId: string): ImagesWorkflowEntry | null {
  const entry = loadEntries(projectId).find((e) => e.id === workflowId);
  return entry ? toEntry(entry) : null;
}

/**
 * Crée un workflow dans un projet.
 * ⚠️ TOUT est validé avant la moindre écriture (jamais d'entrée à moitié créée).
 */
export function createWorkflow(projectId: string, input: CreateWorkflowInput): ImagesWorkflowSummary {
  const entries = loadEntries(projectId);
  const name = normalizeWorkflowName(input.name);
  const description = normalizeWorkflowDescription(input.description);
  const instructions = normalizeWorkflowInstructions(input.instructions);
  const ratio = normalizeWorkflowRatio(input.ratio);
  const prepared = prepareWorkflow(input.workflow);

  if (entries.length >= MAX_IMAGES_WORKFLOWS) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_LIMIT_REACHED",
      `The maximum number of workflows is reached (${MAX_IMAGES_WORKFLOWS}): ` +
        "delete one before adding another.",
      { httpStatus: 409 },
    );
  }
  const key = workflowNameKey(name);
  if (entries.some((e) => workflowNameKey(e.name) === key)) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_NAME_DUPLICATE",
      `A workflow named "${name}" already exists in this project.`,
      { httpStatus: 409 },
    );
  }

  const now = new Date().toISOString();
  const isDefault = input.isDefault === true;
  if (isDefault) for (const e of entries) e.isDefault = false;

  const entry: StoredWorkflow = {
    id: newWorkflowId(entries),
    name,
    description,
    instructions,
    isDefault,
    ...(ratio !== undefined ? { ratio } : {}),
    addedAt: now,
    updatedAt: now,
    bytes: prepared.bytes,
    workflow: prepared.workflow,
  };
  entries.push(entry);
  persist(projectId, entries);
  logger.info("images-workflows", "workflow créé", {
    projectId,
    id: entry.id,
    name: entry.name,
    nodes: prepared.nodes,
    bytes: prepared.bytes,
    found: prepared.found,
    missing: prepared.missing,
    isDefault,
  });
  return toSummary(entry);
}

/**
 * Modifie un workflow (patch partiel : les champs ABSENTS sont conservés).
 * Le graphe n'est remplacé que si `workflow` est fourni (et re-validé).
 */
export function updateWorkflow(
  projectId: string,
  workflowId: string,
  patch: UpdateWorkflowInput,
): ImagesWorkflowSummary {
  const entries = loadEntries(projectId);
  const entry = entries.find((e) => e.id === workflowId);
  if (!entry) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_NOT_FOUND",
      "Workflow not found.",
      { httpStatus: 404 },
    );
  }
  const has = (key: string) => Object.prototype.hasOwnProperty.call(patch ?? {}, key);

  // ① Validation de TOUT avant d'écrire quoi que ce soit.
  const nextName = has("name") ? normalizeWorkflowName(patch.name) : entry.name;
  if (workflowNameKey(nextName) !== workflowNameKey(entry.name)) {
    const key = workflowNameKey(nextName);
    if (entries.some((e) => e.id !== entry.id && workflowNameKey(e.name) === key)) {
      throw new ImagesWorkflowError(
        "IMAGES_WORKFLOW_NAME_DUPLICATE",
        `A workflow named "${nextName}" already exists in this project.`,
        { httpStatus: 409 },
      );
    }
  }
  const nextDescription = has("description")
    ? normalizeWorkflowDescription(patch.description)
    : entry.description;
  const nextInstructions = has("instructions")
    ? normalizeWorkflowInstructions(patch.instructions)
    : entry.instructions;
  const nextRatio = has("ratio") ? normalizeWorkflowRatio(patch.ratio) : entry.ratio;
  const prepared = has("workflow") ? prepareWorkflow(patch.workflow) : null;

  // ② Écriture.
  entry.name = nextName;
  entry.description = nextDescription;
  entry.instructions = nextInstructions;
  if (nextRatio === undefined) delete entry.ratio;
  else entry.ratio = nextRatio;
  entry.updatedAt = new Date().toISOString();
  if (prepared) {
    entry.workflow = prepared.workflow;
    entry.bytes = prepared.bytes;
  }
  if (has("isDefault")) {
    const wantDefault = patch.isDefault === true;
    if (wantDefault) for (const e of entries) e.isDefault = e.id === entry.id;
    else entry.isDefault = false;
  }
  persist(projectId, entries);
  logger.info("images-workflows", "workflow modifié", {
    projectId,
    id: entry.id,
    name: entry.name,
    graphReplaced: prepared !== null,
    isDefault: entry.isDefault,
  });
  return toSummary(entry);
}

/** Supprime un workflow d'un projet. Lève `IMAGES_WORKFLOW_NOT_FOUND` s'il est absent. */
export function deleteWorkflow(projectId: string, workflowId: string): void {
  const entries = loadEntries(projectId);
  const index = entries.findIndex((e) => e.id === workflowId);
  if (index < 0) {
    throw new ImagesWorkflowError(
      "IMAGES_WORKFLOW_NOT_FOUND",
      "Workflow not found.",
      { httpStatus: 404 },
    );
  }
  const [removed] = entries.splice(index, 1);
  persist(projectId, entries);
  logger.info("images-workflows", "workflow supprimé", {
    projectId,
    id: removed?.id,
    name: removed?.name,
  });
}

/**
 * Candidats pour la SÉLECTION (bornés : nom + description, 20 max) — ce qui
 * part dans le prompt du modèle. Les consignes n'y sont JAMAIS : elles sont
 * servies à la demande.
 */
export function listWorkflowCandidates(projectId: string): WorkflowCandidate[] {
  return loadEntries(projectId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_IMAGES_WORKFLOWS)
    .map((e) => ({
      id: e.id,
      name: e.name,
      description: e.description,
      isDefault: e.isDefault,
    }));
}
