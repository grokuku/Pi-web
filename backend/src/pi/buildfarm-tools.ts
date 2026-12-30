/**
 * buildfarm-tools.ts — les 2 tools de l'AUTOTEST (buildfarm) mis à disposition
 * de l'ORCHESTRATEUR (mode harness : liste blanche
 * `HARNESS_TOOL_WHITELIST` ; mode code : tools d'extension/custom actifs).
 *
 * ⚠️ DÉCISION UTILISATEUR : PAS de bouton « autotest » dans l'UI. Pour lancer
 * un autotest à la demande, l'utilisateur DEMANDE À L'ORCHESTRATEUR — d'où ces
 * outils. Ils ne font que piloter la FILE (buildfarm.ts) : aucune logique de
 * snapshot/exécution ici.
 *
 * Modèle identique à commit-draft-tool.ts : `projectId` capturé dans la closure
 * à la création de la session (le contexte d'exécution du SDK n'expose que
 * `cwd`). LANGUE : `description` en FRANÇAIS, `promptSnippet`/`promptGuidelines`
 * en ANGLAIS (convention du dépôt) ; les textes rendus au modèle sont en anglais
 * (comme generer_image / tool-core.ts).
 */
import { Type, type Static } from "typebox";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { getProject } from "../projects/manager.js";
import {
  enqueueBuildfarmRun,
  getBuildfarmJobStatus,
  stopBuildfarmRun,
} from "./buildfarm.js";

/** Noms des tools (source unique : whitelist harness + tests). */
export const LANCER_AUTOTEST_TOOL_NAME = "lancer_autotest";
export const ARRETER_AUTOTEST_TOOL_NAME = "arreter_autotest";

// ── lancer_autotest ─────────────────────────────────────

const lancerSchema = Type.Object({
  projectId: Type.Optional(
    Type.String({
      description:
        "Optionnel — identifiant du projet Pi-Web cible. Omis : le projet courant. Un autre " +
        "projet est REFUSÉ (un autotest ne se lance que pour le projet de la session).",
    }),
  ),
});

// ── arreter_autotest ────────────────────────────────────

const arreterSchema = Type.Object({
  projectId: Type.Optional(
    Type.String({
      description:
        "Optionnel — identifiant du projet Pi-Web cible. Omis : le projet courant.",
    }),
  ),
});

/**
 * Cible effective : le projet de la session, ou le `projectId` fourni s'il est
 * IDENTIQUE. Refus explicite pour tout autre projet (jamais de job croisé).
 */
function resolveTargetProjectId(
  currentProjectId: string,
  requested: unknown,
): { projectId: string } | { error: string } {
  if (typeof requested !== "string" || requested.trim() === "") return { projectId: currentProjectId };
  const asked = requested.trim();
  if (asked !== currentProjectId) {
    return {
      error:
        `Refused: this session belongs to project ${currentProjectId}. ` +
        "The buildfarm can only be driven for the current project.",
    };
  }
  return { projectId: currentProjectId };
}

