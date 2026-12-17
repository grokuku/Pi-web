// Déclarations TypeScript pour la brique HolafLightbox (holaf-lib v0.2.0).
// Copie pinnée dans vendor/holaf — le fichier .js est du JS pur (sans types),
// on déclare ici l'API publique pour que tsc passe sans `any` implicite.
// API calquée sur js/holaf-lightbox.js (version 0.2.0) : visionneuse plein
// écran / inline générique et instanciable — `create(config)` → handle, média
// et viewport INJECTÉS (aucun import croisé : la brique ne connaît ni item
// métier, ni transport), clavier via `handleKey(e)` (l'hôte garde son propre
// écouteur), zoom/pan délégués à HolafViewport.

export type HolafLightboxMode = "zoom" | "fullscreen";

export interface HolafLightboxLabels {
  prev?: string;
  next?: string;
  close?: string;
  region?: string;
}

/** Contexte passé à `renderMedia` : l'hôte fabrique l'élément média. */
export interface HolafLightboxRenderContext {
  container: HTMLElement;
  item: unknown;
  mode: HolafLightboxMode;
  /** À appeler quand le média est prêt (`{ width, height }` → viewport). */
  onReady: (payload?: { width?: number; height?: number; fit?: boolean }) => void;
  signal: AbortSignal | undefined;
  viewport: HolafLightboxViewport | null;
  lightbox: HolafLightboxHandle;
  immediate: boolean;
  index: number;
}

export interface HolafLightboxRenderResult {
  el?: HTMLElement | null;
  elements?: HTMLElement[];
  destroy?: () => void;
}

/** Implémentation de viewport attendue (HolafViewport en pratique). */
export interface HolafLightboxViewport {
  setImageSize(w: number, h: number): void;
  fit(): void;
  getScale(): number;
  zoomBy(factor: number, clientX?: number, clientY?: number): void;
  setScale?(s: number, clientX?: number, clientY?: number): void;
  reset?(): void;
  destroy(): void;
}

export interface HolafLightboxViewportFactoryImpl {
  create(container: HTMLElement, opts?: Record<string, unknown>): HolafLightboxViewport;
}

/** Conteneurs fournis par l'hôte (sinon la brique crée son overlay). */
export interface HolafLightboxViewConfig {
  container?: HTMLElement | null;
  display?: string;
  transition?: number;
  chrome?: boolean | Record<string, unknown>;
}

export interface HolafLightboxConfig {
  host?: HTMLElement | null;
  zIndex?: number;
  getId?: (item: unknown) => unknown;
  urlFor?: (item: unknown, size: "thumb" | "full") => string | null | undefined;
  renderMedia?: (ctx: HolafLightboxRenderContext) => HolafLightboxRenderResult | Promise<HolafLightboxRenderResult>;
  viewport?: HolafLightboxViewportFactoryImpl | null;
  viewportFactory?: (mode: HolafLightboxMode, container: HTMLElement, element: HTMLElement | null) => HolafLightboxViewport | null;
  viewportOptions?: Record<string, unknown> | ((mode: HolafLightboxMode, container: HTMLElement, element: HTMLElement | null) => Record<string, unknown>);
  views?: Partial<Record<HolafLightboxMode, HolafLightboxViewConfig>>;
  modes?: HolafLightboxMode[];
  preload?: number;
  preloadDebounce?: number;
  shouldPreload?: (item: unknown) => boolean;
  getColumnCount?: () => number;
  getIndex?: () => number;
  shouldHandleKey?: (e: KeyboardEvent) => boolean;
  beforeNavigate?: (dir: number, item: unknown, nextIndex: number) => boolean | "cancel" | "proceed" | Promise<boolean | "cancel" | "proceed">;
  labels?: HolafLightboxLabels;
  css?: { injectStyles?: boolean; nonce?: string | null };
  slideshow?: boolean | { duration?: number; transition?: number | null; random?: boolean; loop?: boolean; keyboard?: boolean };
  transition?: number;
  chrome?: boolean | { icons?: boolean; autoHide?: boolean; idleDelay?: number; fadeDuration?: number };
  onOpen?: (mode: HolafLightboxMode, item: unknown) => void;
  onClose?: (mode: HolafLightboxMode) => void;
  onNavigate?: (dir: number, item: unknown, index: number, grid: boolean) => void;
  onResume?: (mode: HolafLightboxMode, item: unknown) => void;
  onReady?: (mode: HolafLightboxMode, item: unknown, payload: Record<string, unknown>) => void;
  onError?: (mode: HolafLightboxMode, item: unknown, error: unknown) => void;
  onViewport?: (mode: HolafLightboxMode, instance: HolafLightboxViewport | null, element: HTMLElement | null) => void;
}

export interface HolafLightboxHandle {
  setItems(items: unknown[]): HolafLightboxHandle;
  setSource(collection: unknown): HolafLightboxHandle;
  current(): unknown;
  addView(mode: HolafLightboxMode | string, config?: HolafLightboxViewConfig): boolean;
  openZoom(item?: unknown, opts?: Record<string, unknown>): Promise<boolean>;
  openFullscreen(item?: unknown, opts?: Record<string, unknown>): Promise<boolean>;
  back(): boolean;
  close(): boolean;
  navigate(dir: number): Promise<boolean>;
  navigateGrid(dir: number): Promise<boolean>;
  mode(): HolafLightboxMode | string | null;
  isOpen(): boolean;
  zoomBy(factor: number): boolean;
  setZoom(scale: number, clientX?: number, clientY?: number): boolean;
  resetZoom(): boolean;
  startSlideshow(opts?: Record<string, unknown>): boolean;
  stopSlideshow(reason?: string): boolean;
  pauseSlideshow(): boolean;
  resumeSlideshow(): boolean;
  toggleSlideshow(opts?: Record<string, unknown>): boolean;
  isSlideshow(): boolean;
  isSlideshowPaused(): boolean;
  preload(): number;
  preloadAround(index?: number): void;
  /** Clavier de la brique (`Escape`, flèches, `+`/`-`/`0`, Entrée). */
  handleKey(e: KeyboardEvent): boolean;
  on(evt: string, cb: (payload: unknown, instance: HolafLightboxHandle) => void): () => void;
  off(evt: string, cb: (payload: unknown, instance: HolafLightboxHandle) => void): HolafLightboxHandle;
  destroy(): void;
}

export const HolafLightbox: {
  version: string;
  create(config?: HolafLightboxConfig): HolafLightboxHandle;
  getCss(): string;
  configure(opts?: { injectStyles?: boolean; nonce?: string | null }): void;
  setStyleNonce(nonce: string | null): void;
};
