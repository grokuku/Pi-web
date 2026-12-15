/**
 * ② Ne plus échouer en silence sur un « modèle fantôme ».
 *
 * Défaut d'origine : `applyModelAndThinking` faisait `if (!model) return;` (retour
 * MUET) et son `catch` avalait l'erreur (log seulement) ; `sendPrompt` journalisait
 * puis continuait. La session restait alors sur un modèle « unknown » et le SDK
 * répondait « No API key found for the selected model » — sans que rien, côté
 * interface, n'explique ce qui manquait.
 *
 * Cette suite verrouille :
 *   - `resolveSessionModelState` (pure) : les 3 cas de modèle non résolu
 *     (absent / fournisseur sentinelle `unknown` / absent de la bibliothèque) ;
 *   - `getSessionInfo` expose `modelResolved` + `modelError` (champs additifs) ;
 *   - `applyModeToSession` LÈVE quand aucun modèle n'est résolu (plus de retour muet) ;
 *   - `sendPrompt` LÈVE une erreur exploitable au lieu de laisser le SDK échouer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "5c1f0f0e-9d2b-4a71-9f5e-2b7a1c3d4e60";

const { libraryRef } = vi.hoisted(() => ({
  libraryRef: { current: null as any },
}));

vi.mock("./model-library.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./model-library.js")>()),
  // La bibliothèque réelle lit/écrit sur disque : on la remplace par une
  // référence mutable contrôlée par chaque test.
  loadModelLibrary: vi.fn(() => libraryRef.current),
}));

import { resolveSessionModelState } from "./model-library.js";
import {
  __setSessionStateForTests,
  applyModeToSession,
  getSessionInfo,
  sendPrompt,
} from "./session.js";

const MODEL = { id: "p1__qwen", providerId: "p1", modelId: "qwen", name: "Qwen" };

function library(models: any[] = [MODEL]) {
  return { models, defaultModelId: models[0]?.id, projectModes: {} };
}

/** Session factice minimale (la map des sessions est privée : seam de test). */
function fakeSession(model: any) {
  return {
    projectId: PROJECT_ID,
    cwd: "/tmp/projet-test",
    activeMode: "code",
    isStreaming: false,
    harnessAborted: false,
    harnessSteerMessages: [],
    allowWebSearch: false,
    unsubscribe: null,
    session: {
      sessionId: "sess-1",
      sessionFile: "/tmp/sess-1.jsonl",
      isStreaming: false,
      thinkingLevel: "off",
      model,
      messages: [],
      getContextUsage: () => ({ tokens: 10, contextPercent: 1, totalTokens: 10 }),
    },
  } as any;
}

beforeEach(() => {
  libraryRef.current = library();
});

afterEach(() => {
  __setSessionStateForTests(PROJECT_ID, null);
});

describe("resolveSessionModelState — les 3 cas de modèle fantôme", () => {
  it("modèle ABSENT → non résolu, message explicite", () => {
    const st = resolveSessionModelState(null, library() as any);
    expect(st.modelResolved).toBe(false);
    expect(st.modelError).toMatch(/Aucun modèle appliqué/);
  });

  it("fournisseur sentinelle `unknown` → non résolu (c'est CE cas qui produit « the selected model »)", () => {
    const st = resolveSessionModelState({ provider: "unknown", id: "qwen" }, library() as any);
    expect(st.modelResolved).toBe(false);
    expect(st.modelError).toMatch(/inconnu/i);
  });

  it("modèle absent de la bibliothèque (lien orphelin) → non résolu", () => {
    const st = resolveSessionModelState({ provider: "p1", id: "disparu" }, library() as any);
    expect(st.modelResolved).toBe(false);
    expect(st.modelError).toContain("disparu");
  });

  it("modèle présent dans la bibliothèque → résolu, sans message d'erreur", () => {
    const st = resolveSessionModelState({ provider: "p1", id: "qwen" }, library() as any);
    expect(st.modelResolved).toBe(true);
    expect(st.modelError).toBeUndefined();
  });

  it("bibliothèque VIDE → on ne condamne que l'absence et `unknown` (pas de faux « introuvable »)", () => {
    expect(resolveSessionModelState({ provider: "p1", id: "qwen" }, library([]) as any).modelResolved).toBe(true);
    expect(resolveSessionModelState({ provider: "unknown", id: "qwen" }, library([]) as any).modelResolved).toBe(false);
    expect(resolveSessionModelState(null, library([]) as any).modelResolved).toBe(false);
  });
});

describe("getSessionInfo — expose l'état de résolution (champs additifs)", () => {
  it("⚠️ `model == null` ⇒ `modelResolved: false` + `modelError`", () => {
    __setSessionStateForTests(PROJECT_ID, fakeSession(null));

    const info = getSessionInfo(PROJECT_ID) as any;

    expect(info).toBeTruthy();
    expect(info.model).toBeNull();
    expect(info.modelResolved).toBe(false);
    expect(typeof info.modelError).toBe("string");
    expect(info.modelError.length).toBeGreaterThan(0);
  });

  it("modèle `unknown` ⇒ `modelResolved: false`", () => {
    __setSessionStateForTests(PROJECT_ID, fakeSession({ provider: "unknown", id: "qwen", name: "Qwen" }));

    const info = getSessionInfo(PROJECT_ID) as any;

    expect(info.modelResolved).toBe(false);
    expect(info.modelError).toMatch(/inconnu/i);
  });

  it("modèle résolu ⇒ `modelResolved: true` (et les champs existants sont intacts)", () => {
    __setSessionStateForTests(
      PROJECT_ID,
      fakeSession({ provider: "p1", id: "qwen", name: "Qwen", contextWindow: 128000, reasoning: false }),
    );

    const info = getSessionInfo(PROJECT_ID) as any;

    expect(info.modelResolved).toBe(true);
    expect(info.modelError).toBeUndefined();
    expect(info.model).toMatchObject({ provider: "p1", id: "qwen", name: "Qwen" });
    expect(info.projectId).toBe(PROJECT_ID);
    expect(info.activeMode).toBe("code");
  });
});

describe("② plus de retour muet : le modèle non résolu LÈVE", () => {
  it("applyModeToSession lève quand aucun modèle n'est résolu (bibliothèque vide)", async () => {
    libraryRef.current = library([]);
    __setSessionStateForTests(PROJECT_ID, fakeSession(null));

    await expect(applyModeToSession("code", PROJECT_ID)).rejects.toThrow(/Aucun modèle résolu/);
  }, 20000);

  it("sendPrompt lève une erreur exploitable au lieu de laisser le SDK échouer", async () => {
    libraryRef.current = library([]);
    __setSessionStateForTests(PROJECT_ID, fakeSession(null));

    // La session factice n'expose AUCUN `prompt()` : si le code appelait le SDK,
    // on aurait un TypeError « prompt is not a function » — ce que le test
    // interdit explicitement ci-dessous.
    await expect(sendPrompt("bonjour", PROJECT_ID)).rejects.toThrow(/Aucun modèle appliqué/);
  }, 20000);

  it("sendPrompt refuse aussi un modèle `unknown` (jamais « No API key found for the selected model »)", async () => {
    // Bibliothèque vide : le bloc « sync model » ne tente pas d'appliquer un
    // modèle (aucun candidat), la garde finale juge donc le modèle de session.
    libraryRef.current = library([]);
    __setSessionStateForTests(PROJECT_ID, fakeSession({ provider: "unknown", id: "qwen" }));

    await expect(sendPrompt("bonjour", PROJECT_ID)).rejects.toThrow(/inconnu/i);
  }, 20000);
});
