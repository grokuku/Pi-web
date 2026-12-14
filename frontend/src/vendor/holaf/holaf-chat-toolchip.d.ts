// Déclarations TypeScript pour la brique HolafChatToolChip (holaf-lib v0.2.0).
// Copie pinnée dans vendor/holaf — le fichier .js est du JS pur (sans types),
// on déclare ici l'API publique pour que tsc --noEmit passe sans `any` implicite.
//
// Portée VOLONTAIREMENT PARTIELLE : Pi-Web n'utilise que le CŒUR PUR de la
// brique (regroupement ×N, libellé court, texte/troncature). La partie DOM de
// la 0.2.0 (createToolChip, wireToolChip, applyChipMerged, …) n'est PAS
// déclarée : Pi-Web garde ses composants React et n'instancie jamais la
// pastille. Toute adoption future du DOM devra ajouter ses déclarations ici.

/** Glyphe préfixant le texte d'une pastille (`chipText`), « ⚡ ». */
export const ACTION_ICON: string;

/** Nombre d'appels à partir duquel le compteur « ×N » apparaît (2). */
export const COUNT_MIN: number;

/** Troncature par défaut de `clipText` quand `max` n'est pas fourni. */
export const DEFAULT_CLIP_MAX: number;

/**
 * Entrée du regroupement — forme ACCEPTÉE, pas forme imposée : la brique lit
 * `label` (ou `text` à défaut), `count`, et un éventuel undo (`undo`, `undoId`,
 * `undoRestored`, `undoDead`). Une entrée `null`/`undefined`/`{}` (ou dont le
 * libellé est blanc) est une entrée NON-ACTION : elle coupe le groupe courant.
 */
export interface ToolChipEntry {
  label?: unknown;
  text?: unknown;
  count?: unknown;
  undo?: boolean;
  undoId?: unknown;
  undoRestored?: boolean;
  undoDead?: boolean;
}

/** Appel normalisé par la brique (`normalizeCall`). */
export interface ToolChipCall {
  label: string;
  count: number;
  undo: boolean;
}

/** Pastille regroupée produite par `groupToolCalls`. */
export interface ToolChipGroup extends ToolChipCall {
  /** Indice (inclus) de la première entrée d'origine couverte. */
  from: number;
  /** Indice (inclus) de la dernière entrée d'origine couverte. */
  to: number;
}

/**
 * Libellés INJECTABLES (aucune clé i18n dans la brique). Un libellé manquant,
 * vide ou qui lève retombe sur le défaut anglais de la brique.
 */
export interface ToolChipLabels {
  /** « ⚡ read_file ×3 » — reçoit le libellé DÉJÀ préfixé et le compte. */
  actionCount?: (params: { label: string; count: number }) => string;
  /** Texte affiché quand les arguments sont absents. */
  noArgs?: string;
  /** Suffixe ajouté par `clipText` après troncature. */
  truncated?: string;
}

/** Deux entrées peuvent-elles fusionner ? Même libellé BRUT, aucun undo. */
export function canMerge(prev: ToolChipEntry | null | undefined, next: ToolChipEntry | null | undefined): boolean;

/**
 * Fusionne deux entrées (compteurs ADDITIONNÉS). Si la fusion est impossible,
 * renvoie l'entrée `prev` normalisée, ou `null` si `prev` n'est pas une action.
 */
export function mergeCalls(
  prev: ToolChipEntry | null | undefined,
  next: ToolChipEntry | null | undefined,
): ToolChipCall | null;

/**
 * Réduit une SÉQUENCE d'entrées en pastilles regroupées : seuls des appels
 * identiques CONSÉCUTIFS fusionnent, une entrée non-action (ou `null`) coupe
 * le groupe, une pastille portant un undo reste seule. `[]` si l'entrée n'est
 * pas un tableau.
 */
export function groupToolCalls(entries: ReadonlyArray<ToolChipEntry | null | undefined> | unknown): ToolChipGroup[];

/** Texte d'une pastille : `"⚡ libellé"`, plus `" ×N"` à partir de `COUNT_MIN`. */
export function chipText(label: unknown, count?: unknown, labels?: ToolChipLabels): string;

/**
 * Libellé COURT (2-3 mots) via une TABLE injectable (objet `{ read_file: "read" }`
 * ou fonction `(name) => string`). Valeur absente/vide → le NOM D'ORIGINE
 * (jamais de chaîne vide).
 */
export function shortToolLabel(
  name: unknown,
  table?: Record<string, string> | ((name: string) => string),
): string;

/**
 * Tronque un texte pour l'AFFICHAGE : `max` non numérique ou ≤ 0 → défaut.
 * Le rendu ne dépasse jamais `max` + suffixe de troncature.
 */
export function clipText(value: unknown, max?: number, labels?: ToolChipLabels): string;

/** Version de la brique (0.2.0) — doit correspondre à holaf-manifest.json. */
export const VERSION: string;
