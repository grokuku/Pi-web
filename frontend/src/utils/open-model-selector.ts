/**
 * Demande d'ouverture du SÉLECTEUR DE MODÈLE (contrôle unique de la barre du
 * haut, `ModelQuickSwitch`), depuis n'importe où dans l'interface — typiquement
 * la barre de statut quand elle signale « Modèle introuvable — choisir un
 * modèle ».
 *
 * Pourquoi un CustomEvent (même motif que `utils/preview-mode.ts`) : la barre de
 * statut est un composant frère du header, sans parent commun porteur de l'état
 * d'ouverture du menu. Un événement global évite de faire remonter un état
 * d'interface dans `App`.
 */

export const OPEN_MODEL_SELECTOR_EVENT = "pi-web-open-model-selector";

/** Demande l'ouverture du sélecteur de modèle (sans effet si personne n'écoute). */
export function requestOpenModelSelector(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_MODEL_SELECTOR_EVENT));
}

/**
 * S'abonne aux demandes d'ouverture du sélecteur. Renvoie la fonction de
 * désabonnement (à retourner depuis un `useEffect`).
 */
export function onOpenModelSelectorRequest(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = () => handler();
  window.addEventListener(OPEN_MODEL_SELECTOR_EVENT, listener);
  return () => window.removeEventListener(OPEN_MODEL_SELECTOR_EVENT, listener);
}
