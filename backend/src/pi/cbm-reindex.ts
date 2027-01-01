/**
 * backend/src/pi/cbm-reindex.ts
 *
 * (Ré)indexation CBM À LA DEMANDE — bouton « Mettre à jour CBM » du GitPanel.
 *
 * POURQUOI CE MODULE
 * ------------------
 * Jusqu'ici l'index CBM n'était alimenté qu'en arrière-plan : au `session_start`
 * et sur édition de fichier (`extensions/codebase-memory/index.ts`, appel MCP
 * `index_repository`). Il n'existait AUCUN moyen pour l'utilisateur de forcer
 * une indexation complète du projet courant (ou de tous les sous-projets d'un
 * workspace lié). Ce module porte cette opération, une seule fois, pour la
 * route `POST /api/cbm/reindex` (backend/src/routes/cbm.ts).
 *
 * COMMENT (vérifié sur le binaire 0.11.0 empaqueté dans l'image)
 * ---------------------------------------------------------------
 * - Le binaire `codebase-memory-mcp` EMBARQUÉ (`/opt/cbm/bin`, cf. cbm-bin.ts)
 *   expose le tool MCP `index_repository` (args : `repo_path`, `mode`).
 * - On passe par le client MCP **stdio** du backend (`./cbm-stdio.ts`) — le
 *   même que le proxy /rpc du graphe 3D : pas de CLI à parser, pas de shell,
 *   pas de bwrap. La route tourne dans le conteneur (hors sandbox agent) et
 *   CBM écrit dans `CBM_CACHE_DIR` (`/app/.data/cbm`, volume de l'hôte) :
 *   l'index vit donc côté backend, pas dans le bac à sable.
 * - Mode `moderate` : exactement celui de l'extension (filtré + sémantique).
 *
 * MODE LIÉ
 * --------
 * Un workspace lié (`.pi-web-linked`) est un dossier de SYMLINKS : CBM ne suit
 * pas les symlinks (un dossier de symlinks donne un graphe vide). On indexe
 * donc CHAQUE sous-projet à sa racine RÉELLE (`realpathSync`), comme
 * l'extension (`indexLinkedRoot`), dans l'ordre déterministe fourni par le pont
 * backend `getLinkedSubprojectsByCwd` (ordre `linkedProjectIds`).
 *
 * UNE INDEXATION À LA FOIS
 * ------------------------
 * Une seule indexation CBM à la fois dans tout le process (le serveur MCP
 * stdio est un seul process, saturé par deux indexations concurrentes). Une
 * demande pendant qu'une autre tourne lève `CbmReindexInProgressError` → 409.
 */
import { existsSync, realpathSync } from "fs";
import { join } from "path";
import type { Project } from "../projects/manager.js";
import type { LinkedSubprojectRef } from "./cbm-project-resolution.js";
import { cbmStdioCall } from "./cbm-stdio.js";

/** Mode d'indexation CBM : celui de l'extension (filtré + sémantique). */
export const CBM_INDEX_MODE = "moderate";

/** Nom du fichier marqueur d'un workspace lié (cf. extensions/codebase-memory). */
export const LINKED_MARKER = ".pi-web-linked";

export interface CbmReindexTarget {
  /** Nom d'affichage (projet, ou sous-projet du workspace lié). */
  name: string;
  /** Racine RÉELLE indexée (le symlink éventuel est résolu). */
  rootPath: string;
}

export interface CbmReindexTargetResult extends CbmReindexTarget {
  ok: boolean;
  /** Temps MESURÉ de l'indexation de cette cible. */
  durationMs: number;
  /** Message d'erreur brut (anglais, vient de CBM) si `ok === false`. */
  error?: string;
}

export interface CbmReindexReport {
  ok: boolean;
  projectId: string;
  /** true = workspace lié → une cible par sous-projet. */
  linked: boolean;
  mode: string;
  /** Nombre de cibles indexées avec succès. */
  indexed: number;
  /** Nombre total de cibles tentées. */
  total: number;
  targets: CbmReindexTargetResult[];
  /** Temps MESURÉ total (toutes cibles confondues). */
  durationMs: number;
}

/** Une indexation CBM est déjà en cours (→ 409 côté route). */
export class CbmReindexInProgressError extends Error {
  constructor(public readonly runningProjectId: string) {
    super("A CBM reindex is already running");
    this.name = "CbmReindexInProgressError";
  }
}

/** Projet en cours d'indexation, ou null. */
let runningProjectId: string | null = null;

/** Id du projet dont l'indexation CBM est en cours (null si aucune). */
export function cbmReindexInProgress(): string | null {
  return runningProjectId;
}

