/**
 * client-msg-map.ts — LOT 2 : association DURABLE `clientMsgId` → entrée de session.
 *
 * PROBLÈME (fin des heuristiques de confirmation) : le frontend affiche une
 * bulle optimiste à l'envoi, mais `pi_history` ne renvoyait que l'id d'ENTRÉE
 * du SDK — impossible de relier cette bulle à sa copie commitée autrement qu'en
 * comparant contenu + horodatage (fenêtres de 5 s / 120 s, faux positifs pour
 * deux messages identiques rapprochés).
 *
 * MÉCANISME : le client joint un `clientMsgId` (UUID) à `pi_prompt`/`pi_steer`.
 * Ce module conserve la correspondance `clientMsgId → entryId` :
 *   1. `armClientMsgId()` AVANT l'appel `session.prompt()/steer()` ;
 *   2. à `message_end` (rôle `user`), le SDK vient d'écrire l'entrée
 *      (`sessionManager.appendMessage` au même instant) : on retrouve son id
 *      par IDENTITÉ de l'objet message dans `sessionManager.getEntries()` ;
 *   3. `recordClientMsgMapping()` mémorise la paire et la PERSISTE ;
 *   4. `getClientMsgIdForEntry()` est lu par `buildFullUiHistory` (pi_history).
 *
 * PISTE (a) ÉCARTÉE — vérifié sur `@earendil-works/pi-coding-agent` 1.4.0 :
 * `PromptOptions` (dist/core/agent-session.d.ts:177-190) n'offre que
 * `expandPromptTemplates`, `images`, `streamingBehavior`, `source` et
 * `preflightResult` — AUCUN id/metadata client. `entry_appended` n'est émis que
 * pour les entrées custom/usage/compaction (dist/core/agent-session.js:639,868,
 * 2787) : les messages user sont persistés silencieusement
 * (dist/core/agent-session.js:767, dans le handler `message_end`).
 *
 * Le fichier de correspondance vit dans `<racine Pi-Web>/.data/` : il SURVIT à
 * un redémarrage du backend (la session .jsonl du SDK, elle, n'est pas
 * modifiée — aucune écriture dans les sessions, aucun id dans le texte du
 * message). Un fichier illisible n'est jamais bloquant : la correspondance est
 * une aide à la confirmation, pas une donnée métier — on repart à vide.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { writeFileAtomicSync } from "../utils/atomic-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Même convention que utils/logger.ts et utils/origins.ts : <racine>/.data —
// 3 niveaux depuis backend/src/pi (dev tsx) comme depuis backend/dist/pi.
const DEFAULT_MAP_FILE = path.join(__dirname, "..", "..", "..", ".data", "pi-client-msg-ids.json");

/**
 * Version du JOURNAL sur disque (une évolution de format = une migration
 * explicite). Le fichier est un JSONL SANS en-tête : une paire par ligne
 * (`{"p":..,"c":..,"e":..,"t":..}`), donc une ligne illisible n'invalide pas
 * les autres. Le plafond (`CLIENT_MSG_MAP_MAX_RECORDS`) borne le fichier.
 */
export const CLIENT_MSG_MAP_VERSION = 1;
/** Plafond de paires conservées (les plus récentes gagnent) : borne le fichier. */
export const CLIENT_MSG_MAP_MAX_RECORDS = 4000;
/**
 * Durée de vie d'un `clientMsgId` ARMÉ en attente de son entrée de session.
 * Un prompt non commité (rejet, abort avant persistance) laisse sinon une
 * correspondance en attente qui pourrait être attribuée au message suivant.
 */
export const PENDING_CLIENT_MSG_TTL_MS = 10 * 60_000;
/**
 * Idem pour `steer()` : le message est MIS EN FILE par le SDK puis consommé
 * après la fin du tour en cours (délégation harness : plusieurs minutes), donc
 * l'entrée user peut apparaître bien plus tard que l'appel.
 */
export const PENDING_CLIENT_MSG_STEER_TTL_MS = 30 * 60_000;

/** Une paire `clientMsgId → entryId` (noms courts : le fichier est un journal). */
interface ClientMsgRecord {
  /** projectId */
  p: string;
  /** clientMsgId (UUID côté navigateur) */
  c: string;
  /** id de l'entrée de session du SDK (celui que pi_history renvoie) */
  e: string;
  /** date d'enregistrement (ms) */
  t: number;
}

interface PendingClientMsg {
  clientMsgId: string;
  /** Date d'armement (ms) — sert à l'expiration. */
  at: number;
  ttlMs: number;
}

let records: ClientMsgRecord[] = [];
/** `${projectId}:${entryId}` → clientMsgId (index de lecture O(1)). */
let recordIndex = new Map<string, string>();
let loaded = false;
/** Surcharge du fichier (tests) : évite d'écrire dans le .data réel. */
let mapFile: string = DEFAULT_MAP_FILE;

/** Clé d'index (exportée pour les tests). */
export function clientMsgMapKey(projectId: string, entryId: string): string {
  return `${projectId}:${entryId}`;
}

