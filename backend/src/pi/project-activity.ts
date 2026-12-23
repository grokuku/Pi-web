/**
 * ── Canal « activité par projet » (frame WS `project_activity`) ────────────
 *
 * PROBLÈME : depuis l'ajout de `unsubscribe` au départ d'un projet (correctif
 * du 2026-12-23), un projet NON AFFICHÉ ne reçoit plus ses `pi_event`. Son
 * point d'activité (« ce projet travaille ») restait donc allumé alors que le
 * travail était fini — jusqu'à 20 min (STUCK_RUN_TIMEOUT_MS côté client) ou
 * jusqu'au retour sur le projet. Revenir en arrière (ré-écouter tout le flux)
 * réintroduirait la fuite inter-projets corrigée.
 *
 * RÉPONSE : un canal de STATUT séparé, MINIMAL et AUTORITAIRE côté serveur.
 * Le serveur suit l'activité de CHAQUE projet (run principal + délégations) à
 * partir des événements Pi — qu'un socket y soit abonné ou non — et diffuse sur
 * TRANSITION (front montant / descendant, jamais en flux périodique) :
 *
 *     { "type": "project_activity", "projectId": "<uuid>", "active": true }
 *
 * ⚠️ ÉTANCHÉITÉ : la frame NE PORTE AUCUN CONTENU — ni texte, ni type
 * d'événement Pi, ni extrait de tâche, ni identifiant de run. Elle est
 * construite par `buildActivityFrame` à partir du SEUL couple
 * (projectId, active). C'est ce qui permet de la diffuser à TOUTES les sockets
 * (sans le filtre d'abonnement des `pi_event`) sans réintroduire de fuite
 * inter-projets : un client n'apprend jamais QUE « tel projet travaille ».
 *
 * Sources d'activité (mêmes règles que l'UI) :
 *   - run PRINCIPAL : `agent_start` → actif, `agent_settled` → inactif
 *     (`agent_end` n'est PAS la fin réelle : retry/compaction/drain suivent,
 *     cf. BUG-72) ;
 *   - DÉLÉGATIONS : enveloppes `subagent` — `subagent_start` ouvre un run,
 *     `subagent_end` le ferme. Une délégation non bloquante maintient donc le
 *     projet actif après l'`agent_settled` du run principal.
 *
 * Filets de sécurité (l'état ne doit JAMAIS rester coincé « actif ») :
 *   - `clearProjectActivity` sur libération de session (`/new`, newSession,
 *     disposeSession) ;
 *   - balayage de silence (20 min, même valeur que STUCK_RUN_TIMEOUT_MS côté
 *     client) pour un run dont la fin nous aurait échappé. Un run principal
 *     actif émet un `heartbeat`, donc un silence de 20 min est anormal.
 *
 * Module SANS dépendance (aucun import de session.ts) : branché par
 * `observeActivityEvent` depuis `rawEmitToSubscribers` (session.ts) et lu par
 * les sockets WS dans index.ts.
 */

/** Frame WS du canal statut. TROIS champs, jamais un de plus. */
export interface ProjectActivityFrame {
  type: "project_activity";
  projectId: string;
  active: boolean;
}

export type ProjectActivityListener = (frame: ProjectActivityFrame) => void;

/** Silence au-delà duquel une délégation est considérée terminée (filet). */
export const DELEGATE_RUN_SILENCE_MS = 20 * 60_000;
/** Silence au-delà duquel un run principal est considéré terminé (filet). */
export const MAIN_RUN_SILENCE_MS = 20 * 60_000;
/** Période du balayage de silence (démarré seulement s'il y a des runs). */
export const ACTIVITY_SWEEP_INTERVAL_MS = 60_000;

// Run principal : projectId → horodatage du dernier événement observé.
const mainRuns = new Map<string, number>();
// Délégations : delegateRunId → projet + horodatage du dernier événement.
const delegateRuns = new Map<string, { projectId: string; lastSeenAt: number }>();
const listeners = new Set<ProjectActivityListener>();
let sweepTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Construit la frame — SEUL endroit où elle est fabriquée, à partir du couple
 * (projectId, active). Aucun autre champ ne peut s'y glisser (cf. test
 * « aucun contenu » : les clés de la frame sont exactement ces trois-là).
 */
export function buildActivityFrame(projectId: string, active: boolean): ProjectActivityFrame {
  return { type: "project_activity", projectId, active };
}

/** Un projet travaille-t-il (run principal OU délégation en cours) ? */
export function isProjectActive(projectId: string): boolean {
  if (mainRuns.has(projectId)) return true;
  for (const run of delegateRuns.values()) {
    if (run.projectId === projectId) return true;
  }
  return false;
}

/** Projets actifs au moment de l'appel (instantané : accueil `connected`). */
export function getActiveProjects(): string[] {
  const out = new Set<string>(mainRuns.keys());
  for (const run of delegateRuns.values()) out.add(run.projectId);
  return [...out];
}

