/**
 * message-validation.ts — garde serveur du `message` d'un `pi_prompt`/`pi_steer`.
 *
 * Module PUR (aucune I/O) : valide le texte utilisateur AVANT qu'il n'atteigne
 * la session SDK. Testable sans Express ni WebSocket.
 *
 * Incident 2026-12-23 (« messages sans contenu ») :
 *   1. un `pi_steer` envoyé sur une session IDLE était jeté en silence par le
 *      SDK, tandis que l'horodatage injecté avant restait persisté → le modèle
 *      ne voyait qu'un message user « [horodatage] … » (cf. `steerPrompt`) ;
 *   2. voie secondaire : `pi_prompt` n'était pas validé côté WS — un
 *      `message: ""` produisait `session.prompt("")`, soit un message user sans
 *      aucune parole (`_prepareRun` construit `{ type: "text", text: "" }`).
 *      Le frontend l'interdit déjà (`ChatView.handleSend`) ; le backend non.
 *
 * Règles :
 *  - `message` non-chaîne ⇒ refus ;
 *  - `message` vide (ou espaces seuls) SANS image ⇒ refus ;
 *  - `message` vide AVEC au moins une image ⇒ accepté : une pièce jointe seule
 *    est légitime. L'UI y ajoute normalement un libellé explicite
 *    (« [fichier joint sans texte : …] », cf. frontend/src/utils/
 *    attachment-message.ts), mais un client plus ancien peut ne pas le faire :
 *    on ne jette pas ses images pour autant ;
 *  - sinon accepté tel quel — le texte n'est JAMAIS réécrit ici.
 */

export type UserMessageCheck =
  | { ok: true; message: string }
  | { ok: false; error: string };

/**
 * Valide le texte d'un message utilisateur reçu par WebSocket.
 * Retourne `{ ok: true, message }` (texte inchangé) ou `{ ok: false, error }`
 * avec un message PRÊT À AFFICHER (aucune donnée sensible, aucun contenu).
 */
export function validateUserMessage(message: unknown, images?: unknown): UserMessageCheck {
  if (typeof message !== "string") {
    return {
      ok: false,
      error: "Message refusé : texte attendu (message manquant ou de type invalide).",
    };
  }
  const hasImages = Array.isArray(images) && images.length > 0;
  if (message.trim() === "" && !hasImages) {
    return {
      ok: false,
      error: "Message refusé : texte vide (rien à envoyer au modèle).",
    };
  }
  return { ok: true, message };
}
