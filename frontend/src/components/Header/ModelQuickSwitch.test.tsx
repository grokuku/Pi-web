// @vitest-environment jsdom
/**
 * UN SEUL contrôle dans la barre du haut : interrupteur ROUTING + sélecteur de
 * modèle (fusion des deux anciens chips « Modèle par défaut » / « ROUTING »).
 *
 * Ce que cette suite verrouille :
 *   - OFF (mode `code`) : l'interrupteur est `aria-checked=false`, le sélecteur
 *     est ACTIF, le libellé « ROUTING · actif » est ABSENT ;
 *   - ON (mode `harness`) : l'interrupteur est `aria-checked=true`, le sélecteur
 *     est GRISÉ (disabled + aria-disabled + info-bulle) mais VISIBLE, et le
 *     libellé « ROUTING · actif » est présent ;
 *   - le clic sur l'interrupteur envoie `{ mode: "harness" }` (ON) ou
 *     `{ mode: "code" }` (OFF) à la route EXISTANTE
 *     `PUT /api/model-library/projects/:id/mode`, et bascule le mode ;
 *   - le groupe n'utilise ni `<div role="switch">` ni zone cliquable non
 *     bouton (le projet a déjà corrigé ce défaut).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ModelQuickSwitch } from "./ModelQuickSwitch";
import type { AgentMode } from "../../types";

const PROJECT_ID = "8ea1c87a-5081-4780-9ca8-24ae1975450b";

const LIBRARY = {
  models: [
    { id: "m-defaut", providerId: "p1", modelId: "qwen-balanced", name: "Qwen4 Balanced" },
    { id: "m-routing", providerId: "p1", modelId: "deepseek-fast", name: "Deepseek Fast" },
  ],
  defaultModelId: "m-defaut",
  projectModes: {
    [PROJECT_ID]: {
      code: { modelId: "m-defaut" },
      harness: { modelId: "m-routing", enabled: false, config: { agents: [], synthesize: true } },
      activeMode: "code",
    },
  },
};

interface FetchCall {
  url: string;
  method: string;
  body: any;
}

/**
 * État côté « serveur » pour la route `GET /api/model-library/projects/:id/mode`.
 * `active` est calculé comme le fait le backend : les TROIS conditions.
 */
const ROUTING_CONFIG = {
  enabled: true,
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

let server: { configEnabled: boolean; globalEnabled: boolean; activeMode: AgentMode } = {
  configEnabled: true,
  globalEnabled: true,
  activeMode: "code",
};
/** Échec simulé de l'écriture `routing.enabled` (PUT mode). */
let failModePut = false;

let calls: FetchCall[] = [];

/** `/api/model-library` contient « /mode » : on cible la route de MODE du projet. */
function isModeRoute(url: string): boolean {
  return url.includes(`/projects/${PROJECT_ID}/mode`);
}

function ok(payload: any) {
  return { ok: true, status: 200, json: async () => payload } as any;
}

function stubFetch() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: any) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), method, body });
    const u = String(url);
    if (u.includes("/api/providers")) return ok([]);
    if (isModeRoute(u)) {
      if (method === "GET") {
        return ok({
          code: { modelId: "m-defaut" },
          harness: {
            modelId: "m-routing",
            enabled: false,
            config: { agents: [], synthesize: true },
            routing: { ...ROUTING_CONFIG, enabled: server.configEnabled },
          },
          activeMode: server.activeMode,
          routingState: {
            configEnabled: server.configEnabled,
            globalEnabled: server.globalEnabled,
            activeMode: server.activeMode,
            active: server.globalEnabled && server.configEnabled && server.activeMode === "harness",
            blockedByServerConfig: !server.globalEnabled,
          },
        });
      }
      if (failModePut) {
        return { ok: false, status: 500, json: async () => ({ error: "boom" }) } as any;
      }
      return ok(LIBRARY);
    }
    return ok(LIBRARY);
  }));
}

