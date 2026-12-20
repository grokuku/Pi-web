// Déclarations TypeScript pour la brique HolafCharts (holaf-lib v0.6.0).
// Copie pinnée dans vendor/holaf — le fichier .js est du JS pur (sans types),
// on déclare ici l'API publique pour que tsc passe sans `any` implicite.
// API calquée sur js/holaf-charts.js (version 0.6.0) : les SIX constructeurs
// (barsStacked / barsGrouped / stackedArea / lines / hbars / pie), leurs options
// communes, le handle { el, svg, update, destroy } et l'exposition globale window.
//
// 0.6.0 : NOUVEAU constructeur `barsGrouped` (type interne "grouped") + option
// `yCap` (échelle plafonnée → barre tronquée `.holaf-chart__bar--clipped` avec sa
// valeur réelle « … ↑ » et entrée de légende « échelle plafonnée ») ; sur `lines`
// à axe double (`axes.right`), les libellés des deux axes Y prennent la couleur
// de leur série. Aucun type existant ne change de rendu.
// 0.5.0 : `legend.position` accepte "left" | "right" (colonne hors du <svg>,
// conteneur flex horizontal) et `lines` accepte `area`, `points`, `smooth`.
//
// NB : la brique expose le numéro de version sous la clé `version` (minuscules)
// — sur le singleton ET sur le handle — et non `VERSION` comme HolafTokens.
// On déclare donc `version` tel quel : déclarer un `VERSION` inexistant
// produirait `undefined` au runtime.

/** Tons standard de la brique (repli hex obligatoire côté CSS). */
export type HolafChartTone = "ok" | "warn" | "danger" | "accent";

/** Nom de ton OU couleur CSS brute (hex, rgb(), oklch(), currentColor…). */
export type HolafChartColor = HolafChartTone | (string & {});

/** Une valeur de donnée : `null`/`undefined`/`""` produisent un TROU. */
export type HolafChartValue = number | string | null | undefined;

export interface HolafChartSeries {
  /** Nom affiché en légende et dans l'infobulle. */
  name?: string;
  /** Ton de la série (défaut `accent`). */
  tone?: HolafChartTone;
  /** Une valeur par libellé ; trous = pas de barre / de segment. */
  values?: HolafChartValue[];
  /** Courbe en pointillés (`lines` uniquement). */
  dashed?: boolean;
}

export interface HolafChartLegendOptions {
  /**
   * Position de la légende HTML dans le conteneur (défaut `bottom`).
   * `left` / `right` (0.5.0) : colonne de légende HORS du `<svg>`, conteneur en
   * flex horizontal (le `<svg>` garde 55 % de largeur au moins, la colonne est
   * plafonnée à 40 % et c'est elle seule qui défile). La police reste en px
   * réels : la conversion de `fontSizePx` se fait sur la largeur du `<svg>`.
   */
  position?: "top" | "bottom" | "left" | "right";
}

export interface HolafChartTooltipOptions {
  /**
   * Format d'une ligne d'infobulle. Prime sur `format` du graphique ;
   * `unit` n'est PAS ajouté automatiquement à ce que renvoie `format`.
   */
  format?: (value: number, seriesName: string, label: string) => string;
  /** `index` (défaut) : toutes les séries de l'index ; `nearest` : la plus proche. */
  mode?: "index" | "nearest";
}

export interface HolafChartAxes {
  /** Sur-titre de l'axe gauche (`lines` uniquement). */
  left?: string;
  /** Sur-titre de l'axe droit — ACTIVE un second axe pour `series[1]`. */
  right?: string;
}