/** Abonnement (les sockets WS). Renvoie la fonction de désabonnement. */
export function subscribeActivity(listener: ProjectActivityListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Diffuse une frame. Un auditeur qui jette ne casse JAMAIS la chaîne. */
function notify(frame: ProjectActivityFrame): void {
  for (const listener of listeners) {
    try {
      listener(frame);
    } catch (e) {
      console.error("Project activity listener error:", e);
    }
  }
}

/** N'émet que sur TRANSITION (l'état d'avant est passé par l'appelant). */
function emitIfChanged(projectId: string, was: boolean): void {
  const now = isProjectActive(projectId);
  if (now !== was) notify(buildActivityFrame(projectId, now));
}

function ensureSweep(): void {
  if (sweepTimer || delegateRuns.size === 0) return;
  sweepTimer = setInterval(() => {
    sweepStaleActivity();
  }, ACTIVITY_SWEEP_INTERVAL_MS);
  // Ne pas maintenir le process en vie à cause d'un timer orphelin.
  (sweepTimer as any)?.unref?.();
}

/**
 * Balayage de silence : éteint les runs dont la fin ne nous est jamais
 * parvenue (enveloppe perdue, extension déchargée, run orphelin).
 */
export function sweepStaleActivity(now: number = Date.now()): void {
  for (const [runId, run] of [...delegateRuns]) {
    if (now - run.lastSeenAt > DELEGATE_RUN_SILENCE_MS) {
      const was = isProjectActive(run.projectId);
      delegateRuns.delete(runId);
      emitIfChanged(run.projectId, was);
    }
  }
  for (const [projectId, lastSeenAt] of [...mainRuns]) {
    if (now - lastSeenAt > MAIN_RUN_SILENCE_MS) {
      const was = isProjectActive(projectId);
      mainRuns.delete(projectId);
      emitIfChanged(projectId, was);
    }
  }
  if (delegateRuns.size === 0 && sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

/**
 * Éteint TOUT l'état d'activité d'un projet (libération de session : `/new`,
 * newSession, disposeSession). Idempotent ; n'émet que si le projet était actif.
 */
export function clearProjectActivity(projectId: string): void {
  if (typeof projectId !== "string" || projectId === "") return;
  const was = isProjectActive(projectId);
  mainRuns.delete(projectId);
  for (const [runId, run] of [...delegateRuns]) {
    if (run.projectId === projectId) delegateRuns.delete(runId);
  }
  emitIfChanged(projectId, was);
}

/**
 * Observe un événement Pi (routé par projet) — point d'entrée UNIQUE, appelé
 * par `rawEmitToSubscribers` (session.ts) : il voit donc AUSSI BIEN les events
 * de la session principale que les enveloppes `subagent` émises par
 * l'extension harness-orchestrator (pont globalThis), et cela indépendamment
 * de l'abonnement des sockets.
 *
 * Fonction PURE du point de vue du canal : elle ne transmet jamais l'événement
 * reçu, seulement le couple (projectId, active) déduit de son type.
 */
export function observeActivityEvent(event: unknown, projectId: string, now: number = Date.now()): void {
  if (typeof projectId !== "string" || projectId === "") return;
  const type = (event as any)?.type;
  if (typeof type !== "string" || type === "") return;

  if (type === "subagent") {
    observeSubagentEvent(event as any, projectId, now);
    return;
  }

  if (type === "agent_start") {
    const was = isProjectActive(projectId);
    mainRuns.set(projectId, now);
    emitIfChanged(projectId, was);
    return;
  }

  if (type === "agent_settled") {
    if (!mainRuns.has(projectId)) return; // idempotent : rien à éteindre
    const was = isProjectActive(projectId);
    mainRuns.delete(projectId);
    emitIfChanged(projectId, was);
    return;
  }

  // Tout autre événement du projet (heartbeat, deltas, tools…) est une preuve
  // de vie du run principal suivi : il repousse seulement l'échéance du filet.
  if (mainRuns.has(projectId)) mainRuns.set(projectId, now);
}

function observeSubagentEvent(envelope: any, projectId: string, now: number): void {
  const inner = envelope?.event;
  const innerType = inner && typeof inner === "object" ? (inner as any).type : undefined;
  const runId = typeof envelope?.delegateRunId === "string" ? envelope.delegateRunId : "";
  if (!runId || typeof innerType !== "string") return;

  if (innerType === "subagent_end") {
    const tracked = delegateRuns.get(runId);
    if (!tracked) return; // fin d'un run jamais ouvert : rien à éteindre
    const was = isProjectActive(tracked.projectId);
    delegateRuns.delete(runId);
    emitIfChanged(tracked.projectId, was);
    return;
  }

  if (innerType === "subagent_start") {
    // Seul `subagent_start` OUVRE un run : un event d'outil tardif (arrivé
    // après la fin) ne peut donc jamais ressusciter un run terminé.
    const was = isProjectActive(projectId);
    delegateRuns.set(runId, { projectId, lastSeenAt: now });
    emitIfChanged(projectId, was);
    ensureSweep();
    return;
  }

  // Liveness : les autres événements du run repoussent son échéance.
  const tracked = delegateRuns.get(runId);
  if (tracked) tracked.lastSeenAt = now;
}

/** RÉSERVÉ AUX TESTS : vide l'état et les abonnés. */
export function resetProjectActivityForTests(): void {
  mainRuns.clear();
  delegateRuns.clear();
  listeners.clear();
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}
