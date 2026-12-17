/**
 * selection.ts — Choix du WORKFLOW d'image d'un projet (module PUR).
 *
 * Même logique que chez Yuki (`Yuki/src/comfy/selection.ts`), réécrite côté
 * Pi-Web : le score porte sur le NOM + la DESCRIPTION du workflow, la décision
 * est déterministe (égalité ⇒ ordre alphabétique du nom) et un échec est DIT
 * (jamais un choix au hasard).
 *
 * Ordre de décision :
 *   1. un NOM (ou un id) explicitement donné ⇒ ce workflow, s'il existe ;
 *      un nom inconnu est un REFUS (`explicit-not-found`), jamais un repli muet ;
 *   2. sinon un score par MOTS-CLÉS sur nom + description (proximité) > 0 ;
 *   3. sinon le workflow PAR DÉFAUT du projet ;
 *   4. sinon REFUS (`no-default`) — on ne prend jamais un workflow au hasard.
 *
 * Module PUR : aucune I/O, aucun import SDK.
 */

export const MAX_WORKFLOW_CANDIDATES = 20;
export const MAX_CANDIDATE_NAME_CHARS = 60;
export const MAX_CANDIDATE_DESCRIPTION_CHARS = 200;

/** Candidat tel que le store le résume (jamais les consignes, jamais le graphe). */
export interface WorkflowCandidate {
  id: string;
  /** Nom d'usage (affiché dans l'interface). */
  name: string;
  /** Description courte, écrite par l'utilisateur (sert au choix). */
  description: string;
  /** Vrai si ce workflow est marqué « par défaut ». */
  isDefault: boolean;
}

export type WorkflowChoiceReason =
  /** Nom (ou id) explicitement fourni. */
  | "explicit"
  /** Un score de mots-clés > 0 a désigné le plus proche. */
  | "proximity"
  /** Rien ne correspondait : repli sur le workflow par défaut. */
  | "default";

export interface WorkflowChoice {
  id: string;
  name: string;
  reason: WorkflowChoiceReason;
  /** Score de proximité (0 pour un nom explicite ou un repli par défaut). */
  score: number;
}

export type WorkflowSelectionFailure =
  /** Aucun workflow n'est enregistré dans le projet. */
  | "none"
  /** Le nom donné explicitement n'existe pas dans le projet. */
  | "explicit-not-found"
  /** Aucune correspondance par mots-clés ET aucun « par défaut ». */
  | "no-default";

export type WorkflowSelection =
  | { ok: true; choice: WorkflowChoice }
  | {
      ok: false;
      reason: WorkflowSelectionFailure;
      /** Nom demandé (renseigné pour `explicit-not-found`). */
      requested?: string;
      /** Noms disponibles, triés (pour un message d'erreur honnête). */
      available: string[];
    };

/** Mots trop génériques pour départager deux descriptions. */
const STOPWORDS: ReadonlySet<string> = new Set([
  "les",
  "une",
  "des",
  "aux",
  "and",
  "the",
  "with",
  "pour",
  "avec",
  "dans",
  "sur",
  "sous",
  "est",
  "sont",
  "que",
  "qui",
  "quoi",
  "tres",
  "plus",
  "bien",
  "peu",
  "peut",
  "faire",
  "comme",
  "genre",
  "style",
  "truc",
  "chose",
  "sorte",
  "type",
  "image",
  "images",
  "rendu",
  "rendus",
  "cette",
  "cela",
  "fait",
  "tout",
  "toute",
  "aussi",
]);

/**
 * Petits équivalents d'usage courant (français → mots des descriptions).
 * Poids VOULU faible : une correspondance littérale l'emporte toujours.
 */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  japonais: ["anime", "manga"],
  japonaise: ["anime", "manga"],
  japan: ["anime"],
  anime: ["manga"],
  manga: ["anime"],
  bd: ["manga"],
  dessin: ["anime", "manga", "illustration"],
  croquis: ["anime", "manga"],
  photo: ["realiste", "photographie"],
  photographie: ["realiste", "photo"],
  photographique: ["realiste"],
  reel: ["realiste"],
  realiste: ["photo"],
  vectoriel: ["logo", "aplats"],
  logo: ["vectoriel"],
  perso: ["personnage", "character"],
  personnage: ["perso", "character"],
  character: ["personnage"],
  portrait: ["personnage", "bust"],
  icone: ["logo", "icon"],
  sprite: ["pixel", "jeu"],
};

/** Minuscules sans accents (comparaison stable quelle que soit la saisie). */
export function foldText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** Découpe en mots utiles (lettres/chiffres, longueur ≥ 3, hors mots vides). */
export function tokenize(input: string): string[] {
  return [
    ...new Set(
      foldText(input)
        .split(/[^a-z0-9]+/u)
        .filter((token) => token.length >= 3 && !STOPWORDS.has(token)),
    ),
  ];
}

