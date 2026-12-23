/**
 * message-validation.test.ts — garde serveur du `message` (incident 2026-12-23
 * « messages sans contenu »).
 *
 * Volet A : la fonction pure `validateUserMessage` (règles de refus).
 * Volet B : le CÂBLAGE dans le handler WS `pi_prompt` / `pi_steer` d'index.ts
 * (le serveur Express/WS n'est pas instanciable en test : on verrouille la
 * présence et la forme des gardes dans la source, comme
 * project-id-no-fallback.test.ts).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateUserMessage } from "./message-validation.js";

const BACKEND_INDEX_SOURCE = readFileSync(
  fileURLToPath(new URL("../index.ts", import.meta.url)),
  "utf8",
);

describe("validateUserMessage — la fonction pure", () => {
  it("accepte un texte normal, STRICTEMENT inchangé", () => {
    const res = validateUserMessage("allo ?", undefined);
    expect(res).toEqual({ ok: true, message: "allo ?" });
  });

  it("refuse une chaîne VIDE (pas d'images)", () => {
    const res = validateUserMessage("", undefined);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toContain("texte vide");
  });

  it("refuse des ESPACES seuls (pas d'images)", () => {
    expect(validateUserMessage("   \n\t", undefined).ok).toBe(false);
  });

  it("refuse les images vides (tableau vide) comme absence d'image", () => {
    expect(validateUserMessage("", []).ok).toBe(false);
  });

  it("refuse un message non-chaîne (undefined, null, nombre, objet)", () => {
    for (const bad of [undefined, null, 42, {}, ["allo"]]) {
      const res = validateUserMessage(bad, undefined);
      expect(res.ok, `devrait refuser ${JSON.stringify(bad)}`).toBe(false);
      expect(res.ok === false && res.error).toContain("texte attendu");
    }
  });

  it("ACCEPTE un message vide accompagné d'au moins une image (pièce jointe seule)", () => {
    const res = validateUserMessage("", [{ data: "AAA", mimeType: "image/png" }]);
    expect(res).toEqual({ ok: true, message: "" });
  });

  it("accepte un message qui n'est pas du français, des emojis, une slash-command", () => {
    for (const text of ["/new", "📎 notes.txt", "ok"]) {
      const res = validateUserMessage(text, undefined);
      expect(res.ok).toBe(true);
      expect(res.ok === true && res.message).toBe(text);
    }
  });

  it("le libellé d'erreur est affichable (aucun contenu du message, aucune donnée sensible)", () => {
    const secret = "sk-secret-ne-doit-pas-fuiter";
    const res = validateUserMessage("", undefined);
    expect(res.ok).toBe(false);
    if (res.ok === false) {
      expect(res.error).not.toContain(secret);
      expect(res.error.length).toBeLessThan(200);
      expect(res.error).not.toContain("undefined");
    }
  });
});

describe("câblage WS — pi_prompt et pi_steer refusent un message vide", () => {
  it("les deux handlers appellent validateUserMessage(message, images)", () => {
    const calls = BACKEND_INDEX_SOURCE.match(/const msgCheck = validateUserMessage\(message, images\);/g) ?? [];
    expect(calls.length).toBe(2);
  });

  it("pi_prompt : refus EXPLICITE (erreur WS routée par projectId) avant sendPrompt", () => {
    expect(BACKEND_INDEX_SOURCE).toContain("pi_prompt refusé : message vide ou invalide");
    expect(BACKEND_INDEX_SOURCE).toContain(
      'ws.send(JSON.stringify({ type: "error", projectId: pid, error: msgCheck.error }));',
    );
    // Le prompt n'est armé qu'après la garde : on transmet le texte VALIDÉ.
    expect(BACKEND_INDEX_SOURCE).toContain(
      "const result = await sendPrompt(msgCheck.message, pid, images, msg.timeZone, clientMsgId);",
    );
  });

  it("pi_steer : plus de rejet SILENCIEUX (`!message` → return) ni de steer d'un texte non validé", () => {
    expect(BACKEND_INDEX_SOURCE).not.toContain("if (!getValidatedProject(pid) || !message) return;");
    expect(BACKEND_INDEX_SOURCE).toContain(
      "await steerPrompt(msgCheck.message, pid, images, msg.timeZone, clientMsgId);",
    );
  });

  it("pi_steer : une session idle est signalée (avertissement) au lieu d'être ignorée", () => {
    expect(BACKEND_INDEX_SOURCE).toContain('if (!isSessionStreaming(pid)) {');
    expect(BACKEND_INDEX_SOURCE).toContain("pi_steer reçu sur session idle — bascule sur prompt complet");
  });
});
