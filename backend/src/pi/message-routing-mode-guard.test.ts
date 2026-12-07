/**
 * Garde de MODE du routage au niveau MESSAGE — correctif « choisir un modèle
 * change réellement le modèle utilisé ».
 *
 * Bug constaté : avec `harness.enabled = false` (mode ROUTING éteint) mais
 * `harness.routing.enabled = true` (config laissée par un passage en harness),
 * `sendPrompt` appelait le routage pour CHAQUE message : la catégorie écrasait
 * le modèle du mode (`code.modelId`, celui du sélecteur) puis le bloc
 * « modèle du mode » était sauté (`routedModelApplied === true`). Les logs
 * montraient `route message → trivial` alors que le routage était éteint.
 *
 * Ce que cette suite verrouille :
 *   - en mode `code`, le routage n'est PAS décidé du tout (aucun `resolveRoute`,
 *     aucun classifieur) et le modèle retenu est `code.modelId` ;
 *   - en mode `harness`, le routage décide toujours (non-régression) ;
 *   - une slash-command n'est jamais routée.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "1ab95f0d-c4de-469f-8fbb-2ea1b6cadb1e";
const CODE_MODEL = "m-code-chosen";
const ROUTED_MODEL = "m-routed-fast";

const { routingSpy, library } = vi.hoisted(() => {
  const codeModel = "m-code-chosen";
  const routedModel = "m-routed-fast";
  const models = [
    { id: codeModel, providerId: "switchy", modelId: "Qwen4-35B-A3B-Balanced", name: "Qwen4 Balanced" },
    { id: routedModel, providerId: "switchy", modelId: "Deepseek-Fast", name: "Deepseek Fast" },
  ];
  const routing = {
    enabled: true, // ⚠️ config ORPHELINE : le routage est activé, le mode ne l'est pas
    trivial: { modelId: routedModel },
    standard: { modelId: routedModel },
    complex: { modelId: routedModel },
    review: { modelId: routedModel },
    reviewRiskThreshold: 0.5,
    confidenceThreshold: 0.6,
    classifierModelId: null,
    classifierType: "chat" as const,
    systemOneModelId: null,
  };
  return {
    routingSpy: { resolveRoute: vi.fn() },
    library: {
      models,
      defaultModelId: codeModel,
      projectModes: {
        "1ab95f0d-c4de-469f-8fbb-2ea1b6cadb1e": {
          code: { modelId: codeModel },
          harness: { modelId: routedModel, enabled: false, config: {}, routing },
          activeMode: "code",
        },
      },
    },
  };
});

vi.mock("./model-library.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./model-library.js")>()),
  loadModelLibrary: vi.fn(() => library),
}));

// La décision de routage est espionnée : c'est elle qui prouve que le routage
// n'est même pas CALCULÉ hors mode harness.
vi.mock("./routing.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./routing.js")>();
  routingSpy.resolveRoute = vi.fn(actual.resolveRoute) as any;
  return { ...actual, resolveRoute: routingSpy.resolveRoute };
});

import { getModeModel } from "./model-library.js";
import {
  needsModeModelApplied,
  routeMessageForMode,
  sendPrompt,
  shouldApplyMessageRouting,
} from "./session.js";

/** Session factice : elle porte le modèle ROUTÉ (état réel constaté en prod). */
function fakeState(currentModel: { provider: string; id: string } | null = { provider: "switchy", id: "Deepseek-Fast" }) {
  return {
    projectId: PROJECT_ID,
    activeMode: "code",
    harnessAborted: false,
    harnessSteerMessages: [],
    allowWebSearch: false,
    isStreaming: false,
    session: { model: currentModel, getContextUsage: () => ({ tokens: 0 }) },
  } as any;
}

