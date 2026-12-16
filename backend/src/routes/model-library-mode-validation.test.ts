import { beforeEach, describe, expect, it, vi } from "vitest";

const { modelLibraryMock, sessionMock } = vi.hoisted(() => {
  // Bibliothèque de test : elle DOIT contenir les modèles utilisés par les cas
  // nominaux, car `PUT /mode` refuse désormais un `modelId` inconnu (400).
  const library = {
    models: [
      { id: "m-qwen", providerId: "p1", modelId: "qwen", name: "Qwen" },
      { id: "m-deepseek", providerId: "p1", modelId: "deepseek", name: "Deepseek" },
    ],
    defaultModelId: "m-qwen",
    projectModes: {},
  };
  return {
    modelLibraryMock: {
      loadModelLibrary: vi.fn(() => library),
      setProjectModeEnabled: vi.fn(),
      setProjectModeHarnessConfig: vi.fn(),
      setProjectRoutingConfig: vi.fn(),
      // Ne JAMAIS laisser la fonction réelle écrire sur disque : elle sauvegarde
      // la bibliothèque qu'on vient de charger (mockée).
      setProjectModeModel: vi.fn(() => library),
    },
    sessionMock: {
      applyModeToSession: vi.fn(async () => {}),
      // Le mode ACTIF du projet, tel que le voit l'UI (GET /mode).
      getActiveMode: vi.fn(() => "code"),
    },
  };
});

vi.mock("../pi/model-library.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pi/model-library.js")>()),
  ...modelLibraryMock,
}));

vi.mock("../pi/session.js", () => ({
  setModel: vi.fn(),
  setThinkingLevel: vi.fn(),
  reloadModelRegistry: vi.fn(),
  getModelRegistry: vi.fn(),
  getActiveMode: sessionMock.getActiveMode,
  applyModeToSession: sessionMock.applyModeToSession,
  reapplyAllSessions: vi.fn(),
  getSession: vi.fn(),
  compactSession: vi.fn(),
}));

import router from "./model-library.js";

function putMode(body: Record<string, unknown>) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = { method: "PUT", url: "/projects/p1/mode", body, headers: {}, query: {}, params: {} };
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: any) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    (router as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PUT /api/model-library/projects/:projectId/mode — champs harness", () => {
  it("refuse enabled/config/routing sans mode=harness au lieu de répondre 200 sans écrire", async () => {
    for (const mode of [undefined, "code"]) {
      for (const field of ["enabled", "config", "routing"]) {
        const res = await putMode({ ...(mode ? { mode } : {}), [field]: field === "enabled" ? true : {} });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("mode is required for enabled/config/routing");
        expect(res.body.code).toBe("MODEL_LIBRARY_MODE_REQUIRED");
      }
    }
    expect(modelLibraryMock.loadModelLibrary).not.toHaveBeenCalled();
    expect(modelLibraryMock.setProjectModeEnabled).not.toHaveBeenCalled();
    expect(modelLibraryMock.setProjectModeHarnessConfig).not.toHaveBeenCalled();
    expect(modelLibraryMock.setProjectRoutingConfig).not.toHaveBeenCalled();
  });
});

