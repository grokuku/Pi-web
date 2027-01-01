/**
 * output-cap.ts — PLAFOND DE SORTIE d'un modèle : « sortie ≤ fenêtre de
 * contexte − entrée », recalculé À CHAQUE REQUÊTE (le « reste » change à
 * chaque tour : plus la conversation grandit, moins il reste de place).
 *
 * ── POURQUOI CE MODULE (et ce qu'il ne fait PAS) ────────────────────────────
 * Le SDK Pi clampe DÉJÀ la sortie de son côté (`clampMaxTokensToContext` dans
 * `@earendil-works/pi-ai`, appliqué par `buildBaseOptions` à TOUTES les API) :
 *   room = contextWindow − entrée_estimée − max(4096, 15 % de l'entrée)
 *   maxTokens envoyé = min(maxTokens demandé, max(1, room))
 * Sa marge est donc TOUJOURS ≥ 4096. La marge demandée ici (1 % de la fenêtre,
 * bornée à 1 024 … 4 096) lui est donc toujours INFÉRIEURE OU ÉGALE : notre
 * plafond ne peut jamais être plus bas que celui du SDK ⇒ jamais de « double
 * clamp » trop sévère. Il sert de (a) garde de DÉCLARATION (un `maxTokens` de
 * modèle ne peut pas dépasser la fenêtre — cas réel : un modèle dont le
 * `maxTokens` vaut la fenêtre entière) et (b) filet si le SDK cessait de clamper.
 *
 * ── DÉCISIONS UTILISATEUR (2027-01-01 22:32) ────────────────────────────────
 *   1. marge = clamp(1 % de la fenêtre, 1 024, 4 096) — 128 k → 1 280 ;
 *      256 k → 2 560 ; 1 M → 4 096 — SURCHARGEABLE par un réglage global ;
 *   2. `max_tokens` ABSENT ⇒ ne rien envoyer (rendre `null` : le fournisseur
 *      décide — on n'invente jamais un budget) ;
 *   3. fenêtre INCONNUE ⇒ ne rien clamper (ne jamais inventer une capacité) ;
 *   4. par défaut : plancher à 1 (jamais 0 ni négatif) — un budget de sortie
 *      nul n'a aucun sens et le champ absent laisserait le fournisseur envoyer
 *      autant qu'il veut.
 *
 * Fonctions PURES (aucune I/O) — testables seules (output-cap.test.ts).
 */

/** Part de la fenêtre laissée en marge (1 %). */
export const MARGE_RATIO = 0.01;
/** Plancher de la marge automatique (petites fenêtres). */
export const MARGE_MIN = 1024;
/** Plafond de la marge automatique (grandes fenêtres). */
export const MARGE_MAX = 4096;

/** Bornes du RÉGLAGE global de la marge (0 = aucune marge, valeur explicite). */
export const MARGE_REGLAGE_MIN = 0;
export const MARGE_REGLAGE_MAX = 65_536;

/** Marge automatique : clamp(1 % de la fenêtre, 1 024, 4 096). */
export function margeAutomatique(fenetre: number | null | undefined): number {
  if (typeof fenetre !== "number" || !Number.isFinite(fenetre) || fenetre <= 0) {
    // Fenêtre inconnue : la marge ne sert à rien (on ne clampe pas), on rend le
    // plancher pour rester une valeur exploitable.
    return MARGE_MIN;
  }
  return Math.min(MARGE_MAX, Math.max(MARGE_MIN, Math.ceil(fenetre * MARGE_RATIO)));
}

/**
 * Marge EFFECTIVE : le réglage global quand il est défini et valide, sinon le
 * calcul automatique. Un réglage absent/nul/invalide n'écrase rien.
 */
export function margeSortie(fenetre: number | null | undefined, margeReglee?: number | null): number {
  if (typeof margeReglee === "number" && Number.isFinite(margeReglee) && margeReglee >= 0) {
    return Math.min(MARGE_REGLAGE_MAX, Math.floor(margeReglee));
  }
  return margeAutomatique(fenetre);
}

/** Résultat du plafonnement d'un budget de sortie. */
export interface PlafondSortie {
  /**
   * Budget à ENVOYER, ou `null` quand il ne faut RIEN envoyer (champ omis —
   * décision 2). Jamais 0, jamais négatif.
   */
  maxTokens: number | null;
  /** Vrai quand la valeur a été ABAISSÉE par le plafond (diagnostic / journal). */
  plafonne: boolean;
}

export interface PlafondSortieArgs {
  /** Fenêtre de contexte du modèle (`contextWindow`). Inconnue ⇒ pas de clamp. */
  fenetre: number | null | undefined;
  /** Tokens d'ENTRÉE du tour courant (`session.getContextUsage().tokens`). */
  entree: number | null | undefined;
  /** Budget DEMANDÉ (le `maxTokens` du modèle). Absent ⇒ rien à envoyer. */
  maxDemande: number | null | undefined;
  /** Marge déjà résolue (prioritaire sur `margeReglee`). */
  marge?: number | null;
  /** Réglage global de la marge (absent ⇒ calcul automatique). */
  margeReglee?: number | null;
}