/** Options acceptées par les cinq constructeurs. */
export interface HolafChartOptions {
  /** Libellés de l'axe X, dans l'ordre des données (défaut : "1", "2", …). */
  labels?: Array<string | number>;
  /** Séries (barres empilées, aires, courbes). */
  series?: HolafChartSeries[];
  /** Valeurs (`hbars` et `pie`), une par libellé. */
  values?: HolafChartValue[];
  /** Libellé d'axe / unité, repris dans l'aria-label. */
  unit?: string;
  /** Format des graduations (défaut : fr-FR compact, 1 234 → « 1,2 k »). */
  format?: (n: number) => string;
  /** Nombre d'INTERVALLES de l'axe Y (défaut 4 ⇒ 5 graduations). */
  ticks?: number;
  /** Un libellé X tous les n points (défaut auto : ≤ 8 libellés). */
  labelEvery?: number;
  /** Description d'accessibilité (défaut : dérivée des données). */
  aria?: string;
  /** Hauteur du repère en unités viewBox, bornée 60…4000 (défaut 220). */
  height?: number;
  /** Taille du texte en PIXELS RÉELS (opt-in, bornée 8…48 ; conseillé 11). */
  fontSizePx?: number;
  /** Classe(s) ajoutée(s) au `<svg>`. */
  className?: string;
  /** Maximum de l'échelle (`hbars` uniquement). */
  max?: number;
  /**
   * `lines` (0.5.0) : aire sous la courbe. `true` ⇒ opacité 0,15 ; un nombre ⇒
   * cette opacité, bornée 0…1 (0 ⇒ aucun remplissage). L'aire est fermée sur
   * la ligne de base et dessinée AVANT toutes les courbes.
   */
  area?: boolean | number;
  /**
   * `lines` (0.5.0) : marqueurs. `true` ⇒ rayon 3 unités ; un nombre ⇒ ce rayon,
   * borné 0…10 (0 ⇒ aucun marqueur). ESPACEMENT AUTOMATIQUE au-delà de 60
   * points finis par série (168 points ⇒ un marqueur sur ceil(168/60) = 3).
   */
  points?: boolean | number;
  /**
   * `lines` (0.5.0) : lissage. `true` ⇒ tension 0,4 ; un nombre ⇒ tension bornée
   * 0…1 (0 ⇒ segments droits). ABSENT ⇒ segments droits (tracé 0.4.0).
   */
  smooth?: boolean | number;
  /**
   * `barsGrouped` (0.6.0) : plafond de l'échelle Y (nombre fini > 0) — l'axe
   * s'arrête exactement à cette valeur (graduations = yCap / `ticks`) et une
   * valeur qui la dépasse est dessinée en barre TRONQUÉE avec sa valeur réelle
   * écrite au-dessus (`format(v) + " ↑"`). Absent ⇒ échelle ronde habituelle,
   * aucune troncature.
   */
  yCap?: number;
  /** Sur-titres d'axes (`lines` uniquement ; `right` active un 2ᵉ axe). */
  axes?: HolafChartAxes;
  /** Couleur par barre / part (`hbars`, `pie`) : ton ou couleur CSS brute. */
  colors?: HolafChartColor[];
  /** Légende HTML dans le conteneur (défaut `false` : rien n'est rendu). */
  legend?: boolean | HolafChartLegendOptions;
  /** Infobulle au survol / au clavier (défaut `false` : aucun écouteur). */
  tooltip?: boolean | HolafChartTooltipOptions;
  /** `pie` : `true` = anneau (42 % du rayon) ; nombre = épaisseur 5…95 %. */
  donut?: boolean | number;
  /** `pie` : écrit les pourcentages, masqués sous 5 % (défaut `true`). */
  showPercent?: boolean;
  /** `false` : n'injecte aucun `<style>` (l'hôte sert `getCss()`). */
  injectStyles?: boolean;
  /** Nonce CSP du `<style>` injecté (prime sur `setStyleNonce`). */
  nonce?: string | null;
}

/** Panneau HTML d'infobulle créé dans le conteneur (mode `tooltip`). */
export interface HolafChartTooltipPanel {
  el: HTMLElement;
  /** Affiche / masque le panneau pour un index donné. */
  show(index: number): void;
  hide(): void;
  destroy(): void;
  [key: string]: unknown;
}

/** Géométrie interne du dernier rendu (unités viewBox). */
export interface HolafChartGeometry {
  plotX?: number;
  plotY?: number;
  plotW?: number;
  plotH?: number;
  [key: string]: unknown;
}

/** Échelle du dernier rendu. */
export interface HolafChartScale {
  max?: number;
  step?: number;
  inner?: number;
  [key: string]: unknown;
}

/**
 * Handle commun aux SIX constructeurs.
 * Le `<svg>` n'est JAMAIS recréé par `update()` (aucun clignotement).
 */
