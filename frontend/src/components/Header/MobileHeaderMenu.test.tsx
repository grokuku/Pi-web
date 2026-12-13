// @vitest-environment jsdom
/**
 * Menu mobile « ⋯ » — section MODE.
 *
 * Ce que cette suite verrouille (correctif « Mode harness is not enabled ») :
 *   - le chip ROUTING (mode `harness`) écrit le VERROU `harness.enabled` par
 *     `PUT /api/model-library/projects/:id/mode`, AVANT de basculer le mode :
 *     sans ce champ, `switchMode` (backend/src/pi/session.ts) refuse la bascule
 *     sur un projet neuf (« Mode harness is not enabled ») ;
 *   - le corps porte `mode: "harness"` : c'est le garde d'acceptation de
 *     `enabled` par la route (400 sinon) — le stub émule cette garde ;
 *   - un second clic referme le verrou (`enabled:false`) et revient en `code`.
 *
 * Aucun contrôle de ROUTAGE marche/arrêt n'existe ici : l'interrupteur ROUTING
 * est celui de la barre du haut (ModelQuickSwitch) ; le menu mobile n'a que les
 * chips de MODE et la modale de configuration du routage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { MobileHeaderMenu, type PanelState } from "./MobileHeaderMenu";
import type { AgentMode, PanelId } from "../../types";

const PROJECT_ID = "4dfadcdd-0000-4000-8000-000000000000";

/** `harness.enabled` côté « serveur » : `false` = projet NEUF (createDefaultProjectMode). */
let lockEnabled = false;
let calls: { url: string; method: string; body: any }[] = [];
/** `/api/model-library` contient « /mode » : on cible la route de MODE du projet. */
const isModeRoute = (url: string) => url.includes(`/projects/${PROJECT_ID}/mode`);
const modePuts = () => calls.filter(c => c.method === "PUT" && isModeRoute(c.url)).map(c => c.body);

/** Bibliothèque servie par `GET /api/model-library` : `enabled` suit le verrou. */
function libraryPayload() {
  return {
    models: [{ id: "m-defaut", providerId: "p1", modelId: "qwen-balanced", name: "Qwen4 Balanced" }],
    defaultModelId: "m-defaut",
    projectModes: {
      [PROJECT_ID]: {
        code: { modelId: "m-defaut" },
        harness: { modelId: null, enabled: lockEnabled, config: { agents: [], synthesize: true } },
        activeMode: "code",
      },
    },
  };
}

function ok(payload: any) {
  return { ok: true, status: 200, json: async () => payload } as any;
}

function stubFetch() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: any) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(init.body) : undefined;
    const u = String(url);
    calls.push({ url: u, method, body });
    if (u.includes("/api/providers")) return ok([]);
    if (isModeRoute(u) && method === "PUT") {
      // Garde de la ROUTE (backend/src/routes/model-library.ts) : `enabled` et
      // `routing` ne sont acceptés que si `mode === "harness"`.
      if (body?.mode !== "harness" &&
          (body?.enabled !== undefined || body?.config !== undefined || body?.routing !== undefined)) {
        return { ok: false, status: 400, json: async () => ({ error: "mode requis pour enabled/config/routing" }) } as any;
      }
      if (typeof body?.enabled === "boolean") lockEnabled = body.enabled;
      return ok(libraryPayload());
    }
    return ok(libraryPayload());
  }));
}

const PANELS = {
  pi: { visible: true, floating: false },
  terminal: { visible: false, floating: false },
  files: { visible: false, floating: false },
  skills: { visible: false, floating: false },
} as Record<PanelId, PanelState>;

function renderMenu(opts: { activeMode?: AgentMode; onModeSwitch?: (m: AgentMode) => void } = {}) {
  return render(
    <I18nProvider>
      <MobileHeaderMenu
        panels={PANELS}
        onTogglePanel={vi.fn()}
        activeMode={opts.activeMode ?? "code"}
        onModeSwitch={opts.onModeSwitch}
        activeProjectId={PROJECT_ID}
        onModelApplied={vi.fn()}
      />
    </I18nProvider>,
  );
}

/** Ouvre le menu « ⋯ » et rend le chip ROUTING (mode harness). */
async function openRoutingChip() {
  fireEvent.click(screen.getByLabelText("Plus d'actions")); // aria-label = mobileMenu.label (fr)
  const chip = await screen.findByText("ROUTING");
  return chip as HTMLButtonElement;
}

/**
 * Émule la garde RÉELLE de `switchMode` : un mode ≠ `code` dont le verrou est
 * fermé est REFUSÉ (`Mode harness is not enabled`).
 */
function guardedSwitch() {
  const accepted: AgentMode[] = [];
  const refused: string[] = [];
  const onModeSwitch = (m: AgentMode) => {
    if (m !== "code" && !lockEnabled) { refused.push(`Mode ${m} is not enabled`); return; }
    accepted.push(m);
  };
  return { onModeSwitch, accepted, refused };
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "fr");
  lockEnabled = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  stubFetch();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("menu mobile — chip ROUTING : le verrou du mode est écrit", () => {
  it("projet NEUF (`harness.enabled=false`) : le PUT porte `enabled:true` + `mode:'harness'`, puis bascule", async () => {
    const g = guardedSwitch();
    renderMenu({ activeMode: "code", onModeSwitch: g.onModeSwitch });
    const chip = await openRoutingChip();
    // Projet neuf : le verrou est fermé, donc `switchMode` refuserait la bascule.
    expect(lockEnabled).toBe(false);

    fireEvent.click(chip);

    await waitFor(() => expect(modePuts()).toHaveLength(1));
    expect(modePuts()[0]).toMatchObject({ mode: "harness", enabled: true });
    // Le verrou écrit, la garde laisse passer (aucun « Mode harness is not enabled »).
    await waitFor(() => expect(g.accepted).toEqual(["harness"]));
    expect(g.refused).toEqual([]);
  });

  it("le chip est actif (`harness.enabled=true`) ⇒ le clic referme le verrou (`enabled:false`) et revient en `code`", async () => {
    lockEnabled = true;
    const onModeSwitch = vi.fn();
    renderMenu({ activeMode: "harness", onModeSwitch });
    const chip = await openRoutingChip();

    fireEvent.click(chip);

    await waitFor(() => expect(onModeSwitch).toHaveBeenCalledWith("code"));
    expect(modePuts()).toHaveLength(1);
    // `mode:'harness'` dans le corps : garde d'acceptation de la route (400 sinon).
    expect(modePuts()[0]).toMatchObject({ mode: "harness", enabled: false });
    expect(lockEnabled).toBe(false);
  });
});