/**
 * `min(maxDemande, fenetre − entree − marge)`, jamais négatif.
 *
 *   - `maxDemande` absent/invalide ⇒ `{ maxTokens: null }` (ne rien envoyer) ;
 *   - `fenetre` inconnue ⇒ `maxDemande` tel quel (jamais inventer) ;
 *   - `entree` inconnue ⇒ comptée 0 (on garde la borne `fenetre − marge`) ;
 *   - reste ≤ 0 ⇒ 1 (plancher) et `plafonne: true`.
 */
export function plafonnerSortie(args: PlafondSortieArgs): PlafondSortie {
  const maxDemande = args.maxDemande;
  if (typeof maxDemande !== "number" || !Number.isFinite(maxDemande) || maxDemande <= 0) {
    return { maxTokens: null, plafonne: false };
  }
  const fenetre = args.fenetre;
  if (typeof fenetre !== "number" || !Number.isFinite(fenetre) || fenetre <= 0) {
    return { maxTokens: maxDemande, plafonne: false };
  }
  const entree =
    typeof args.entree === "number" && Number.isFinite(args.entree) && args.entree > 0 ? Math.floor(args.entree) : 0;
  const marge =
    typeof args.marge === "number" && Number.isFinite(args.marge) && args.marge >= 0
      ? Math.floor(args.marge)
      : margeSortie(fenetre, args.margeReglee);
  const plafond = Math.max(1, Math.floor(fenetre - entree - marge));
  const maxTokens = Math.min(Math.floor(maxDemande), plafond);
  return { maxTokens, plafonne: maxTokens < maxDemande };
}

// ── Indication AFFICHABLE du plafond (bibliothèque de modèles) ───────────────

/**
 * Ce que l'interface montre À CÔTÉ de la case « max tokens » d'un modèle.
 *
 * Aucune capacité n'est INVENTÉE : fenêtre inconnue ⇒ `plafond: null` (et
 * `sortieEffective` = la valeur saisie, telle quelle).
 */
export interface IndicationPlafond {
  /** Fenêtre de contexte connue du modèle (`null` = inconnue). */
  fenetre: number | null;
  /** Marge retirée de la fenêtre (`null` si la fenêtre est inconnue). */
  marge: number | null;
  /** D'où vient la marge : réglage global ou calcul automatique. */
  margeSource: "auto" | "reglee" | null;
  /** Plafond PAR DÉFAUT (entrée vide) : `fenêtre − marge`, jamais < 1. */
  plafond: number | null;
  /** Maximum EFFECTIF envoyé : `min(valeur saisie, plafond)`. */
  sortieEffective: number | null;
  /** Vrai quand la valeur saisie est ABAISSÉE par le plafond. */
  plafonne: boolean;
}

/**
 * Indication du plafond pour un modèle (fenêtre + budget saisi + réglage de
 * marge). **Délègue** le calcul à `margeSortie` + `plafonnerSortie` : c'est la
 * MÊME formule que le clamp appliqué à chaque requête (source unique).
 *
 * Convention identique à `plafonnerSortie` : `entree` inconnue → comptée 0, la
 * borne affichée est donc le maximum que la sortie pourrait prendre sur une
 * conversation VIDE (la limite réelle, plus basse, dépend de l'entrée du tour).
 */
export function indicationPlafond(args: {
  fenetre: number | null | undefined;
  maxTokens: number | null | undefined;
  margeReglee?: number | null;
}): IndicationPlafond {
  const demande =
    typeof args.maxTokens === "number" && Number.isFinite(args.maxTokens) && args.maxTokens > 0
      ? Math.floor(args.maxTokens)
      : null;
  const fenetre =
    typeof args.fenetre === "number" && Number.isFinite(args.fenetre) && args.fenetre > 0
      ? Math.floor(args.fenetre)
      : null;
  if (fenetre === null) {
    // Fenêtre inconnue : pas de plafond, aucun chiffre inventé.
    return { fenetre: null, marge: null, margeSource: null, plafond: null, sortieEffective: demande, plafonne: false };
  }
  const margeSource: "auto" | "reglee" =
    typeof args.margeReglee === "number" && Number.isFinite(args.margeReglee) && args.margeReglee >= 0
      ? "reglee"
      : "auto";
  const marge = margeSortie(fenetre, args.margeReglee);
  // Plafond = ce que le clamp donnerait sur une entrée VIDE avec un budget
  // « infini » → `fenêtre − marge` sans réécrire la formule ici.
  const plafond = plafonnerSortie({ fenetre, entree: 0, maxDemande: Number.MAX_SAFE_INTEGER, marge }).maxTokens ?? 1;
  if (demande === null) {
    return { fenetre, marge, margeSource, plafond, sortieEffective: null, plafonne: false };
  }
  const { maxTokens: sortieEffective, plafonne } = plafonnerSortie({ fenetre, entree: 0, maxDemande: demande, marge });
  return { fenetre, marge, margeSource, plafond, sortieEffective, plafonne };
}