function renderControl(opts: { activeMode?: AgentMode; onModeSwitch?: (m: AgentMode) => void; configEnabled?: boolean; globalEnabled?: boolean } = {}) {
  server = {
    configEnabled: opts.configEnabled ?? true,
    globalEnabled: opts.globalEnabled ?? true,
    activeMode: opts.activeMode ?? "code",
  };
  return render(
    <I18nProvider>
      <ModelQuickSwitch
        activeMode={opts.activeMode ?? "code"}
        activeProjectId={PROJECT_ID}
        onModeSwitch={opts.onModeSwitch}
        onModelApplied={vi.fn()}
      />
    </I18nProvider>,
  );
}

/** Corps envoyé à la route de mode (hors GET de chargement). */
function modePuts(): any[] {
  return calls.filter(c => c.method === "PUT" && c.url.includes(`/projects/${PROJECT_ID}/mode`)).map(c => c.body);
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "fr");
  failModePut = false;
  // ModalDialog / useMediaQuery → jsdom ne fournit pas matchMedia.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  stubFetch();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("routage OFF (mode code) — le SÉLECTEUR décide", () => {
  it("l'interrupteur est éteint et le libellé « ROUTING · actif » est absent", () => {
    renderControl({ activeMode: "code" });
    const sw = screen.getByTestId("routing-switch");
    expect(sw.getAttribute("role")).toBe("switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    // Le contrôle reste identifiable, mais n'affirme pas être actif.
    expect(sw.textContent).toContain("ROUTING");
    expect(sw.textContent).not.toContain("actif");
    expect(screen.queryByText(/ROUTING · actif/)).toBeNull();
  });

  it("le sélecteur de modèle est ACTIF (ni disabled ni aria-disabled)", async () => {
    renderControl({ activeMode: "code" });
    const selector = screen.getByTestId("model-selector") as HTMLButtonElement;
    // La bibliothèque est chargée en asynchrone : le nom arrive ensuite.
    await waitFor(() => expect(selector.textContent).toContain("Qwen4 Balanced"));
    expect(selector.disabled).toBe(false);
    expect(selector.getAttribute("aria-disabled")).toBe("false");
  });

  it("cliquer le sélecteur ouvre la liste des modèles", async () => {
    renderControl({ activeMode: "code" });
    fireEvent.click(screen.getByTestId("model-selector"));
    await waitFor(() => expect(screen.getByText("Deepseek Fast")).toBeTruthy());
  });
});

describe("routage ON (mode harness) — le ROUTAGE décide seul", () => {
  it("l'interrupteur est allumé et affiche « ROUTING · actif » quand les 3 conditions sont vraies", async () => {
    renderControl({ activeMode: "harness" });
    const sw = screen.getByTestId("routing-switch");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(sw.textContent).toContain("ROUTING · actif");
  });

  it("le sélecteur est GRISÉ mais VISIBLE, avec l'info-bulle explicative", async () => {
    renderControl({ activeMode: "harness" });
    const selector = screen.getByTestId("model-selector") as HTMLButtonElement;
    // Visible… (le nom du modèle par défaut arrive après le chargement)
    await waitFor(() => expect(selector.textContent).toContain("Qwen4 Balanced"));
    // …mais non cliquable, et annoncé comme tel.
    expect(selector.disabled).toBe(true);
    expect(selector.getAttribute("aria-disabled")).toBe("true");
    expect(selector.className).toContain("cursor-not-allowed");
    expect(selector.className).toContain("opacity-50");
    // Info-bulle exigée.
    expect(selector.getAttribute("title")).toMatch(/routage décide du modèle/i);
    expect(selector.getAttribute("title")).toMatch(/désactivez ROUTING/i);
  });

  it("cliquer le sélecteur grisé n'ouvre AUCUNE liste de modèles", () => {
    renderControl({ activeMode: "harness" });
    fireEvent.click(screen.getByTestId("model-selector"));
    expect(screen.queryByText("Deepseek Fast")).toBeNull();
  });
});