const MESSAGE = "corrige le style du bouton dans la barre laterale";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("mode ROUTING éteint (activeMode = code) — le routage ne s'applique pas", () => {
  it("la garde ferme le routage pour un message normal", () => {
    expect(shouldApplyMessageRouting(MESSAGE, "code")).toBe(false);
    expect(shouldApplyMessageRouting(MESSAGE, "harness")).toBe(true);
  });

  it("⚠️ LE test du correctif : routing.enabled=true MAIS activeMode=code → aucun routage décidé", async () => {
    const state = fakeState();
    // Preuve que la config de routage serait bien ACTIVE si le mode le permettait.
    expect(library.projectModes[PROJECT_ID].harness.routing.enabled).toBe(true);

    const routed = await routeMessageForMode(MESSAGE, PROJECT_ID, state, "code");

    expect(routed).toBe(false);
    expect(routingSpy.resolveRoute).not.toHaveBeenCalled();
    expect(state.lastRoute).toBeUndefined();
  });

  it("le modèle appliqué est celui du mode (code.modelId), pas le modèle routé", async () => {
    const state = fakeState(); // session encore sur le modèle ROUTÉ (Deepseek-Fast)
    const routed = await routeMessageForMode(MESSAGE, PROJECT_ID, state, "code");
    expect(routed).toBe(false);

    // Bloc « modèle du mode » de sendPrompt : il s'exécute et ré-applique.
    const desired = getModeModel(library as any, PROJECT_ID, "code");
    expect(desired?.modelId).toBe("Qwen4-35B-A3B-Balanced");
    expect(desired?.id).toBe(CODE_MODEL);
    expect(needsModeModelApplied(desired, state.session.model)).toBe(true);
    // Le modèle routé, lui, n'est PAS celui de la sélection utilisateur.
    expect(desired?.modelId).not.toBe("Deepseek-Fast");
  });

  it("une slash-command n'est jamais routée, même en mode harness", async () => {
    const state = fakeState();
    expect(await routeMessageForMode("/model", PROJECT_ID, state, "harness")).toBe(false);
    expect(routingSpy.resolveRoute).not.toHaveBeenCalled();
  });
});

describe("mode ROUTING actif (activeMode = harness) — non-régression : le routage décide", () => {
  it("le routage est bien calculé et pose la catégorie + le modèle de la catégorie", async () => {
    const state = fakeState({ provider: "switchy", id: "Deepseek-Fast" });

    const routed = await routeMessageForMode(MESSAGE, PROJECT_ID, state, "harness");

    expect(routed).toBe(true);
    expect(routingSpy.resolveRoute).toHaveBeenCalledTimes(1);
    expect(state.lastRoute).toBeDefined();
    // Catégorie décidée par le routage (peu importe laquelle ici : les 4
    // catégories pointent sur le même modèle) et modèle routé appliqué.
    expect(["trivial", "standard", "complex", "review"]).toContain(state.lastRoute.category);
    const routing = library.projectModes[PROJECT_ID].harness.routing;
    expect((routing as any)[state.lastRoute.category].modelId).toBe(ROUTED_MODEL);
    // La session porte le modèle routé (déjà posé → applyMessageRouting a
    // court-circuité le setModel sans changer de modèle).
    expect(state.session.model.id).toBe("Deepseek-Fast");
    expect(state.lastRoute.thinkingLevel).toBeUndefined();
  });

  it("le kill switch projet reste respecté (routing.enabled=false → pas de routage)", async () => {
    library.projectModes[PROJECT_ID].harness.routing.enabled = false;
    try {
      const state = fakeState();
      expect(await routeMessageForMode(MESSAGE, PROJECT_ID, state, "harness")).toBe(false);
      expect(state.lastRoute).toBeUndefined();
    } finally {
      library.projectModes[PROJECT_ID].harness.routing.enabled = true;
    }
  });
});

describe("needsModeModelApplied — décision pure de ré-application", () => {  it("ré-applique quand la session porte un autre modèle ou aucun modèle", () => {
    const desired = { providerId: "switchy", modelId: "Qwen4-35B-A3B-Balanced" };
    expect(needsModeModelApplied(desired, { provider: "switchy", id: "Deepseek-Fast" })).toBe(true);
    expect(needsModeModelApplied(desired, { provider: "autre", id: "Qwen4-35B-A3B-Balanced" })).toBe(true);
    expect(needsModeModelApplied(desired, null)).toBe(true);
    expect(needsModeModelApplied(desired, { provider: "switchy", id: "Qwen4-35B-A3B-Balanced" })).toBe(false);
    expect(needsModeModelApplied(undefined, { provider: "switchy", id: "x" })).toBe(false);
  });
});

// Le backend n'expose pas de seam pour injecter une session factice dans
// `sessionsByProject` (cf. session-date-context.test.ts) : le CÂBLAGE de
// sendPrompt sur la garde est verrouillé structurellement, la logique elle-même
// étant couverte par les cas ci-dessus.
describe("câblage : sendPrompt passe par la garde de mode", () => {
  const src = sendPrompt.toString();

  it("sendPrompt route via routeMessageForMode + mode EFFECTIF du projet", () => {
    expect(src).toContain("routeMessageForMode(");
    expect(src).toContain("getEffectiveActiveMode(projectId)");
  });

  it("plus aucun appel direct du routage sans garde (l'ancien motif a disparu)", () => {
    expect(src).not.toContain(": await applyMessageRouting(message, projectId, state)");
    expect((src.match(/applyMessageRouting\(/g) ?? []).length).toBe(0);
  });
});
