// ── Texte du message UTILISATEUR envoyé au MODÈLE (pièces jointes) ─────────
// Module PUR (aucune I/O) : construit le `message` transmis à `pi_prompt`
// (`ChatView.handleSend`).
//
// ── Le défaut corrigé ici ─────────────────────────────────────────────────
// Quand l'utilisateur envoie un fichier SANS écrire de texte, le message
// transmis au modèle ne contenait QUE le bloc de références techniques
// (« 📎 **notes.txt** (id: <uuid>, 11 B) »). Le SDK en fait la SEULE part texte
// du message user (`_prepareRun` : `content: [{ type: "text", text }, ...images]`,
// pi-coding-agent dist/core/agent-session.js) : le modèle lit donc un message
// sans aucune parole utilisateur et commence par le commenter (« j'ai reçu un
// message vide ») avant de traiter le fichier.
//
// ── Choix retenu ────────────────────────────────────────────────────────────
// Le SDK n'accepte PAS de contenu sans part texte : `session.prompt(text, options)`
// construit TOUJOURS `{ type: "text", text }` (agent-session.js) et
// `agent.normalizePromptInput` fait de même pour une chaîne (agent.js). « Juste
// les pièces jointes, sans texte » est donc impossible sans modifier le SDK.
// ⇒ On préfixe le bloc de références d'un libellé EXPLICITE (« fichier joint
// sans texte : <noms> »). Le bloc de références est CONSERVÉ : il porte l'`id`
// attendu par le tool `analyze_file` (sans lui, un fichier non-image serait
// inexploitable).
//
// Invariants :
//  - avec du texte saisi : chaîne STRICTEMENT inchangée (`<refs>\n\n<texte>`) ;
//  - sans texte et sans pièce jointe : chaîne vide (l'appelant n'envoie rien) ;
//  - le libellé ne concerne QUE ce qui part au modèle — la bulle affichée, elle,
//    garde son placeholder « 📎 nom » (cf. `display` dans ChatView.handleSend).
//
// ── i18n ───────────────────────────────────────────────────────────────────
// Ce module est PUR (hors React) : il n'appelle JAMAIS `useTranslation()`. Le
// libellé est INJECTÉ par l'appelant (`ChatView.handleSend`) sous forme de
// fonctions de traduction résolues — même motif que `apiErrorLabels(t)
// (utils/model-library-api.ts). Le module reste donc testable sans React et
// `getT("fr")` / `getT("en")` suffisent dans les tests.

import type { TFunction } from "../i18n";

/** Vue minimale d'une référence d'attachement (cf. `attachmentRefs`). */
export interface AttachmentRefLike {
  id: string;
  name: string;
  category: string;
  size: number;
}

/** Icône d'une référence : identique à celle du bloc envoyé historiquement. */
export function attachmentRefIcon(category: string): string {
  return category === "image"
    ? "🖼️"
    : category === "pdf"
      ? "📄"
      : category === "audio"
        ? "🎵"
        : category === "video"
          ? "🎬"
          : "📎";
}

/** Bloc de références d'attachement (une ligne par fichier). */
export function buildAttachmentRefBlock(
  refs: AttachmentRefLike[],
  formatSize: (bytes: number) => string,
): string {
  return refs
    .map((a) => `${attachmentRefIcon(a.category)} **${a.name}** (id: ${a.id}, ${formatSize(a.size)})`)
    .join("\n");
}

/**
 * Libellés du cas « fichier(s) joint(s) sans texte saisi » : singulier et
 * pluriel, chacun recevant la liste des noms déjà jointe ("a.txt, b.txt").
 */
export interface AttachmentLabelParts {
  one: (names: string) => string;
  many: (names: string) => string;
}

/**
 * Résout les libellés i18n depuis le `t` de l'appelant (clés
 * `chat.attachmentsOnly.one` / `.many`, formes fonctionnelles des dictionnaires).
 */
export function attachmentLabelParts(t: TFunction): AttachmentLabelParts {
  return {
    one: (names: string) => t("chat.attachmentsOnly.one", names),
    many: (names: string) => t("chat.attachmentsOnly.many", names),
  };
}

/**
 * Libellé explicite du cas « fichier(s) sans texte saisi » : dit au modèle que
 * l'utilisateur n'a écrit AUCUNE parole (seulement joint des fichiers).
 */
export function buildAttachmentsOnlyLabel(
  refs: AttachmentRefLike[],
  labels: AttachmentLabelParts,
): string {
  const names = refs.map((r) => r.name).join(", ");
  return refs.length > 1 ? labels.many(names) : labels.one(names);
}

/**
 * Texte du message utilisateur transmis au modèle.
 *  - pas de pièce jointe → le texte saisi tel quel (inchangé) ;
 *  - texte + pièces jointes → `<refs>\n\n<texte>` (inchangé) ;
 *  - pièces jointes seules → `<libellé explicite>\n<refs>` (jamais un bloc de
 *    références seul, qui serait lu comme un message vide).
 *
 * `labels` : libellés i18n du cas « pièces jointes sans texte » (cf.
 * `attachmentLabelParts(t)`), fournis par l'appelant.
 */
export function buildUserMessageText(
  text: string,
  refs: AttachmentRefLike[],
  formatSize: (bytes: number) => string,
  labels: AttachmentLabelParts,
): string {
  const typed = typeof text === "string" ? text : "";
  if (refs.length === 0) return typed;
  const refBlock = buildAttachmentRefBlock(refs, formatSize);
  return typed.trim()
    ? `${refBlock}\n\n${typed}`
    : `${buildAttachmentsOnlyLabel(refs, labels)}\n${refBlock}`;
}
