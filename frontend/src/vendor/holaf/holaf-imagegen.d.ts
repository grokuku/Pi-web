// Déclarations TypeScript pour la brique HolafImagegen (holaf-lib v0.1.0).
// Copie pinnée dans vendor/holaf — le fichier .js est du JS pur (sans types),
// on déclare ici l'API publique pour que tsc passe sans `any` implicite.
// API calquée sur js/holaf-imagegen.js (version 0.1.0) : cœur PUR (STATES,
// normalizeOptions, createState, reduce, canGenerate, composeRequest,
// normalizeResult, normalizeError), rendu DOM instanciable `create(container,
// options)` → handle, et exposition globale window.HolafImagegen.

/** États du panneau (liste fermée, gelée au runtime). */
export type HolafImagegenStatus = "idle" | "running" | "ready" | "error";

/** Un choix (format de sortie ou style / « workflow » de l'hôte). */
export interface HolafImagegenChoice {
  id: string;
  label: string;
  /** Format : largeur/hauteur (entiers positifs ; ignorés sinon). */
  width?: number;
  height?: number;
  ratio?: string;
  /** Style : description libre. */
  description?: string;
}

/** Libellés injectés par l'hôte (i18n de l'hôte). */
export interface HolafImagegenLabels {
  title?: string;
  scene?: string;
  scenePlaceholder?: string;
  format?: string;
  workflow?: string;
  generate?: string;
  cancel?: string;
  running?: string;
  ready?: string;
  open?: string;
  error?: string;
  imageAlt?: string;
}

/** Résultat normalisé affiché par le panneau. */
export interface HolafImagegenResult {
  url: string;
  caption: string;
  width: number | null;
  height: number | null;
}

/** Résultat ACCEPTÉ en entrée (chaîne = URL, ou objet). */
export type HolafImagegenResultInput =
  | string
  | {
      url?: string;
      src?: string;
      imageUrl?: string;
      caption?: string;
      width?: number | string;
      height?: number | string;
    };

/** Erreur normalisée (le `code` est rendu dans `data-code`). */
export interface HolafImagegenError {
  message: string;
  code: string;
}

export type HolafImagegenErrorInput =
  | string
  | Error
  | { message?: string; error?: string; code?: string };

/** État du panneau. */
export interface HolafImagegenState {
  status: HolafImagegenStatus;
  scene: string;
  format: string;
  workflow: string;
  result: HolafImagegenResult | null;
  error: HolafImagegenError | null;
}

/** Contexte passé à `compose`. */
export interface HolafImagegenComposeContext {
  scene: string;
  formatId: string;
  workflowId: string;
  format: HolafImagegenChoice | null;
  workflow: HolafImagegenChoice | null;
}

/** Contexte passé à `onGenerate`. */
export interface HolafImagegenGenerateContext {
  state: HolafImagegenState;
  signal: AbortSignal | null;
  instance: HolafImagegenHandle;
}

/**
 * Retour de `onGenerate` :
 *  - `Promise<result>` → resolve = `ready`, reject = `error` ;
 *  - objet résultat → `ready` immédiat ;
 *  - `false` → refus explicite (retour à `idle`) ;
 *  - `undefined` → le panneau reste en `running`, l'hôte pilote avec
 *    `setResult()` / `setError()`.
 */
export type HolafImagegenGenerateReturn =
  | Promise<HolafImagegenResultInput | void>
  | HolafImagegenResultInput
  | false
  | void
  | undefined;

/** Actions acceptées par le `reduce` pur. */
export type HolafImagegenAction =
  | { type: "scene" | "format" | "workflow"; value: string }
  | { type: "submit" }
  | { type: "success"; result: HolafImagegenResultInput }
  | { type: "failure"; error: HolafImagegenErrorInput; fallback?: string }
  | { type: "cancel" }
  | { type: "reset" };

