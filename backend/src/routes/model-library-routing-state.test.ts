// ─────────────────────────────────────────────────────────────────────────────
// `GET /api/model-library/projects/:id/mode` → `routingState`
//
// L'interrupteur ROUTING de la barre du haut affiche « actif » UNIQUEMENT si le
// routage agit RÉELLEMENT. Cette suite verrouille les TROIS conditions que le
// moteur applique (`isRoutingActive` + garde de mode `harness`) et qui sont
// renvoyées par la route — sans quoi l'interface annoncerait un routage qui ne
// route pas :
//   1. `harness.routing.enabled` du projet ;
//   2. kill switch serveur `ROUTING_ENABLED` ;
//   3. mode effectif `harness`.
// ─────────────────────────────────────────────────────────────────────────────
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "p1";

const ROUTING = {
  enabled: true,
  trivial: { modelId: null },
  standard: { modelId: null },
  complex: { modelId: null },
  review: { modelId: null },
  reviewRiskThreshold: 0.5,
  confidenceThreshold: 0.6,
  classifierModelId: null,
  classifierType: "chat",
  systemOneModelId: null,
};

const { state } = vi.hoisted(() => ({
  state: {
    /** `harness.routing.enabled` stocké pour le projet. */
    configEnabled: true,
    /** Mode effectif renvoyé par la session (`getActiveMode`). */
    activeMode: "harness" as "code" | "harness",
  },
}));

vi.mock("../pi/model-library.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pi/model-library.js")>()),
  loadModelLibrary: vi.fn(() => ({
    models: [],
    defaultModelId: null,
    projectModes: {
      [PROJECT_ID]: {
        code: { modelId: null },
        harness: {
          modelId: null,
          enabled: false,
          config: { agents: [], synthesize: true },
          routing: { ...ROUTING, enabled: state.configEnabled },
        },
        activeMode: state.activeMode,
      },
    },
  })),
}));

vi.mock("../pi/session.js", () => ({
  setModel: vi.fn(),
  setThinkingLevel: vi.fn(),
  reloadModelRegistry: vi.fn(),
  getModelRegistry: vi.fn(),
  getActiveMode: vi.fn(() => state.activeMode),
  applyModeToSession: vi.fn(async () => {}),
  reapplyAllSessions: vi.fn(),
  getSession: vi.fn(),
  compactSession: vi.fn(),
}));

import router from "./model-library.js";

function getMode(): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const req: any = { method: "GET", url: `/projects/${PROJECT_ID}/mode`, headers: {}, query: {}, params: { projectId: PROJECT_ID } };
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: any) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    (router as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

const savedEnv = process.env.ROUTING_ENABLED;

beforeEach(() => {
  state.configEnabled = true;
  state.activeMode = "harness";
  delete process.env.ROUTING_ENABLED;
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env.ROUTING_ENABLED;
  else process.env.ROUTING_ENABLED = savedEnv;
});

describe("GET /mode — routingState : les 3 conditions du routage RÉEL", () => {
  it("config armée + kill switch ouvert + mode harness → active:true", async () => {
    const res = await getMode();
    expect(res.status).toBe(200);
    expect(res.body.routingState).toEqual({
      configEnabled: true,
      globalEnabled: true,
      activeMode: "harness",
      active: true,
      blockedByServerConfig: false,
    });
  });

  it("mode harness mais `routing.enabled=false` → active:false (rien n'est routé)", async () => {
    state.configEnabled = false;
    const res = await getMode();
    expect(res.body.activeMode).toBe("harness");
    expect(res.body.routingState.configEnabled).toBe(false);
    expect(res.body.routingState.active).toBe(false);
  });

  it("kill switch serveur coupé → active:false + blockedByServerConfig:true", async () => {
    process.env.ROUTING_ENABLED = "false";
    const res = await getMode();
    expect(res.body.routingState.globalEnabled).toBe(false);
    expect(res.body.routingState.active).toBe(false);
    expect(res.body.routingState.blockedByServerConfig).toBe(true);
  });

  it("mode code → active:false même config armée et kill switch ouvert", async () => {
    state.activeMode = "code";
    const res = await getMode();
    expect(res.body.routingState.active).toBe(false);
    expect(res.body.routingState.blockedByServerConfig).toBe(false);
  });

  it("la config de mode reste renvoyée à plat (aucune régression du contrat existant)", async () => {
    const res = await getMode();
    expect(res.body.code).toEqual({ modelId: null });
    expect(res.body.harness.routing.enabled).toBe(true);
    expect(res.body.activeMode).toBe("harness");
  });
});