/** `cwd` est-il un workspace lié (marqueur `.pi-web-linked` présent) ? */
export function isLinkedCwd(cwd: string): boolean {
  if (!cwd) return false;
  try {
    return existsSync(join(cwd, LINKED_MARKER));
  } catch {
    return false;
  }
}

/** Racine RÉELLE d'un chemin (realpath), ou le chemin tel quel en cas d'échec. */
function realRootOf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Cibles d'indexation d'un projet.
 *
 *  - Projet simple : le projet lui-même (racine réelle du `cwd`).
 *  - Workspace lié : CHAQUE sous-projet à sa racine réelle (jamais le dossier
 *    de symlinks), dédupliqué. `subprojects` vient de
 *    `getLinkedSubprojectsByCwd` (ordre `linkedProjectIds`).
 *
 * PURE au sens « aucun appel CBM » : la seule I/O est la résolution `realpath`.
 */
export function resolveCbmReindexTargets(
  project: Pick<Project, "name" | "cwd">,
  linked: boolean,
  subprojects: LinkedSubprojectRef[] = [],
): CbmReindexTarget[] {
  if (!linked) {
    const root = realRootOf(project.cwd);
    return root ? [{ name: project.name, rootPath: root }] : [];
  }
  const out: CbmReindexTarget[] = [];
  const seen = new Set<string>();
  for (const sub of subprojects) {
    if (!sub || !sub.rootPath) continue;
    const root = realRootOf(sub.rootPath);
    if (!root || seen.has(root)) continue;
    seen.add(root);
    out.push({ name: sub.name || root, rootPath: root });
  }
  return out;
}

/** Texte d'un résultat MCP `tools/call` (concaténation des blocs `text`). */
function mcpText(result: any): string {
  if (!result) return "";
  if (Array.isArray(result.content)) {
    return result.content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n");
  }
  return "";
}

/**
 * Indexe UNE racine réelle via le serveur MCP stdio (`index_repository`).
 * Lève une erreur ANGLAISE (celle de CBM) en cas d'échec — y compris quand CBM
 * renvoie l'erreur métier dans un résultat JSON-RPC valide (`isError`), comme
 * le fait `mcpCall` de l'extension.
 */
async function indexOneRoot(rootPath: string): Promise<void> {
  const response = await cbmStdioCall("tools/call", {
    name: "index_repository",
    arguments: { repo_path: rootPath, mode: CBM_INDEX_MODE },
  });
  if (response.error) {
    throw new Error(response.error.message || "CBM index_repository failed");
  }
  const result: any = response.result;
  if (result?.isError || result?.structuredContent?.error) {
    const detail =
      mcpText(result) ||
      (typeof result?.structuredContent?.error === "string"
        ? result.structuredContent.error
        : "CBM index_repository failed");
    throw new Error(detail);
  }
}

/**
 * Indexe les cibles, SÉQUENTIELLEMENT (une à la fois), et rend un compte-rendu
 * par cible. N'arrête pas la boucle au premier échec : un sous-projet en échec
 * n'empêche pas les autres d'être indexés ; `ok` vaut false si AU MOINS une
 * cible a échoué.
 *
 * Lève `CbmReindexInProgressError` si une indexation tourne déjà.
 */
export async function reindexCbm(
  projectId: string,
  targets: CbmReindexTarget[],
  linked: boolean,
): Promise<CbmReindexReport> {
  if (runningProjectId !== null) {
    throw new CbmReindexInProgressError(runningProjectId);
  }
  // Réservation SYNCHRONE (avant le premier await) : deux requêtes
  // simultanées ne peuvent pas passer toutes les deux.
  runningProjectId = projectId;
  const startedAll = Date.now();
  const results: CbmReindexTargetResult[] = [];
  try {
    for (const target of targets) {
      const started = Date.now();
      try {
        await indexOneRoot(target.rootPath);
        results.push({
          name: target.name,
          rootPath: target.rootPath,
          ok: true,
          durationMs: Date.now() - started,
        });
      } catch (e: any) {
        results.push({
          name: target.name,
          rootPath: target.rootPath,
          ok: false,
          durationMs: Date.now() - started,
          error: e?.message || String(e),
        });
      }
    }
  } finally {
    runningProjectId = null;
  }
  const indexed = results.filter((r) => r.ok).length;
  return {
    ok: indexed === results.length,
    projectId,
    linked,
    mode: CBM_INDEX_MODE,
    indexed,
    total: results.length,
    targets: results,
    durationMs: Date.now() - startedAll,
  };
}
