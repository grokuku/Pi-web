/**
 * ── Canal STATUT « activité par projet » (frame WS `project_activity`) ──────
 *
 * Depuis le correctif du 23/12 (unsubscribe en quittant un projet), un projet
 * NON AFFICHÉ ne reçoit plus ses `pi_event`. Son point d'activité (« ça
 * travaille ») pouvait donc rester allumé alors que le travail était fini
 * (jusqu'à 20 min : STUCK_RUN_TIMEOUT_MS). Le serveur diffuse désormais une
 * frame de STATUT minimale, non filtrée par abonnement :
 *
 *     { "type": "project_activity", "projectId": "<uuid>", "active": true }
 *
 * Aucun contenu n'y transite (ni texte, ni type d'événement Pi) : elle ne peut
 * donc pas réintroduire de fuite entre projets. Ce module ne fait que
 * VALIDER la frame (parsing strict) — l'état par projet vit dans
 * `ProjectSessionState.serverActive` (App.tsx), lu par les points d'activité
 * (SessionDots de ProjectSwitcher).
 */

/** Mise à jour d'activité valide, extraite d'une frame `project_activity`. */
export interface ProjectActivityUpdate {
  projectId: string;
  active: boolean;
}

/**
 * Valide une frame `project_activity`. Strict : `projectId` non vide et `active`
 * booléen — toute autre forme est ignorée (aucun défaut silencieux, qui
 * risquerait d'éteindre à tort le point d'un projet en cours).
 */
export function parseProjectActivityEvent(msg: unknown): ProjectActivityUpdate | null {
  if (!msg || typeof msg !== "object") return null;
  const { projectId, active } = msg as { projectId?: unknown; active?: unknown };
  if (typeof projectId !== "string" || projectId === "") return null;
  if (typeof active !== "boolean") return null;
  return { projectId, active };
}

/**
 * Valide l'instantané `data.projectActivity` du message `connected` (liste des
 * projets actifs). `null` = instantané ABSENT (serveur plus ancien) : on ne
 * touche alors à rien plutôt que d'éteindre tous les points.
 */
export function parseActivitySnapshot(list: unknown): Set<string> | null {
  if (!Array.isArray(list)) return null;
  return new Set(list.filter((id): id is string => typeof id === "string" && id !== ""));
}