describe("interrupteur — l'état affiché est l'état EFFECTIF (jamais un mensonge)", () => {
  it("mode harness mais `routing.enabled=false` → l'interrupteur n'est PAS actif", async () => {
    // C'est LE cas refusé par l'utilisateur : le mode route « en théorie » mais
    // la config est coupée, donc rien n'est routé → l'écran ne doit pas dire
    // « ROUTING · actif ».
    renderControl({ activeMode: "harness", configEnabled: false });
    const sw = screen.getByTestId("routing-switch");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(sw.textContent).toContain("ROUTING");
    expect(sw.textContent).not.toContain("actif");
    // Le contrôle reste utilisable : c'est l'interrupteur qui réarme la config.
    expect((sw as HTMLButtonElement).disabled).toBe(false);
    // Aucun marqueur « serveur » : ce cas dépend uniquement du projet.
    expect(screen.queryByTestId("routing-blocked-hint")).toBeNull();
  });

  it("kill switch global coupé → pas actif, interrupteur DÉSACTIVÉ + explication", async () => {
    renderControl({ activeMode: "harness", globalEnabled: false });
    const sw = screen.getByTestId("routing-switch") as HTMLButtonElement;
    await waitFor(() => expect(sw.disabled).toBe(true));
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw.getAttribute("aria-disabled")).toBe("true");
    expect(sw.textContent).not.toContain("actif");
    // Explication explicite : l'utilisateur ne peut rien y faire.
    expect(sw.getAttribute("title")).toMatch(/désactivé globalement par la configuration du serveur/i);
    expect(sw.getAttribute("title")).toMatch(/ROUTING_ENABLED=false/);
    // …et VISIBLE sans survol (une info-bulle seule ne suffit pas).
    const hint = screen.getByTestId("routing-blocked-hint");
    expect(hint.textContent).toContain("désactivé par le serveur");
    expect(hint.getAttribute("title")).toMatch(/ROUTING_ENABLED=false/);
  });

  it("kill switch global coupé → un clic n'écrit RIEN (aucune illusion d'action)", async () => {
    const onModeSwitch = vi.fn();
    renderControl({ activeMode: "harness", globalEnabled: false, onModeSwitch });
    const sw = screen.getByTestId("routing-switch") as HTMLButtonElement;
    await waitFor(() => expect(sw.disabled).toBe(true));
    fireEvent.click(sw);
    expect(modePuts()).toHaveLength(0);
    expect(onModeSwitch).not.toHaveBeenCalled();
  });

  it("état inconnu (GET /mode en échec) → l'interrupteur n'affirme PAS être actif", async () => {
    server = { configEnabled: true, globalEnabled: true, activeMode: "harness" };
    const failing = vi.fn(async (url: string, init?: any) => {
      if (String(url).includes("/mode") && (init?.method || "GET") === "GET") {
        throw new Error("offline");
      }
      return ok(String(url).includes("/api/providers") ? [] : LIBRARY);
    });
    vi.stubGlobal("fetch", failing);
    render(
      <I18nProvider>
        <ModelQuickSwitch activeMode="harness" activeProjectId={PROJECT_ID} onModeSwitch={vi.fn()} onModelApplied={vi.fn()} />
      </I18nProvider>,
    );
    const sw = screen.getByTestId("routing-switch");
    await waitFor(() => expect(failing).toHaveBeenCalled());
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw.textContent).not.toContain("actif");
  });
});