// ── Détection de l'erreur fournisseur « max_tokens > fenêtre − entrée » ──────

/** Le message PARLE d'un budget de sortie (`max_tokens`, `max_output_tokens`…). */
const CHAMP_PLAFOND_RE =
  /max[_\s-]?(?:completion[_\s-]?tokens?|output[_\s-]?tokens?|new[_\s-]?tokens?|tokens?)|maxoutputtokens|maxcompletiontokens/i;

/** Le message PARLE de la fenêtre de contexte ou d'un dépassement de borne. */
const CONTEXTE_RE =
  /context[_\s-]?(?:window|length|limit|size)?|window|prompt (?:length|is too long)|input (?:length|tokens?)|too (?:large|long|big|many)|exceed|greater than|maximum (?:allowed|value)|above the maximum|invalid.{0,20}(?:length|maximum)/i;

/**
 * Motifs qui DISQUALIFIENT la détection : limite de DÉBIT / quota / erreur
 * transitoire. Un « rate limit: max tokens per minute exceeded » n'a rien à
 * voir avec la fenêtre de contexte (cf. `NON_OVERFLOW_PATTERNS` du SDK).
 */
const EXCLUSION_RE =
  /rate[_\s-]?limit|tokens? per (?:min(?:ute)?|second|hour|day)|too many requests|quota|throttl|overloaded|service unavailable|\b429\b|\b503\b|insufficient[_\s-]?quota|billing/i;

/**
 * Vrai si le message d'erreur fournisseur est du type « le budget de sortie
 * demandé dépasse ce qu'il reste de la fenêtre de contexte ».
 *
 * Exemples POSITIFS (réels) :
 *   - Anthropic : « input length and `max_tokens` exceed context limit:
 *     188240 + 21333 > 200000, decrease input length or `max_tokens` » ;
 *   - OpenAI    : « max_tokens is too large: 100000. This model supports at
 *     most 32768 completion tokens » ;
 *   - llama.cpp : « max_tokens exceeds the available context size ».
 *
 * Exemples NÉGATIFS : « This model's maximum context length is 128000 tokens »
 * (dépassement d'ENTRÉE, pas du budget de sortie), « rate limit: max tokens per
 * minute exceeded », « Invalid API key », « context_length_exceeded ».
 *
 * ⚠️ Volontairement PRUDENT : il faut la mention d'un champ `max_*tokens` ET
 * une mention de contexte/dépassement, et aucune mention de débit/quota.
 */
export function estErreurPlafondSortie(message: string | null | undefined): boolean {
  if (typeof message !== "string") return false;
  const text = message.trim();
  if (text === "") return false;
  if (EXCLUSION_RE.test(text)) return false;
  if (!CHAMP_PLAFOND_RE.test(text)) return false;
  return CONTEXTE_RE.test(text);
}

/**
 * Le champ de sortie peut-il être OMIS pour cette API ? (décision 3 : réessayer
 * une fois SANS le champ).
 *
 * Vrai seulement pour les API dont le constructeur de requête n'écrit le champ
 * que s'il est défini/positif (`if (options?.maxTokens)` dans pi-ai) :
 *   - `openai-completions`      → `max_tokens` / `max_completion_tokens` omis ;
 *   - `openai-responses`        → `max_output_tokens` omis ;
 *   - `azure-openai-responses` / `openai-codex-responses` → idem.
 * FAUX pour Anthropic / Bedrock / Google / Mistral : `max_tokens` y est
 * OBLIGATOIRE (ou écrit dès qu'il est défini, même à 0) — un réessai « sans le
 * champ » y serait invalide ; on ne tente donc rien (l'erreur remonte).
 */
export function champSortieOmissible(api: string | null | undefined): boolean {
  if (typeof api !== "string") return false;
  const a = api.trim().toLowerCase();
  return (
    a === "openai-completions" ||
    a === "openai-responses" ||
    a === "openai-codex-responses" ||
    a === "azure-openai-responses"
  );
}

/**
 * Décision du réessai UNE FOIS sans le champ de sortie (décision 3) — pure.
 *
 * Vrai seulement si : l'erreur est bien « max_tokens > fenêtre − entrée », le
 * champ peut être omis pour cette API, et le réessai n'a PAS déjà été consommé
 * pour ce tour. JAMAIS deux fois, JAMAIS sans erreur, JAMAIS en boucle.
 */
export function peutReessayerSansChamp(args: {
  errorMessage?: string | null;
  api?: string | null;
  dejaReessaye?: boolean;
}): boolean {
  if (args.dejaReessaye === true) return false;
  if (!champSortieOmissible(args.api)) return false;
  return estErreurPlafondSortie(args.errorMessage ?? "");
}
