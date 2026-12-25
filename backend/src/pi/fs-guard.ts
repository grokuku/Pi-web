/**
 * fs-guard.ts — BARRIÈRE B : garde-fou des outils FICHIERS du SDK.
 *
 * Pourquoi : les outils fichiers du SDK (`read`/`write`/`edit`/`grep`/`find`/`ls`)
 * acceptent N'IMPORTE QUEL chemin (`path-utils.js` → `resolveToCwd`, sans borne).
 * L'isolation du seul `bash` (barrière A, bwrap) ne suffit donc pas : le LLM
 * pouvait lire `/projects/AutreProjet/...` avec `read`. Cette barrière refuse,
 * AVANT exécution, tout appel visant un chemin hors du périmètre du projet.
 *
 * Périmètre autorisé (strictement aligné sur ce que le bac à sable voit) :
 *   { cwd du projet + sous-projets liés (groupe de confiance) + /tmp du projet
 *     + session du projet courant } + les racines en LECTURE SEULE de l'image
 *   (`/app/skills` : les skills livrées, cf. ISOLATION_READONLY_ROOTS).
 *
 * Points clés :
 *  - RÉSOLUTION RÉELLE : `..` ET liens symboliques sont résolus ; un symlink
 *    du projet qui pointe dehors est donc REFUSÉ.
 *  - `/tmp` : dans le bac à sable, `/tmp` = le dossier du projet
 *    (`/var/tmp/pi-web-iso/<id>`). Un appel sur `/tmp/…` est RÉÉCRIT vers ce
 *    dossier (mutation de `event.input.path`, supportée par le SDK) pour que
 *    `bash` et `read` voient le MÊME fichier.
 *  - RÉGLAGE DÉSACTIVÉ ⇒ aucune vérification (comportement d'aujourd'hui).
 *  - Ne plante JAMAIS : toute erreur interne laisse passer et trace.
 *
 * Même patron que `bash-guard.ts` (`pi.on("tool_call", …)` → `{ block, reason }`).
 */

import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildIsolationTarget,
  isIsolationEnabled,
  isolationRoots,
  ISOLATION_READONLY_ROOTS,
} from "../utils/isolation.js";
import type { ToolCallGuardDecision, ToolCallLike } from "./bash-guard.js";

/** Outils du SDK dont le paramètre `path` désigne un fichier ou un dossier. */
export const FS_TOOLS: readonly string[] = ["read", "write", "edit", "grep", "find", "ls"];

/** Sous-ensemble des outils fichiers qui ÉCRIVENT (interdits sur les racines RO). */
const FS_WRITE_TOOLS: readonly string[] = ["write", "edit"];

/** Sous-ensemble structurel du `ToolCallEvent` (évite un import SDK côté backend). */
export interface FsToolCallLike extends ToolCallLike {
  input?: Record<string, unknown>;
}

export interface FsGuardOptions {
  /** cwd du projet courant (base des chemins relatifs). */
  cwd: string;
  /** Identifiant du projet courant (absent ⇒ cible réduite au cwd). */
  projectId?: string | null;
  /** Racines autorisées explicites (tests) — sinon calculées depuis le projet. */
  roots?: string[];
  /** Dossier `/tmp` du projet (remplacement de `/tmp/…`). */
  tmpDir?: string;
  /** Journal (jamais bloquant). */
  log?: (message: string) => void;
}

/** true si `candidate` vaut `root` ou se trouve dessous. */
export function isInsideRoot(candidate: string, root: string): boolean {
  const c = path.resolve(candidate);
  const r = path.resolve(root);
  return c === r || c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** Expansion de `~` (même convention que le SDK) puis résolution absolue. */
function toAbsolute(rawPath: string, cwd: string): string {
  let p = rawPath;
  if (p === "~") p = os.homedir();
  else if (p.startsWith("~/") || p.startsWith("~\\")) p = path.join(os.homedir(), p.slice(2));
  return path.resolve(cwd, p);
}

/**
 * Résout les LIENS SYMBOLIQUES du plus long ancêtre existant : le chemin peut
 * ne pas encore exister (`write` d'un fichier neuf), mais son ancêtre existe.
 */
export function realResolve(inputPath: string): string {
  let current = path.resolve(inputPath);
  const tail: string[] = [];
  let guard = 0;
  while (!existsSync(current) && guard < 128) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
    guard++;
  }
  let base = current;
  try {
    base = realpathSync(current);
  } catch {
    /* chemin illisible : on garde la forme résolue */
  }
  return tail.length > 0 ? path.join(base, ...tail) : base;
}

export interface FsPathVerdict {
  allowed: boolean;
  /** Chemin retenu (résolu, ou réécrit pour `/tmp`). */
  path: string;
  /** true si `/tmp/…` a été réécrit vers le `/tmp` du projet. */
  remapped: boolean;
}