/** Score de proximité d'UN candidat pour une requête (0 = aucun rapport). */
function scoreCandidate(tokens: readonly string[], candidate: WorkflowCandidate): number {
  const haystackRaw = `${candidate.name} ${candidate.description}`;
  const haystackTokens = new Set(tokenize(haystackRaw));
  const haystack = foldText(haystackRaw);
  let score = 0;
  for (const token of tokens) {
    if (haystackTokens.has(token)) {
      score += 4;
      continue;
    }
    let matched = false;
    for (const word of haystackTokens) {
      if (token.length >= 4 && (word.startsWith(token) || token.startsWith(word))) {
        score += 2;
        matched = true;
        break;
      }
      if (token.length >= 5 && (word.includes(token) || haystack.includes(token))) {
        score += 1;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    for (const synonym of SYNONYMS[token] ?? []) {
      if (haystackTokens.has(synonym)) {
        score += 1;
        break;
      }
    }
  }
  return score;
}

/** Demande de sélection : nom explicite et/ou intention (mots-clés). */
export interface WorkflowRequest {
  /** Nom (ou id) de workflow demandé explicitement par l'utilisateur. */
  name?: string;
  /** Intention en texte libre (style, scène) servant au score de mots-clés. */
  intent?: string;
}

/** Nombre maximal de candidats qui partent dans le prompt du modèle. */
function bounded(candidates: readonly WorkflowCandidate[]): WorkflowCandidate[] {
  return [...candidates]
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_WORKFLOW_CANDIDATES);
}

/**
 * Choisit un workflow : nom explicite → proximité (mots-clés) → par défaut →
 * refus. Ne lève jamais.
 */
export function chooseWorkflow(
  candidates: readonly WorkflowCandidate[],
  request: WorkflowRequest = {},
): WorkflowSelection {
  const available = bounded(candidates);
  const names = available.map((c) => c.name);
  if (available.length === 0) {
    return { ok: false, reason: "none", available: [] };
  }

  // 1) Nom (ou id) explicitement donné.
  const requestedRaw = typeof request.name === "string" ? request.name.trim() : "";
  if (requestedRaw !== "") {
    const wanted = foldText(requestedRaw);
    const exact =
      available.find((c) => c.id === requestedRaw) ??
      available.find((c) => foldText(c.name) === wanted);
    if (exact) {
      return { ok: true, choice: { id: exact.id, name: exact.name, reason: "explicit", score: 0 } };
    }
    // 2e chance : nom « contenu » (ex. « logo » → « Logo de jeu ») — sans ambiguïté.
    const partial = available.filter((c) => {
      const name = foldText(c.name);
      return name.includes(wanted) || wanted.includes(name);
    });
    if (partial.length === 1) {
      const only = partial[0] as WorkflowCandidate;
      return { ok: true, choice: { id: only.id, name: only.name, reason: "explicit", score: 0 } };
    }
    // Nom inconnu ou ambigu : REFUS explicite (jamais un repli muet).
    return { ok: false, reason: "explicit-not-found", requested: requestedRaw, available: names };
  }

  // 2) Proximité par mots-clés sur nom + description.
  const tokens = tokenize(typeof request.intent === "string" ? request.intent : "");
  let best: { candidate: WorkflowCandidate; score: number } | null = null;
  for (const candidate of available) {
    const score = scoreCandidate(tokens, candidate);
    if (score > 0 && (best === null || score > best.score)) best = { candidate, score };
  }
  if (best) {
    return {
      ok: true,
      choice: {
        id: best.candidate.id,
        name: best.candidate.name,
        reason: "proximity",
        score: best.score,
      },
    };
  }

  // 3) Repli sur le « par défaut » du projet.
  const fallback = available.find((c) => c.isDefault);
  if (fallback) {
    return { ok: true, choice: { id: fallback.id, name: fallback.name, reason: "default", score: 0 } };
  }

  // 4) Refus honnête : jamais un choix au hasard.
  return { ok: false, reason: "no-default", available: names };
}

/** Tronque un texte à `limit` caractères sans casser une paire de substitution. */
function cut(value: string, limit: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  let end = limit;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end - 1)}…`;
}

/**
 * Liste BORNÉE des workflows telle qu'elle part dans le prompt du modèle :
 * `- nom — description` (nom ≤ 60 car., description ≤ 200 car., 20 entrées
 * maximum). Les consignes n'y figurent JAMAIS (servies à la demande).
 */
export function formatCandidateList(candidates: readonly WorkflowCandidate[]): string[] {
  return bounded(candidates).map((candidate) => {
    const name = cut(candidate.name, MAX_CANDIDATE_NAME_CHARS);
    const description = cut(candidate.description, MAX_CANDIDATE_DESCRIPTION_CHARS);
    const suffix = candidate.isDefault ? " (default)" : "";
    return `- ${name}${suffix} — ${description}`;
  });
}