export interface HolafChartHandle {
  /** Type rendu. */
  type: HolafChartType;
  /** Conteneur fourni par l'hôte (la brique n'y met que son `<svg>` et la légende). */
  el: HTMLElement;
  /** Élément `<svg>` du graphique. */
  svg: SVGSVGElement;
  /** Re-rend avec les options FUSIONNÉES (`next` prime), dans le MÊME `<svg>`. */
  update(next?: HolafChartOptions): HolafChartHandle;
  /** Retire le `<svg>`, libère le `<style>` partagé. Idempotent. */
  destroy(): void;
  /** Numéro de version de la brique (`"0.6.0"`). */
  version: string;
  /** `true` si au moins une valeur a été ramenée à 0 ou était non finie. */
  invalid: boolean;
  /** Nombre de valeurs invalides rencontrées au dernier rendu. */
  invalidCount: number;
  /** Nombre de rendus effectués (diagnostic anti-boucle de ResizeObserver). */
  renderCount: number;
  /** Observateur de taille interne — `null` hors mode `fontSizePx`. */
  observer: ResizeObserver | null;
  /** Élément HTML de la légende — `null` si `legend` n'est pas demandé. */
  legend: HTMLElement | null;
  /** Panneau d'infobulle — `null` si `tooltip` n'est pas demandé. */
  tooltip: HolafChartTooltipPanel | null;
  /** Texte courant annoncé par la région aria-live — `null` sans infobulle. */
  tooltipText: string | null;
  /** État normalisé du dernier rendu (inspection / tests). */
  spec: Record<string, unknown> | null;
  /** Géométrie du dernier rendu. */
  geometry: HolafChartGeometry | null;
  /** Échelle du dernier rendu. */
  scale: HolafChartScale | null;
  /** Libellés X effectivement dessinés au dernier rendu. */
  xLabels?: string[];
}

export type HolafChartType = "bars" | "grouped" | "area" | "lines" | "hbars" | "pie";

export interface HolafChartsConfigureOptions {
  /** `false` : désactive globalement l'injection du `<style>` partagé. */
  injectStyles?: boolean;
  /** Nonce CSP global ; `null`/`""` le réinitialise. */
  nonce?: string | null;
}

export interface HolafChartsApi {
  /** Numéro de version de la brique (`"0.6.0"`). */
  readonly version: string;
  /** Barres empilées. */
  barsStacked(el: HTMLElement, options?: HolafChartOptions): HolafChartHandle;
  /**
   * Barres GROUPÉES (0.6.0) : plusieurs séries côte à côte dans la bande de
   * chaque catégorie (`series[0]` à gauche). `null` = trou (aucune barre).
   * `yCap` plafonne l'échelle (barre tronquée + valeur réelle au-dessus).
   */
  barsGrouped(el: HTMLElement, options?: HolafChartOptions): HolafChartHandle;
  /** Aires empilées (1 à 2 séries). */
  stackedArea(el: HTMLElement, options?: HolafChartOptions): HolafChartHandle;
  /** Courbes (`axes.right` active un 2ᵉ axe pour `series[1]`, libellés colorés par série). */
  lines(el: HTMLElement, options?: HolafChartOptions): HolafChartHandle;
  /** Barres horizontales. */
  hbars(el: HTMLElement, options?: HolafChartOptions): HolafChartHandle;
  /** Camembert / anneau (`donut`). */
  pie(el: HTMLElement, options?: HolafChartOptions): HolafChartHandle;
  /** CSS complet de la brique — pour le mode « fichier .css externe ». */
  getCss(): string;
  configure(options: HolafChartsConfigureOptions): void;
  /** Nonce CSP global (CSP stricte) ; `null` le réinitialise. */
  setStyleNonce(nonce: string | null): void;
  /** Noms de tons disponibles. */
  readonly tones: HolafChartTone[];
  /** Chaîne de couleur d'un ton : `var(--hc-…, var(--holaf-…, <hex>))`. */
  toneColor(tone: HolafChartTone | string): string;
  /** Largeur du repère interne en unités viewBox (1000). */
  readonly VIEW_WIDTH: number;
  /** Taille de texte recommandée en px réels pour `fontSizePx` (11). */
  readonly defaultFontSizePx: number;
}

export const HolafCharts: HolafChartsApi;

declare global {
  interface Window {
    /** La brique s'expose elle-même sur window au chargement (dual ESM + global). */
    HolafCharts?: HolafChartsApi;
  }
}