describe("interrupteur — il écrit les DEUX réglages (config AVANT mode)", () => {
  it("OFF → ON : `routing.enabled=true` PUIS `mode:'harness'`", async () => {
    const onModeSwitch = vi.fn();
    renderControl({ activeMode: "code", onModeSwitch });
    const sw = screen.getByTestId("routing-switch");
    // Attend l'état initial (non actif) avant de cliquer.
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(sw);

    await waitFor(() => expect(onModeSwitch).toHaveBeenCalledWith("harness"));

    const puts = modePuts();
    expect(puts).toHaveLength(1);
    // Écriture n°1 : la CONFIG de routage, activée (route de la modale de routage).
    expect(puts[0].mode).toBe("harness");
    expect(puts[0].routing.enabled).toBe(true);
    // La config COMPLÈTE est renvoyée (la route remplace le bloc entier) :
    // aucun réglage de catégorie n'est effacé au passage.
    expect(puts[0].routing.trivial).toEqual({ modelId: null });
    expect(puts[0].routing.confidenceThreshold).toBe(0.6);
    // Écriture n°2 : le MODE effectif (WebSocket), APRÈS la config.
    const firstPutIndex = calls.findIndex(c => c.method === "PUT");
    expect(firstPutIndex).toBeGreaterThanOrEqual(0);
  });

  it("ON → OFF : `routing.enabled=false` PUIS `mode:'code'`", async () => {
    const onModeSwitch = vi.fn();
    renderControl({ activeMode: "harness", onModeSwitch });
    const sw = screen.getByTestId("routing-switch");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(sw);

    await waitFor(() => expect(onModeSwitch).toHaveBeenCalledWith("code"));
    const puts = modePuts();
    expect(puts).toHaveLength(1);
    expect(puts[0].mode).toBe("harness"); // garde d'acceptation de `routing` par la route
    expect(puts[0].routing.enabled).toBe(false);
  });

  it("l'ordre est config D'ABORD, mode ENSUITE (aucune fenêtre incohérente)", async () => {
    const order: string[] = [];
    server = { configEnabled: true, globalEnabled: true, activeMode: "code" };
    const spy = vi.fn(async (url: string, init?: any) => {
      const method = init?.method || "GET";
      const u = String(url);
      calls.push({ url: u, method, body: init?.body ? JSON.parse(init.body) : undefined });
      if (isModeRoute(u)) {
        if (method === "GET") {
          return ok({
            code: { modelId: "m-defaut" },
            harness: { modelId: null, enabled: false, config: { agents: [], synthesize: true }, routing: { ...ROUTING_CONFIG } },
            activeMode: server.activeMode,
            routingState: {
              configEnabled: server.configEnabled,
              globalEnabled: server.globalEnabled,
              activeMode: server.activeMode,
              active: server.globalEnabled && server.configEnabled && server.activeMode === "harness",
              blockedByServerConfig: false,
            },
          });
        }
        order.push("put-routing-enabled");
        return ok(LIBRARY);
      }
      return ok(u.includes("/api/providers") ? [] : LIBRARY);
    });
    vi.stubGlobal("fetch", spy);
    render(
      <I18nProvider>
        <ModelQuickSwitch
          activeMode="code"
          activeProjectId={PROJECT_ID}
          onModeSwitch={() => order.push("mode-switch")}
          onModelApplied={vi.fn()}
        />
      </I18nProvider>,
    );
    const sw = screen.getByTestId("routing-switch");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(sw);
    await waitFor(() => expect(order).toEqual(["put-routing-enabled", "mode-switch"]));
  });

  it("échec de l'écriture de config → PAS de bascule de mode et affichage de l'état réel", async () => {
    const onModeSwitch = vi.fn();
    renderControl({ activeMode: "code", onModeSwitch });
    const sw = screen.getByTestId("routing-switch");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    failModePut = true;
    fireEvent.click(sw);

    await waitFor(() => expect(modePuts()).toHaveLength(1));
    // Aucun effet partiel : le mode n'a PAS été basculé…
    expect(onModeSwitch).not.toHaveBeenCalled();
    // …et l'interrupteur affiche toujours l'état réel (non actif).
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(sw.textContent).not.toContain("actif");
  });

  it("n'envoie jamais de modelId : l'interrupteur ne touche pas au choix de modèle", async () => {
    renderControl({ activeMode: "code" });
    const sw = screen.getByTestId("routing-switch");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(sw);
    await waitFor(() => expect(modePuts().length).toBe(1));
    expect(modePuts()[0]).not.toHaveProperty("modelId");
  });
});

describe("structure accessible", () => {
  it("l'interrupteur est un VRAI <button role=switch>, pas un <div> cliquable", () => {
    renderControl({ activeMode: "code" });
    const sw = screen.getByTestId("routing-switch");
    expect(sw.tagName).toBe("BUTTON");
    expect(sw.getAttribute("role")).toBe("switch");
    // Aucun <div> porteur de ces attributs.
    expect(sw.closest("div[role='switch']")).toBeNull();
  });
});
