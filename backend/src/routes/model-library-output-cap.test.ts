// ─────────────────────────────────────────────────────────────────────────────
// `GET /api/model-library/output-cap` → indication du PLAFOND DE SORTIE
//
// L'interface affiche, à côté de la case « max tokens » d'un modèle : fenêtre,
// marge, plafond (`fenêtre − marge`) et maximum effectif (`min(saisi, plafond)`).
// Le calcul est DÉLÉGUÉ à `pi/output-cap.ts` (source unique, celle du clamp par
// requête) : cette suite verrouille le contrat HTTP (query → indication) et
// l'absence de toute capacité inventée quand la fenêtre est inconnue.
// ─────────────────────────────────────────────────────────────────────────────
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({ state: { sortieMarge: undefined as number | undefined } }));

vi.mock("../pi/model-library.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pi/model-library.js")>()),
  loadModelLibrary: vi.fn(() => ({
    models: [],
    defaultModelId: null,
    projectModes: {},
    ...(state.sortieMarge === undefined ? {} : { sortieMarge: state.sortieMarge }),
  })),
}));

vi.mock("../pi/session.js", () => ({
  setModel: vi.fn(),
  setThinkingLevel: vi.fn(),
  reloadModelRegistry: vi.fn(),
  getModelRegistry: vi.fn(),
  getActiveMode: vi.fn(() => "code"),
  applyModeToSession: vi.fn(async () => {}),
  reapplyAllSessions: vi.fn(),
  getSession: vi.fn(),
  compactSession: vi.fn(),
}));

import router from "./model-library.js";

function getOutputCap(query: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const req: any = { method: "GET", url: "/output-cap", headers: {}, query, params: {} };
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: any) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    (router as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

beforeEach(() => { state.sortieMarge = undefined; });
afterEach(() => { vi.clearAllMocks(); });

describe("GET /output-cap — indication affichée à côté de « max tokens »", () => {
  it("fenêtre connue + marge automatique : plafond et maximum effectif", async () => {
    const res = await getOutputCap({ contextWindow: "131072", maxTokens: "16384" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      fenetre: 131_072,
      marge: 1311, // 131 072 × 1 % = 1310,72 → 1311
      margeSource: "auto",
      plafond: 129_761,
      sortieEffective: 16_384,
      plafonne: false,
    });
  });

  it("valeur saisie au-dessus du plafond → plafonne:true, effectif = plafond", async () => {
    const res = await getOutputCap({ contextWindow: "131072", maxTokens: "200000" });
    expect(res.body.plafonne).toBe(true);
    expect(res.body.sortieEffective).toBe(129_761);
    expect(res.body.plafond).toBe(129_761);
  });

  it("réglage global de la marge pris en compte (margeSource = reglee)", async () => {
    state.sortieMarge = 4096;
    const res = await getOutputCap({ contextWindow: "131072", maxTokens: "16384" });
    expect(res.body.margeSource).toBe("reglee");
    expect(res.body.marge).toBe(4096);
    expect(res.body.plafond).toBe(126_976);
  });

  it("fenêtre INCONNUE (paramètre absent) → aucun plafond, aucun chiffre inventé", async () => {
    const res = await getOutputCap({ maxTokens: "16384" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      fenetre: null,
      marge: null,
      margeSource: null,
      plafond: null,
      sortieEffective: 16_384,
      plafonne: false,
    });
  });

  it("paramètres illisibles → traités comme absents (pas de 500, pas de chiffre)", async () => {
    const res = await getOutputCap({ contextWindow: "abc", maxTokens: "-3" });
    expect(res.status).toBe(200);
    expect(res.body.fenetre).toBeNull();
    expect(res.body.plafond).toBeNull();
    expect(res.body.sortieEffective).toBeNull();
  });

  it("maxTokens absent → pas de maximum effectif mais le plafond reste affichable", async () => {
    const res = await getOutputCap({ contextWindow: "131072" });
    expect(res.body.sortieEffective).toBeNull();
    expect(res.body.plafond).toBe(129_761);
    expect(res.body.plafonne).toBe(false);
  });
});
