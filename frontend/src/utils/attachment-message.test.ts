// ── Tests unitaires : message utilisateur (pièces jointes) ──────────────────
// Le module est PUR (hors React) : le libellé i18n lui est INJECTÉ par
// l'appelant (`ChatView.handleSend` → `attachmentLabelParts(t)`). On prouve ici
// que la traduction résolue est bien celle des dictionnaires, dans les DEUX
// langues, et que la formulation FRANÇAISE historique est inchangée
// (« [fichier joint sans texte : …] » / « [fichiers joints sans texte : …] »).
import { describe, expect, it } from "vitest";
import { getT } from "../i18n";
import {
  attachmentLabelParts,
  buildAttachmentsOnlyLabel,
  buildUserMessageText,
  type AttachmentRefLike,
} from "./attachment-message";

const ref = (name: string, category = "file"): AttachmentRefLike => ({
  id: `id-${name}`,
  name,
  category,
  size: 5,
});

const size = (n: number) => `${n} B`;

describe("attachment-message — libellé « sans texte » i18n", () => {
  it("FR : singulier et pluriel conservent la formulation historique", () => {
    const labels = attachmentLabelParts(getT("fr"));
    expect(buildAttachmentsOnlyLabel([ref("notes.txt")], labels)).toBe(
      "[fichier joint sans texte : notes.txt]",
    );
    expect(buildAttachmentsOnlyLabel([ref("a.txt"), ref("b.txt")], labels)).toBe(
      "[fichiers joints sans texte : a.txt, b.txt]",
    );
  });

  it("EN : singulier et pluriel viennent du dictionnaire anglais", () => {
    const labels = attachmentLabelParts(getT("en"));
    expect(buildAttachmentsOnlyLabel([ref("notes.txt")], labels)).toBe(
      "[file attached without text: notes.txt]",
    );
    expect(buildAttachmentsOnlyLabel([ref("a.txt"), ref("b.txt")], labels)).toBe(
      "[files attached without text: a.txt, b.txt]",
    );
  });

  it("les libellés sont bien résolus par le `t` fourni (aucun texte FR en dur)", () => {
    const labels = attachmentLabelParts(getT("en"));
    const label = buildAttachmentsOnlyLabel([ref("photo.png", "image")], labels);
    expect(label).not.toContain("sans texte");
    expect(label).toMatch(/^\[.+\]$/);
  });

  it("pièces jointes seules ⇒ libellé + bloc de références (id conservé)", () => {
    const labels = attachmentLabelParts(getT("fr"));
    const message = buildUserMessageText("   ", [ref("notes.txt")], size, labels);
    expect(message).toBe(
      "[fichier joint sans texte : notes.txt]\n📎 **notes.txt** (id: id-notes.txt, 5 B)",
    );
  });

  it("texte + pièces jointes ⇒ message inchangé (aucun libellé)", () => {
    const labels = attachmentLabelParts(getT("fr"));
    const message = buildUserMessageText("résume ce fichier", [ref("notes.txt")], size, labels);
    expect(message).toBe("📎 **notes.txt** (id: id-notes.txt, 5 B)\n\nrésume ce fichier");
  });

  it("sans pièce jointe ⇒ texte tel quel (ou vide)", () => {
    const labels = attachmentLabelParts(getT("fr"));
    expect(buildUserMessageText("bonjour", [], size, labels)).toBe("bonjour");
    expect(buildUserMessageText("", [], size, labels)).toBe("");
  });
});