/**
 * Valide un `clientMsgId` reçu du client (WebSocket = entrée NON fiable).
 * Accepte un identifiant opaque COURt (UUID, ou repli `m-<base36>-<aléa>`) et
 * rejette tout le reste : aucune valeur ne doit pouvoir grossir le fichier de
 * correspondance sans borne ni y injecter de contenu arbitraire.
 *
 * @returns l'identifiant nettoyé, ou `undefined` (⇒ comportement lot 1 :
 *          heuristique côté client, aucune correspondance enregistrée).
 */
export function sanitizeClientMsgId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) return undefined;
  if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) return undefined;
  return trimmed;
}

function isRecord(value: any): value is ClientMsgRecord {
  return (
    !!value &&
    typeof value.p === "string" && value.p !== "" &&
    typeof value.c === "string" && value.c !== "" &&
    typeof value.e === "string" && value.e !== "" &&
    typeof value.t === "number" && Number.isFinite(value.t)
  );
}

function rebuildIndex(): void {
  recordIndex = new Map<string, string>();
  for (const r of records) recordIndex.set(clientMsgMapKey(r.p, r.e), r.c);
}

function readMapFile(file: string): ClientMsgRecord[] {
  try {
    if (!existsSync(file)) return [];
    // Format = JOURNAL (une paire JSON par ligne) : une ligne tronquée par un
    // arrêt brutal est ignorée au chargement, sans perdre les précédentes.
    const lines = readFileSync(file, "utf8").split("\n");
    const out: ClientMsgRecord[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed: any = JSON.parse(trimmed);
        if (isRecord(parsed)) out.push(parsed);
      } catch {
        // ligne corrompue → ignorée (jamais bloquant)
      }
    }
    return out;
  } catch (e: any) {
    // Jamais bloquant (cf. en-tête) : on repart d'une correspondance vide.
    console.warn(`[client-msg-map] fichier illisible, correspondance ignorée : ${e?.message || e}`);
    return [];
  }
}

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  records = readMapFile(mapFile);
  rebuildIndex();
}

function persist(record: ClientMsgRecord): void {
  try {
    mkdirSync(path.dirname(mapFile), { recursive: true });
    // AJOUT d'une ligne (coût constant : une correspondance pèse ~70 octets).
    // Pas de réécriture complète à chaque message : le journal grossit
    // linéairement et n'est compacté qu'au-delà du plafond (compactFile).
    appendFileSync(mapFile, `${JSON.stringify(record)}\n`);
  } catch (e: any) {
    // Une écriture ratée ne doit pas faire échouer un envoi de message : la
    // correspondance reste en mémoire (le processus courant suffit à confirmer).
    console.warn(`[client-msg-map] écriture impossible : ${e?.message || e}`);
  }
}

/** Réécrit le journal borné (après dépassement du plafond) — écriture ATOMIQUE. */
function compactFile(): void {
  try {
    mkdirSync(path.dirname(mapFile), { recursive: true });
    writeFileAtomicSync(mapFile, records.map((r) => `${JSON.stringify(r)}\n`).join(""));
  } catch (e: any) {
    console.warn(`[client-msg-map] compaction impossible : ${e?.message || e}`);
  }
}

// ── Correspondances `clientMsgId → entryId` ───────────────────────────────

/**
 * Mémorise (et persiste) la correspondance d'un message utilisateur confirmé.
 * Un `entryId` déjà connu est RÉÉCRIT (dernier envoi gagnant : un id d'entrée
 * ne peut de toute façon désigner qu'un seul message).
 */
export function recordClientMsgMapping(
  projectId: string,
  clientMsgId: string,
  entryId: string,
  now: number = Date.now(),
): void {
  if (!projectId || !clientMsgId || !entryId) return;
  ensureLoaded();
  const key = clientMsgMapKey(projectId, entryId);
  if (recordIndex.get(key) === clientMsgId) return; // idempotent
  records.push({ p: projectId, c: clientMsgId, e: entryId, t: now });
  recordIndex.set(key, clientMsgId);
  persist({ p: projectId, c: clientMsgId, e: entryId, t: now });
  if (records.length > CLIENT_MSG_MAP_MAX_RECORDS) {
    records = records.slice(records.length - CLIENT_MSG_MAP_MAX_RECORDS);
    rebuildIndex();
    compactFile();
  }
}

/** `clientMsgId` associé à une entrée de session, ou `undefined` si inconnu. */
export function getClientMsgIdForEntry(projectId: string, entryId: string): string | undefined {
  if (!projectId || !entryId) return undefined;
  ensureLoaded();
  return recordIndex.get(clientMsgMapKey(projectId, entryId));
}

// ── File d'attente des `clientMsgId` armés ────────────────────────────────

const pendingByProject = new Map<string, PendingClientMsg[]>();