/**
 * Verdict PUR pour un chemin (aucune mutation, aucun état global).
 * `roots` sont comparées après résolution réelle (symlinks inclus).
 */
export function checkFsPath(
  rawPath: string,
  options: { cwd: string; roots: string[]; tmpDir?: string },
): FsPathVerdict {
  const resolved = toAbsolute(rawPath, options.cwd);

  // `/tmp` du bac à sable = dossier propre au projet : on aligne le tool dessus.
  const tmpDir = options.tmpDir ? realResolve(options.tmpDir) : null;
  if (tmpDir && isInsideRoot(resolved, "/tmp")) {
    const suffix = path.relative("/tmp", resolved);
    const remapped = suffix ? path.join(tmpDir, suffix) : tmpDir;
    return { allowed: true, path: remapped, remapped: true };
  }

  const real = realResolve(resolved);
  const realRoots = options.roots.map(realResolve);
  const allowed = realRoots.some((root) => isInsideRoot(real, root));
  return { allowed, path: real, remapped: false };
}

/**
 * Handler `tool_call` : refuse les outils FICHIERS visant un chemin hors du
 * périmètre du projet. Réglage désactivé ⇒ laisse passer (comportement inchangé).
 * Ne plante JAMAIS (erreur interne → laisser passer + tracer).
 */
export function guardFsToolCall(
  event: FsToolCallLike | undefined,
  options: FsGuardOptions,
): ToolCallGuardDecision | undefined {
  try {
    if (!event || typeof event.toolName !== "string") return undefined;
    if (!FS_TOOLS.includes(event.toolName)) return undefined;

    // Réglage relu à CHAQUE appel : désactivé ⇒ comportement d'aujourd'hui.
    if (!isIsolationEnabled()) return undefined;

    const input = event.input;
    if (!input) return undefined;
    const rawPath = input["path"];
    // Pas de `path` (grep/find/ls) ⇒ le SDK prend le cwd du projet : autorisé.
    if (typeof rawPath !== "string" || rawPath === "") return undefined;

    const target = buildIsolationTarget(options.projectId, options.cwd);
    const roots = options.roots ?? isolationRoots(target);
    const tmpDir = options.tmpDir ?? target.tmpDir;

    const verdict = checkFsPath(rawPath, { cwd: options.cwd, roots, tmpDir });
    if (!verdict.allowed) {
      try {
        options.log?.(
          `[fs-guard] ${event.toolName} bloqué : ${rawPath.slice(0, 200)} (hors périmètre du projet)`,
        );
      } catch {
        /* le log ne doit jamais faire échouer le garde-fou */
      }
      return {
        block: true,
        reason:
          `${event.toolName}: path "${rawPath}" is outside this project's disk sandbox. ` +
          `Disk isolation is enabled: only the project directory, its linked sub-projects, ` +
          `its own /tmp and its own session are accessible.`,
      };
    }

    // Racines en LECTURE SEULE (skills livrées par l'image) : `write`/`edit`
    // y sont refusés. Elles ne sont là que pour être LUES, et l'outil écrit
    // avec les droits du backend (hors bac à sable) : l'écriture modifierait
    // l'image. Copier la fiche dans le projet pour l'adapter.
    if (FS_WRITE_TOOLS.includes(event.toolName)) {
      const real = realResolve(toAbsolute(rawPath, options.cwd));
      const hit = ISOLATION_READONLY_ROOTS.find((root) => isInsideRoot(real, realResolve(root)));
      if (hit) {
        try {
          options.log?.(`[fs-guard] ${event.toolName} bloqué : ${rawPath.slice(0, 200)} (racine en lecture seule)`);
        } catch {
          /* le log ne doit jamais faire échouer le garde-fou */
        }
        return {
          block: true,
          reason:
            `${event.toolName}: path "${rawPath}" is READ-ONLY. Disk isolation is enabled: ` +
            `"${hit}" holds the skills bundled with the image. Copy the file into the project ` +
            `and edit the copy.`,
        };
      }
    }

    if (verdict.remapped && verdict.path !== rawPath) {
      // Le SDK autorise la mutation de `event.input` en place : le tool lit/écrit
      // alors le VRAI /tmp du projet (celui que `bash` voit dans le bac à sable).
      try {
        input["path"] = verdict.path;
      } catch {
        /* input figé : on laisse le chemin d'origine (autorisé) */
      }
    }
    return undefined;
  } catch (e: any) {
    try {
      options.log?.(`[fs-guard] erreur interne (appel laissé passer) : ${e?.message || e}`);
    } catch {
      /* ignore */
    }
    return undefined;
  }
}
