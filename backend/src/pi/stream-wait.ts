/**
 * stream-wait.ts — REGISTRE des ATTENTES LÉGITIMES SANS FLUX (lot 6).
 *
 * Pourquoi ce module
 * ------------------
 * Le détecteur de silence (`stream-silence.ts`) coupe un run qui n'émet AUCUN
 * événement pendant N minutes (défaut 15 min). Or certaines opérations longues
 * sont légitimes SANS le moindre flux : l'attente d'un slot LLM (traitée en
 * interne par `detector.pause()/resume()`) et — lot 6 — une GÉNÉRATION D'IMAGE
 * ComfyUI, qui peut durer plusieurs minutes sans qu'aucun événement ne sorte.
 *
 * Pourquoi un CANAL plutôt qu'un `pause()` direct
 * ----------------------------------------------
 * L'instance du détecteur est possédée par le PILOTE du run (`session.ts` pour
 * la session principale, `harness-orchestrator/index.ts` pour les délégués).
 * L'outil `generer_image` vit dans une EXTENSION (`extensions/image-generation`)
 * chargée par jiti avec `moduleCache: false` : il ne voit ni l'instance du
 * détecteur, ni la même copie des modules backend. Le canal est donc un
 * REGISTRE PARTAGÉ, posé sur `globalThis` (créé à la première utilisation) —
 * même raison et même mécanique que le pont `__piWebConcurrency`. L'outil y
 * DÉCLARE l'attente (« j'attends légitimement, au plus X ms »), le détecteur la
 * CONSULTE à chaque `evaluate()`. Aucune référence d'objet ne traverse la
 * frontière de module.
 *
 * Portée : le registre est clé par **projectId**. Une génération d'image dans
 * le projet P met en pause les détecteurs de P (session principale ET
 * sous-agents de P) — tous légitimement en attente de CET outil. Les autres
 * projets ne sont PAS touchés, et un run réellement silencieux hors génération
 * est toujours coupé.
 *
 * Plafond : chaque attente déclarée porte une ÉCHÉANCE (`maxMs`, défaut 15 min
 * — la valeur de `timeoutMs` des images). Une attente jamais libérée (bug,
 * appel bloqué) EXPIRE : le détecteur coupe alors le run. La pause n'est donc
 * jamais une porte ouverte au blocage éternel.
 */

/** Plafond par défaut d'une attente déclarée (15 min, cf. `DEFAULT_IMAGES_TIMEOUT_MS`). */
export const DEFAULT_STREAM_WAIT_MAX_MS = 15 * 60_000;

/** État des attentes déclarées pour une clé (portée = projectId). */
export type StreamWaitState =
  /** Aucune attente déclarée. */
  | "none"
  /** Au moins une attente EN COURS et sous son plafond → run légitimement en attente. */
  | "active"
  /** Toutes les attentes déclarées ont DÉPASSÉ leur plafond → le filet doit couper. */
  | "expired";

export interface StreamWaitOptions {
  /** Plafond de cette attente (ms). Défaut : `DEFAULT_STREAM_WAIT_MAX_MS`. */
  maxMs?: number;
  /** Libellé de diagnostic (« generer_image »). Jamais utilisé pour la décision. */
  label?: string;
  /** Horloge injectable (tests à timers simulés). Défaut : `Date.now`. */
  now?: () => number;
}

interface StreamWaitEntry {
  id: number;
  label: string;
  expiresAt: number;
}

/** Registre partagé : un seul objet pour tous les chargeurs (backend ESM + jiti). */
interface StreamWaitRegistry {
  entries: Map<string, StreamWaitEntry[]>;
  /** Horodatage de la DERNIÈRE libération par portée (→ « le silence repart d'ici »). */
  lastReleaseAt: Map<string, number>;
  nextId: number;
}

const REGISTRY_KEY = "__piWebStreamWaitRegistry__";

function registry(): StreamWaitRegistry {
  const g = globalThis as unknown as Record<string, StreamWaitRegistry | undefined>;
  let reg = g[REGISTRY_KEY];
  if (!reg || !(reg.entries instanceof Map) || !(reg.lastReleaseAt instanceof Map)) {
    reg = { entries: new Map<string, StreamWaitEntry[]>(), lastReleaseAt: new Map<string, number>(), nextId: 1 };
    g[REGISTRY_KEY] = reg;
  }
  return reg;
}