/** Les 2 tools buildfarm, liés au projet de la session. */
export function createBuildfarmTools(projectId: string): ToolDefinition[] {
  const lancerAutotest = defineTool({
    name: LANCER_AUTOTEST_TOOL_NAME,
    label: "Lancer un autotest",
    description:
      "Lance un AUTOTEST (buildfarm) en fond pour ce projet : copie jetable du projet (snapshot), " +
      "puis ses suites de tests et `tsc` — job natif du backend, 0 jeton LLM, NON bloquant. " +
      "Un seul job par projet : si un autotest tourne déjà, il est marqué « à refaire » et relancé " +
      "UNE fois. Le rapport (VERDICT: VERT/ROUGE en tête, nombres, échecs, commande pour rejouer) " +
      "arrive PLUS TARD dans le fil du projet — il ne faut pas attendre. À utiliser quand " +
      "l'utilisateur demande un autotest/la suite complète : les suites complètes ne se lancent " +
      "PAS soi-même, elles tournent en fond après chaque tour.",
    promptSnippet:
      "Start the background autotest (buildfarm: disposable snapshot + test suites + tsc) for this project; the report arrives later in the thread",
    promptGuidelines: [
      "Call lancer_autotest when the user asks for an autotest / the full test suite / a full check of the project.",
      "The job is asynchronous: it returns immediately. Do NOT wait, do NOT poll, do NOT run the full suites yourself — the report (VERDICT: VERT or ROUGE) is posted in this thread when it finishes.",
      "If a job is already running for the project, it is marked to run again once only — say so instead of calling again in a loop.",
      "An autotest also runs automatically in the background after each turn when the project has it enabled: in your own turn, only run TARGETED tests and tsc.",
      "If the tool answers that the buildfarm is disabled or that no test command was detected, report it to the user instead of retrying.",
    ],
    parameters: lancerSchema,
    async execute(
      _toolCallId: string,
      params: Static<typeof lancerSchema>,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      _ctx: any,
    ) {
      const target = resolveTargetProjectId(projectId, params?.projectId);
      if ("error" in target) {
        return {
          content: [{ type: "text" as const, text: target.error }],
          details: {} as Record<string, unknown>,
        };
      }
      const project = (() => {
        try {
          return getProject(target.projectId);
        } catch {
          return undefined;
        }
      })();
      const cwd = typeof project?.cwd === "string" ? project.cwd.trim() : "";
      if (!cwd) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Autotest not started: the project directory could not be resolved.",
            },
          ],
          details: {} as Record<string, unknown>,
        };
      }

      const outcome = enqueueBuildfarmRun({
        projectId: target.projectId,
        cwd,
        label: project?.name,
        reason: "tool",
      });

      let text: string;
      if (outcome.started) {
        text =
          `Autotest started in the background (${outcome.steps ?? 1} step(s) in a disposable snapshot). ` +
          "The report (VERDICT: VERT or ROUGE) will be posted in this thread when it finishes — do not wait for it.";
      } else if (outcome.reason === "running") {
        text =
          "An autotest is already running for this project. It has been marked to run again once — " +
          "the report of the current run will be posted in this thread first.";
      } else if (outcome.reason === "disabled") {
        text = "Autotest not started: the buildfarm is disabled for this project.";
      } else if (outcome.reason === "no-commands") {
        text =
          "Autotest not started: no test command was detected in this project " +
          "(package.json test/vitest, tsconfig.json, pytest at the root or in a sub-directory, " +
          "Android/Gradle wrapper, tests/**/run*.sh harness, Cargo.toml).";
      } else {
        text = "Autotest not started: invalid request.";
      }
      const details: Record<string, unknown> = {
        started: outcome.started,
        pending: outcome.pending,
        reason: outcome.reason,
      };
      return { content: [{ type: "text" as const, text }], details };
    },
  });

  const arreterAutotest = defineTool({
    name: ARRETER_AUTOTEST_TOOL_NAME,
    label: "Arrêter l'autotest",
    description:
      "Arrête l'AUTOTEST (buildfarm) en cours de ce projet : le job en fond est tué et la relance " +
      "« à refaire » est annulée. Sans effet (message explicite) si aucun autotest ne tourne.",
    promptSnippet: "Stop the running background autotest (buildfarm) for this project",
    promptGuidelines: [
      "Call arreter_autotest only when the user asks to stop the autotest, or when a running autotest must be abandoned (e.g. the code is being rewritten and the report would be stale).",
      "It kills the background job and cancels any pending re-run; no report is posted for a stopped job.",
    ],
    parameters: arreterSchema,
    async execute(
      _toolCallId: string,
      params: Static<typeof arreterSchema>,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      _ctx: any,
    ) {
      const target = resolveTargetProjectId(projectId, params?.projectId);
      if ("error" in target) {
        return {
          content: [{ type: "text" as const, text: target.error }],
          details: {} as Record<string, unknown>,
        };
      }
      const status = getBuildfarmJobStatus(target.projectId);
      const stopped = stopBuildfarmRun(target.projectId);
      const text = stopped
        ? status.running
          ? "Autotest stopped (background job killed, pending re-run cancelled)."
          : "Pending autotest re-run cancelled."
        : "No autotest was running for this project.";
      const details: Record<string, unknown> = { stopped };
      return { content: [{ type: "text" as const, text }], details };
    },
  });

  return [lancerAutotest, arreterAutotest];
}