// ── Correctif « choisir un modèle change le modèle utilisé » ──
// Un `modelId` était écrit sur disque sans notifier la session en cours : le
// modèle choisi au sélecteur n'était posé qu'au message suivant (ou jamais,
// quand le routage écrasait la sélection).
describe("PUT /mode — propagation immédiate du modèle choisi à la session", () => {
  it("ré-applique le mode ACTIF quand un modelId est fourni (session re-pointée)", async () => {
    sessionMock.getActiveMode.mockReturnValue("code");

    const res = await putMode({ mode: "code", modelId: "m-qwen" });

    expect(res.status).toBe(200);
    expect(modelLibraryMock.setProjectModeModel).toHaveBeenCalledWith("p1", "code", "m-qwen");
    // applyModeToSession émet emitSessionUpdate (session.ts) → la barre de
    // statut se rafraîchit immédiatement.
    expect(sessionMock.applyModeToSession).toHaveBeenCalledTimes(1);
    expect(sessionMock.applyModeToSession).toHaveBeenCalledWith("code", "p1");
  });

  it("ne ré-applique RIEN quand le mode écrit n'est pas le mode actif", async () => {
    sessionMock.getActiveMode.mockReturnValue("code");

    const res = await putMode({ mode: "harness", modelId: "m-deepseek" });

    expect(res.status).toBe(200);
    expect(modelLibraryMock.setProjectModeModel).toHaveBeenCalledWith("p1", "harness", "m-deepseek");
    expect(sessionMock.applyModeToSession).not.toHaveBeenCalled();
  });

  it("ne ré-applique rien quand aucun modelId n'est fourni (activation/route seule)", async () => {
    sessionMock.getActiveMode.mockReturnValue("code");

    const res = await putMode({ mode: "code" });

    expect(res.status).toBe(200);
    expect(sessionMock.applyModeToSession).not.toHaveBeenCalled();
  });

  it("n'échoue pas route si aucune session n'est ouverte (applyModeToSession lève)", async () => {
    sessionMock.getActiveMode.mockReturnValue("code");
    sessionMock.applyModeToSession.mockRejectedValueOnce(new Error("No active Pi session"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await putMode({ mode: "code", modelId: "m-qwen" });

    expect(res.status).toBe(200);
    expect(modelLibraryMock.setProjectModeModel).toHaveBeenCalledWith("p1", "code", "m-qwen");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ── ③ Refus d'un `modelId` inconnu (lien projet↔modèle orphelin) ──
// Un `modelId` absent de la bibliothèque était écrit tel quel : la session
// retombait ensuite sur un modèle « unknown » et le SDK répondait « No API key
// found for the selected model ». La route refuse AVANT toute écriture.
describe("PUT /mode — validation du modelId contre la bibliothèque", () => {
  it("modelId INCONNU → 400 avec un message clair, ET RIEN n'est écrit", async () => {
    const res = await putMode({ mode: "code", modelId: "modele-fantome" });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain("modele-fantome");
    // Aucune écriture (ni modèle, ni enabled/config/routing).
    expect(modelLibraryMock.setProjectModeModel).not.toHaveBeenCalled();
    expect(modelLibraryMock.setProjectModeEnabled).not.toHaveBeenCalled();
    expect(modelLibraryMock.setProjectModeHarnessConfig).not.toHaveBeenCalled();
    expect(modelLibraryMock.setProjectRoutingConfig).not.toHaveBeenCalled();
    // Aucune propagation à la session.
    expect(sessionMock.applyModeToSession).not.toHaveBeenCalled();
  });

  it("modelId inconnu sur le mode harness → 400, rien n'est écrit", async () => {
    const res = await putMode({ mode: "harness", modelId: "modele-fantome" });

    expect(res.status).toBe(400);
    expect(modelLibraryMock.setProjectModeModel).not.toHaveBeenCalled();
  });

  it("modelId INCONNU + compactToFit → 400 AVANT toute compaction", async () => {
    const res = await putMode({ mode: "code", modelId: "modele-fantome", compactToFit: true });

    expect(res.status).toBe(400);
    expect(modelLibraryMock.setProjectModeModel).not.toHaveBeenCalled();
  });

  it("modelId VALIDE → 200 et le modèle est écrit", async () => {
    sessionMock.getActiveMode.mockReturnValue("code");

    const res = await putMode({ mode: "code", modelId: "m-qwen" });

    expect(res.status).toBe(200);
    expect(modelLibraryMock.setProjectModeModel).toHaveBeenCalledWith("p1", "code", "m-qwen");
  });

  it("modelId null → 200 (remise à zéro légitime, cf. deleteProvider)", async () => {
    const res = await putMode({ mode: "code", modelId: null });

    expect(res.status).toBe(200);
    expect(modelLibraryMock.setProjectModeModel).toHaveBeenCalledWith("p1", "code", null);
  });
});