export interface HolafImagegenOptions {
  formats?: Array<string | HolafImagegenChoice> | null;
  workflows?: Array<string | HolafImagegenChoice> | null;
  labels?: HolafImagegenLabels | null;
  scene?: string;
  format?: string;
  workflow?: string;
  /** Longueur max de la scène (défaut 2000, `0` = illimité). */
  maxSceneChars?: number | string;
  /** Composition métier de la demande (repli : la scène trimée). */
  compose?: (ctx: HolafImagegenComposeContext) => string;
  onGenerate?: (
    request: string,
    ctx: HolafImagegenGenerateContext,
  ) => HolafImagegenGenerateReturn;
  onSubmit?: (request: string, ctx: { state: HolafImagegenState; instance: HolafImagegenHandle }) => void;
  onOpenImage?: (result: HolafImagegenResult, ctx: { instance: HolafImagegenHandle }) => void;
  onCancel?: (ctx: { state: HolafImagegenState; instance: HolafImagegenHandle }) => void;
  css?: { injectStyles?: boolean; nonce?: string | null };
  injectStyles?: boolean;
  nonce?: string | null;
}

/** Évènements émis (`on(evt, cb)`). */
export type HolafImagegenEventName = "submit" | "ready" | "error" | "cancel" | "reset" | "open";

export interface HolafImagegenHandle {
  /** Élément racine `.holaf-imagegen` créé par la brique. */
  readonly el: HTMLElement;
  getState(): HolafImagegenState;
  setState(patch: Partial<HolafImagegenState> & { result?: HolafImagegenResultInput | null; error?: HolafImagegenErrorInput | null }): HolafImagegenHandle;
  setScene(value: string): HolafImagegenHandle;
  setFormat(value: string): HolafImagegenHandle;
  setWorkflow(value: string): HolafImagegenHandle;
  setResult(result: HolafImagegenResultInput): HolafImagegenHandle;
  setError(error: HolafImagegenErrorInput): HolafImagegenHandle;
  cancel(): HolafImagegenHandle;
  reset(): HolafImagegenHandle;
  getRequest(): string;
  focusScene(): HolafImagegenHandle;
  on(evt: HolafImagegenEventName | string, cb: (payload: unknown, instance: HolafImagegenHandle) => void): HolafImagegenHandle;
  off(evt: HolafImagegenEventName | string, cb?: (payload: unknown, instance: HolafImagegenHandle) => void): HolafImagegenHandle;
  destroy(): void;
}

export interface HolafImagegenOptionsNormalized {
  formats: HolafImagegenChoice[];
  workflows: HolafImagegenChoice[];
  labels: Required<HolafImagegenLabels>;
  maxSceneChars: number;
  scene: string;
  format: string;
  workflow: string;
  compose: ((ctx: HolafImagegenComposeContext) => string) | null;
  onGenerate: ((request: string, ctx: HolafImagegenGenerateContext) => HolafImagegenGenerateReturn) | null;
  onSubmit: ((request: string, ctx: { state: HolafImagegenState; instance: HolafImagegenHandle }) => void) | null;
  onOpenImage: ((result: HolafImagegenResult, ctx: { instance: HolafImagegenHandle }) => void) | null;
  onCancel: ((ctx: { state: HolafImagegenState; instance: HolafImagegenHandle }) => void) | null;
  injectStyles: boolean;
  nonce: string | null | undefined;
}

export const HolafImagegen: {
  version: string;
  STATES: readonly HolafImagegenStatus[];
  DEFAULT_LABELS: Required<HolafImagegenLabels>;
  create(container: HTMLElement | null, options?: HolafImagegenOptions): HolafImagegenHandle;
  // Cœur pur.
  normalizeOptions(rawOptions?: HolafImagegenOptions | null): HolafImagegenOptionsNormalized;
  createState(rawOptions?: HolafImagegenOptions | null): HolafImagegenState;
  reduce(state: HolafImagegenState, action: HolafImagegenAction): HolafImagegenState;
  canGenerate(state: HolafImagegenState | null): boolean;
  composeRequest(state: Partial<HolafImagegenState> | null, rawOptions?: HolafImagegenOptions | null): string;
  normalizeResult(raw: unknown): HolafImagegenResult | null;
  normalizeError(raw: unknown, fallbackMessage?: string): HolafImagegenError | null;
  // CSP / CSS externe.
  getCss(): string;
  configure(opts?: { injectStyles?: boolean; nonce?: string | null }): void;
  setStyleNonce(nonce: string | null): void;
};
