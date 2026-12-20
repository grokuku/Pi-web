/**
 * isolation-bash-tool.ts — BARRIÈRE A : l'outil `bash` confiné.
 *
 * Le SDK `pi-coding-agent` exécute `bash` en local SANS borne (spawn du shell
 * dans le process backend, uid 0) : `ls /projects` + `cat /projects/Autre/…`
 * suffisait à lire le résultat d'un autre projet. On remplace donc l'outil
 * intégré par un outil de MÊME NOM `bash` fourni par Pi-Web (un outil custom
 * homonyme écrase la définition intégrée — agent-session.js, `_refreshToolRegistry`),
 * dont l'exécution passe par `bwrap` (bubblewrap).
 *
 * PROPRIÉTÉS
 *  - Le réglage (`.data/isolation.json`) est RELU À CHAQUE APPEL : l'isolation
 *    s'active/se désactive à chaud, sans recréer la session ni les sous-agents.
 *  - `enabled:false` ⇒ délégation à `createLocalBashOperations()` : comportement
 *    d'aujourd'hui, STRICTEMENT inchangé.
 *  - `enabled:true` mais `bwrap` introuvable ⇒ REFUS explicite (message clair au
 *    LLM). JAMAIS de repli silencieux vers une exécution non confinée.
 *  - Le reste (troncature, timeout, streaming, `PI_*`) est celui de l'outil du
 *    SDK : on ne réécrit que `operations.exec`.
 *
 * La barrière B (outils fichiers du SDK, qui acceptent n'importe quel chemin)
 * vit dans `fs-guard.ts` : les DEUX sont indispensables.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import {
  createBashToolDefinition,
  createLocalBashOperations,
  SettingsManager,
  type BashOperations,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { getPiAgentDir } from "./agent-dir.js";
import {
  buildBwrapArgv,
  buildIsolationTarget,
  ensureProjectTmpDir,
  isIsolationEnabled,
  isolationRoots,
  resolveBwrap,
} from "../utils/isolation.js";

/** Message (anglais) rendu au LLM quand l'isolation est active sans `bwrap`. */
export const ISOLATION_UNAVAILABLE_MESSAGE =
  "Sandbox unavailable: disk isolation is enabled but bubblewrap (bwrap) could not be found. " +
  "Refusing to run the command outside the sandbox (no silent fallback). " +
  "Ask the user to install bubblewrap or to disable disk isolation in Settings.";

/** Tue le shell et ses descendants (le shell est lancé dans son propre groupe). */
function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    // Le shell est lancé dans son propre groupe (detached) : on tue le groupe.
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* déjà mort */
    }
  }
}

/** Une exécution de `bwrap` avec streaming, timeout et annulation. */
function runProcess(
  argv: string[],
  cwd: string,
  options: {
    onData: (data: Buffer) => void;
    signal?: AbortSignal;
    timeout?: number;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ exitCode: number | null }> {
  const { onData, signal, timeout, env } = options;
  const timeoutMs = typeof timeout === "number" && timeout > 0 ? timeout * 1000 : undefined;
  if (signal?.aborted) return Promise.reject(new Error("aborted"));

  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd,
        detached: process.platform !== "win32",
        env: env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (e: any) {
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }

    let settled = false;
    let timedOut = false;
    let timeoutHandle: NodeJS.Timeout | undefined;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      killProcessTree(child.pid);
      finish(() => reject(new Error("aborted")));
    };

    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);

    if (timeoutMs !== undefined) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        killProcessTree(child.pid);
      }, timeoutMs);
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    child.once("error", (err) => {
      finish(() => reject(err));
    });
    child.once("close", (code) => {
      if (timedOut) {
        finish(() => reject(new Error(`timeout:${Math.round((timeoutMs ?? 0) / 1000)}`)));
        return;
      }
      finish(() => resolve({ exitCode: code }));
    });
  });
}

/** true si `candidate` est égal à `root` ou situé dessous (chemins résolus). */
function isInside(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/**
 * Opérations de l'outil `bash` : bac à sable quand l'isolation est active,
 * comportement local du SDK sinon (relu À CHAQUE APPEL).
 */
export function createIsolationBashOperations(
  cwd: string,
  projectId: string | null | undefined,
  shellPath?: string,
): BashOperations {
  const local = createLocalBashOperations({ shellPath });
  return {
    async exec(command, execCwd, options) {
      if (!isIsolationEnabled()) {
        return local.exec(command, execCwd, options);
      }

      const bwrap = resolveBwrap();
      if (!bwrap.path) {
        // Refus explicite — jamais de repli silencieux hors bac à sable.
        throw new Error(ISOLATION_UNAVAILABLE_MESSAGE);
      }

      const target = buildIsolationTarget(projectId, cwd);
      try {
        ensureProjectTmpDir(target.projectId);
      } catch (e: any) {
        throw new Error(`Sandbox setup failed (cannot create ${target.tmpDir}): ${e?.message || e}`);
      }
      // Le répertoire de travail demandé doit être visible dans le bac à sable ;
      // sinon (chemin hors projet) on retombe sur la racine du projet.
      const roots = isolationRoots(target);
      const chdir = typeof execCwd === "string" && roots.some((r) => isInside(path.resolve(execCwd), r))
        ? path.resolve(execCwd)
        : target.cwd;

      const argv = buildBwrapArgv(target, {
        bwrapPath: bwrap.path,
        command,
        chdir,
      });
      return runProcess(argv, target.cwd, options);
    },
  };
}

/**
 * Réglages de shell du SDK (settings.json) : `shellPath` et `commandPrefix`
 * sont ceux de l'outil `bash` INTÉGRÉ — on les reprend pour que le comportement
 * hors isolation soit strictement identique. Tolérant : jamais bloquant.
 */
function resolveShellSettings(cwd: string): { shellPath?: string; commandPrefix?: string } {
  try {
    const settings = SettingsManager.create(cwd, getPiAgentDir());
    return { shellPath: settings.getShellPath(), commandPrefix: settings.getShellCommandPrefix() };
  } catch {
    return {};
  }
}

/**
 * Outil `bash` de Pi-Web : MÊME nom et MÊME schéma que l'outil intégré du SDK
 * (dont il écrase la définition), mais l'exécution passe par `bwrap` quand
 * l'isolation disque est activée.
 */
export function createIsolationBashTool(
  cwd: string,
  projectId: string | null | undefined,
): ToolDefinition {
  const { shellPath, commandPrefix } = resolveShellSettings(cwd);
  return createBashToolDefinition(cwd, {
    operations: createIsolationBashOperations(cwd, projectId, shellPath),
    ...(shellPath ? { shellPath } : {}),
    ...(commandPrefix ? { commandPrefix } : {}),
  }) as unknown as ToolDefinition;
}