/** Retire les armements expirés (un envoi avorté ne doit pas fuir). */
function prunePending(projectId: string, now: number): PendingClientMsg[] {
  const queue = pendingByProject.get(projectId) || [];
  const alive = queue.filter((p) => now - p.at <= p.ttlMs);
  if (alive.length !== queue.length) {
    if (alive.length === 0) pendingByProject.delete(projectId);
    else pendingByProject.set(projectId, alive);
  }
  return alive;
}

/**
 * Arme un `clientMsgId` : le PROCHAIN message `user` persisté pour ce projet
 * lui sera associé. FIFO (deux envois rapprochés gardent leur ordre d'arrivée).
 */
export function armClientMsgId(
  projectId: string,
  clientMsgId: string | null | undefined,
  opts: { ttlMs?: number; now?: number } = {},
): void {
  if (!projectId || !clientMsgId) return;
  const now = opts.now ?? Date.now();
  const queue = prunePending(projectId, now);
  queue.push({
    clientMsgId,
    at: now,
    ttlMs: opts.ttlMs && opts.ttlMs > 0 ? opts.ttlMs : PENDING_CLIENT_MSG_TTL_MS,
  });
  pendingByProject.set(projectId, queue);
}

/**
 * Désarme un `clientMsgId` NON consommé (échec de l'envoi). Sans effet s'il a
 * déjà été associé à une entrée (consommation idempotente).
 */
export function releaseClientMsgId(projectId: string, clientMsgId: string | null | undefined): void {
  if (!projectId || !clientMsgId) return;
  const queue = pendingByProject.get(projectId);
  if (!queue) return;
  const next = queue.filter((p) => p.clientMsgId !== clientMsgId);
  if (next.length === 0) pendingByProject.delete(projectId);
  else pendingByProject.set(projectId, next);
}

/** Nombre d'armements en attente pour un projet (diagnostic/tests). */
export function pendingClientMsgCount(projectId: string): number {
  return prunePending(projectId, Date.now()).length;
}

/**
 * Retrouve l'id d'entrée de session correspondant à un message `user` que le
 * SDK vient de persister.
 *
 * 1. IDENTITÉ de l'objet : `SessionManager.appendMessage()` place le message
 *    dans l'entrée sans le copier (dist/core/session-manager.js:827-836) — la
 *    comparaison `e.message === message` est donc fiable et sans ambiguïté ;
 * 2. REPLI (si un jour le SDK copie le message) : dernier message `user` dont
 *    l'entrée n'a encore aucune correspondance connue.
 */
export function resolveEntryIdForUserMessage(
  projectId: string,
  session: any,
  message: any,
): string | undefined {
  const entries = session?.sessionManager?.getEntries?.();
  if (!Array.isArray(entries)) return undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type === "message" && entry.message === message && typeof entry.id === "string") {
      return entry.id;
    }
  }
  ensureLoaded();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (
      entry?.type === "message" &&
      entry.message?.role === "user" &&
      typeof entry.id === "string" &&
      !recordIndex.has(clientMsgMapKey(projectId, entry.id))
    ) {
      return entry.id;
    }
  }
  return undefined;
}

/**
 * Consomme l'armement en tête de file pour l'entrée `user` qui vient d'être
 * persistée (`message_end`) et enregistre la correspondance.
 *
 * @returns le `clientMsgId` associé, ou `undefined` si aucun armement en
 *          attente (message injecté, envoi d'un client plus ancien) — dans ce
 *          cas le comportement est EXACTEMENT celui d'avant le lot 2.
 */
export function consumePendingClientMsg(
  projectId: string,
  session: any,
  message: any,
  now: number = Date.now(),
): string | undefined {
  if (!projectId) return undefined;
  const queue = prunePending(projectId, now);
  if (queue.length === 0) return undefined;
  const entryId = resolveEntryIdForUserMessage(projectId, session, message);
  if (!entryId) return undefined;
  const pending = queue.shift()!;
  if (queue.length === 0) pendingByProject.delete(projectId);
  else pendingByProject.set(projectId, queue);
  recordClientMsgMapping(projectId, pending.clientMsgId, entryId, now);
  return pending.clientMsgId;
}

// ── Aides d'appel (session.ts) ────────────────────────────────────────────

/**
 * Exécute un `prompt()` en armant le `clientMsgId` : l'entrée `user` est
 * persistée PENDANT l'appel (`message_end`), donc le désarmement en `finally`
 * ne peut pas couper l'association. Il nettoie seulement un envoi rejeté.
 */
export async function withClientMsgId<T>(
  projectId: string,
  clientMsgId: string | null | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (!clientMsgId) return fn();
  armClientMsgId(projectId, clientMsgId);
  try {
    return await fn();
  } finally {
    releaseClientMsgId(projectId, clientMsgId);
  }
}

// ── Tests ────────────────────────────────────────────────────────────────

/**
 * Réinitialise l'état du module et (optionnellement) pointe le fichier de
 * correspondance sur un chemin temporaire. Réservé aux tests.
 */
export function __resetClientMsgMapForTests(file?: string): void {
  records = [];
  recordIndex = new Map();
  loaded = false;
  pendingByProject.clear();
  mapFile = file ?? DEFAULT_MAP_FILE;
}
