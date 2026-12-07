/**
 * Repli EXPLICITE d'une catégorie de routage SANS modèle sur le MODÈLE PAR
 * DÉFAUT du projet (`projectModes[<id>].code.modelId`, celui du sélecteur de la
 * barre du haut ; à défaut le défaut de la bibliothèque).
 *
 * Comportement visé (décidé par l'utilisateur) : quand le routage est ACTIF
 * (mode `harness`), une catégorie peut rester vide — elle s'applique quand même,
 * avec le modèle par défaut. Avant, `applyMessageRouting` renvoyait `false` :
 * la session gardait le modèle du mode `harness` (l'orchestrateur), donc un
 * modèle que l'utilisateur n'avait pas choisi, et la catégorie ne s'appliquait
 * pas.
 *
 * Ce que cette suite verrouille :
 *   - catégorie vide → `pickRoutingDefaultModel` est consulté et le modèle
 *     retenu est `code.modelId`, PAS `harness.modelId` ni `defaultModelId` ;
 *   - `code.modelId` vide → repli sur le modèle par défaut de la bibliothèque ;
 *   - aucun modèle du tout → fail-safe historique (`false`, modèle du mode).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "6f0b6f0e-0d7a-4a8e-9f36-3c2f5a1d7b21";
const CHOSEN_MODEL = "m-defaut-choisi"; // projectModes[PROJECT_ID].code.modelId
const ORCH_MODEL = "m-orchestrateur"; // projectModes[PROJECT_ID].harness.modelId
const LIB_DEFAULT = "m-defaut-bibliotheque"; // library.defaultModelId

const { defaultModelSpy, library } = vi.hoisted(() => {
  const models = [
    { id: "m-defaut-choisi", providerId: "switchy", modelId: "Qwen4-35B-A3B-Balanced", name: "Qwen4 Balanced" },
    { id: "m-orchestrateur", providerId: "switchy", modelId: "Deepseek-Orchestrator", name: "Deepseek Orchestrator" },
    { id: "m-defaut-bibliotheque", providerId: "switchy", modelId: "Llama-Default", name: "Llama Default" },
  ];
  const routing = {
    enabled: true,
    // ⚠️ Les 4 catégories sont VIDES : c'est tout l'objet de cette suite.
    trivial: { modelId: null },
    standard: { modelId: null },
    complex: { modelId: null },
    review: { modelId: null },
    reviewRiskThreshold: 0.5,
    confidenceThreshold: 0.6,
    classifierModelId: null,
    classifierType: "chat" as const,
    systemOneModelId: null,
  };
  return {
    defaultModelSpy: { call: vi.fn() },
    library: {
      models,
      defaultModelId: "m-defaut-bibliotheque",
      projectModes: {
        "6f0b6f0e-0d7a-4a8e-9f36-3c2f5a1d7b21": {
          // `string | null` : la suite remet ce champ à null pour tester le repli.
          code: { modelId: "m-defaut-choisi" as string | null },
          harness: { modelId: "m-orchestrateur", enabled: false, config: {}, routing },
          activeMode: "harness",
        },
      },
    },
  };
});

vi.mock("./model-library.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./model-library.js")>()),
  loadModelLibrary: vi.fn(() => library),
}));

// Le repli est espionné : c'est lui qui prouve QUEL modèle par défaut est retenu.
vi.mock("./routing.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./routing.js")>();
  defaultModelSpy.call = vi.fn(actual.pickRoutingDefaultModel) as any;
  return { ...actual, pickRoutingDefaultModel: defaultModelSpy.call };
});

import { pickRoutingDefaultModel } from "./routing.js";
import { routeMessageForMode } from "./session.js";

function fakeState() {
  return {
    projectId: PROJECT_ID,
    activeMode: "harness",
    harnessAborted: false,
    harnessSteerMessages: [],
    allowWebSearch: false,
    isStreaming: false,
    // Session sur le modèle de l'ORCHESTRATEUR (modèle du mode harness) : sans
    // le repli, c'est lui qui resterait appliqué.
    session: {
      model: { provider: "switchy", id: "Deepseek-Orchestrator" },
      getContextUsage: () => ({ tokens: 0 }),
    },
  } as any;
}

const MESSAGE = "corrige le style du bouton dans la barre laterale";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("pickRoutingDefaultModel — modèle par défaut du PROJET", () => {
  it("privilégie code.modelId (le sélecteur), pas harness.modelId ni defaultModelId", () => {
    expect(pickRoutingDefaultModel(library as any, PROJECT_ID)?.id).toBe(CHOSEN_MODEL);
  });

  it("code.modelId vide → repli sur le modèle par défaut de la bibliothèque", () => {
    const pm = library.projectModes[PROJECT_ID];
    const saved = pm.code.modelId;
    pm.code.modelId = null;
    try {
      expect(pickRoutingDefaultModel(library as any, PROJECT_ID)?.id).toBe(LIB_DEFAULT);
    } finally {
      pm.code.modelId = saved;
    }
  });

  it("id de modèle périmé (introuvable) → repli sur le défaut de la bibliothèque", () => {
    const pm = library.projectModes[PROJECT_ID];
    const saved = pm.code.modelId;
    pm.code.modelId = "id-fantome";
    try {
      expect(pickRoutingDefaultModel(library as any, PROJECT_ID)?.id).toBe(LIB_DEFAULT);
    } finally {
      pm.code.modelId = saved;
    }
  });

  it("projet inconnu (aucune config) → défaut de la bibliothèque", () => {
    expect(pickRoutingDefaultModel(library as any, "projet-inconnu")?.id).toBe(LIB_DEFAULT);
  });
});

describe("routage actif + catégorie vide → le modèle par défaut est appliqué", () => {
  it("⚠️ LE test du correctif : la catégorie s'applique (routed=true) avec le modèle par défaut", async () => {
    const state = fakeState();
    // Preuve que les 4 catégories sont bien vides.
    const routing = library.projectModes[PROJECT_ID].harness.routing;
    expect(routing.trivial.modelId).toBeNull();
    expect(routing.review.modelId).toBeNull();

    const routed = await routeMessageForMode(MESSAGE, PROJECT_ID, state, "harness");

    // Avant le correctif : false → la session gardait le modèle de l'orchestrateur.
    expect(routed).toBe(true);
    expect(state.lastRoute).toBeDefined();
    // Le repli a bien été résolu par le helper, avec le projet courant.
    expect(defaultModelSpy.call).toHaveBeenCalledTimes(1);
    expect(defaultModelSpy.call).toHaveBeenCalledWith(library, PROJECT_ID);
    // …et le modèle retenu est bien celui du sélecteur (`code.modelId`).
    expect((defaultModelSpy.call.mock.results[0] as any)?.value?.id).toBe(CHOSEN_MODEL);
    expect(state.lastRoute.category).toBeTruthy();
  });

  it("aucun modèle du tout → fail-safe historique (routed=false, modèle du mode conservé)", async () => {
    const savedModels = library.models;
    const savedDefault = library.defaultModelId;
    const savedCode = library.projectModes[PROJECT_ID].code.modelId;
    (library as any).models = [];
    (library as any).defaultModelId = null;
    library.projectModes[PROJECT_ID].code.modelId = null;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const state = fakeState();
      expect(await routeMessageForMode(MESSAGE, PROJECT_ID, state, "harness")).toBe(false);
      expect(state.lastRoute).toBeUndefined();
    } finally {
      (library as any).models = savedModels;
      (library as any).defaultModelId = savedDefault;
      library.projectModes[PROJECT_ID].code.modelId = savedCode;
      warn.mockRestore();
    }
  });

  it("non-régression : en mode code, le repli n'est même pas consulté (routage gardé par le mode)", async () => {
    const state = fakeState();
    state.activeMode = "code";
    expect(await routeMessageForMode(MESSAGE, PROJECT_ID, state, "code")).toBe(false);
    expect(defaultModelSpy.call).not.toHaveBeenCalled();
  });
});