/** Plafond normalisé : entier > 0, sinon le défaut (jamais d'attente infinie). */
function normalizeMaxMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_STREAM_WAIT_MAX_MS;
}

/**
 * Déclare une ATTENTE LÉGITIME pour `key` (projectId) et rend la fonction de
 * LIBÉRATION. Celle-ci est IDEMPOTENTE : l'appeler deux fois ne retire qu'une
 * entrée (sûr dans un `finally`, même après une erreur).
 *
 * Plusieurs attentes simultanées sur la même clé COEXISTENT (compteur par
 * entrées) : deux générations en parallèle ne se marchent pas dessus et la
 * libération de l'une ne lève pas la pause de l'autre.
 */
export function acquireStreamWait(key: string, options: StreamWaitOptions = {}): () => void {
  const scope = typeof key === "string" ? key.trim() : "";
  if (!scope) return () => {};
  const now = options.now ?? Date.now;
  const maxMs = normalizeMaxMs(options.maxMs);
  const reg = registry();
  const entry: StreamWaitEntry = {
    id: reg.nextId++,
    label: typeof options.label === "string" ? options.label : "",
    expiresAt: now() + maxMs,
  };
  const list = reg.entries.get(scope);
  if (list) list.push(entry);
  else reg.entries.set(scope, [entry]);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    // L'instant de libération fait foi : c'est de là que le silence repart.
    reg.lastReleaseAt.set(scope, now());
    const current = reg.entries.get(scope);
    if (!current) return;
    const remaining = current.filter((e) => e.id !== entry.id);
    if (remaining.length === 0) reg.entries.delete(scope);
    else reg.entries.set(scope, remaining);
  };
}

/**
 * Instant de la dernière libération pour `key` (ms epoch), ou `null` si aucune
 * attente n'a jamais été libérée. Permet au détecteur de faire repartir le
 * silence de l'instant EXACT de la libération (et non du tick où il s'en rend
 * compte).
 */
export function streamWaitLastReleaseAt(key: string): number | null {
  const scope = typeof key === "string" ? key.trim() : "";
  if (!scope) return null;
  const ts = registry().lastReleaseAt.get(scope);
  return typeof ts === "number" && Number.isFinite(ts) ? ts : null;
}

/**
 * État des attentes déclarées pour `key` à l'instant `nowMs` :
 *  - `active`  : au moins une entrée non expirée → le détecteur considère le run
 *                comme légitimement en attente ;
 *  - `expired` : des entrées existent mais TOUTES ont dépassé leur plafond → le
 *                filet de silence doit s'appliquer ;
 *  - `none`    : rien de déclaré.
 */
export function streamWaitState(key: string, nowMs: number = Date.now()): StreamWaitState {
  const scope = typeof key === "string" ? key.trim() : "";
  if (!scope) return "none";
  const list = registry().entries.get(scope);
  if (!list || list.length === 0) return "none";
  return list.some((e) => e.expiresAt > nowMs) ? "active" : "expired";
}

/**
 * Retire les entrées EXPIRÉES de `key` (le détecteur vient de couper à cause
 * d'elles). Sans cela, une entrée jamais libérée empoisonnerait les runs
 * suivants du même projet (chaque `evaluate()` les verrait « expirées »).
 */
export function clearExpiredStreamWaits(key: string, nowMs: number = Date.now()): void {
  const scope = typeof key === "string" ? key.trim() : "";
  if (!scope) return;
  const reg = registry();
  const list = reg.entries.get(scope);
  if (!list) return;
  const remaining = list.filter((e) => e.expiresAt > nowMs);
  if (remaining.length === 0) reg.entries.delete(scope);
  else reg.entries.set(scope, remaining);
}

/** Vide le registre (tests uniquement — aucun usage en production). */
export function resetStreamWaitRegistryForTests(): void {
  const reg = registry();
  reg.entries.clear();
  reg.lastReleaseAt.clear();
  reg.nextId = 1;
}
