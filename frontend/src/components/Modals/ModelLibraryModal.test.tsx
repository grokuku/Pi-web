// @vitest-environment jsdom
/**
 * Tests de régression — ProvidersTab (ModelLibraryModal).
 *
 * Défaut corrigé : le panneau d'édition partageait son état entre providers
 * (pas de `key`, pas de resynchronisation) → passer de ✎A à ✎B conservait les
 * valeurs de A et le PUT sur l'id de B envoyait le payload de A. De plus,
 * « Ajouter » testé en premier restait actif → POST (doublon) au lieu de PUT.
 *
 * On rend `ProvidersTab` seul (pas de fetch au montage) avec un `fetch` simulé.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ModelLibraryModal, ProvidersTab } from "./ModelLibraryModal";
import type { ProviderConfig } from "../../types";

// ── Providers de test (type ollama → pas de champ apiKey dans le panneau) ──
const providerA: ProviderConfig = {
  id: "pa",
  name: "Alpha",
  type: "ollama",
  baseUrl: "http://a.local/v1",
  maxConcurrentCalls: 2,
  discoveredModels: [],
  connectionStatus: "untested",
};
const providerB: ProviderConfig = {
  id: "pb",
  name: "Beta",
  type: "ollama",
  baseUrl: "http://b.local/v1",
  maxConcurrentCalls: 7,
  discoveredModels: [],
  connectionStatus: "untested",
};

/** Récupère le bouton ✎ de la carte portant `name` (ordre : TEST, ✎, 🗑). */
function editButtonFor(name: string): HTMLButtonElement {
  const row = screen.getByText(name).closest("div.flex");
  if (!row) throw new Error(`carte introuvable pour ${name}`);
  const buttons = row.querySelectorAll("button");
  return buttons[1] as HTMLButtonElement;
}

function fetchCalls(): Array<{ url: string; method: string; body: any }> {
  return (globalThis.fetch as any).mock.calls.map((c: any[]) => ({
    url: c[0],
    method: c[1]?.method ?? "GET",
    body: c[1]?.body ? JSON.parse(c[1].body) : undefined,
  }));
}

function renderTab(providers: ProviderConfig[] = [providerA, providerB]) {
  return render(
    <I18nProvider>
      <ProvidersTab providers={providers} setProviders={vi.fn()} setError={vi.fn()} />
    </I18nProvider>
  );
}

beforeEach(() => {
  // jsdom n'implémente pas matchMedia (utilisé par ModalDialog → useIsMobile).
  if (!window.matchMedia) {
    (window as any).matchMedia = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    });
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: any) => {
      const method = init?.method ?? "GET";
      // Réponse de mutation : renvoie un provider cohérent avec l'id visé.
      const id = String(url).split("/").pop();
      const base = id === providerB.id ? providerB : providerA;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ...base,
          ...(init?.body ? JSON.parse(init.body) : {}),
          hasApiKey: false,
        }),
      };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProvidersTab — pas de mélange d'état entre providers", () => {
  it("ouvrir ✎ sur A puis ✎ sur B affiche bien la fiche de B", () => {
    const { container } = renderTab();

    fireEvent.click(editButtonFor("Alpha"));
    expect((screen.getByPlaceholderText("My Provider") as HTMLInputElement).value).toBe("Alpha");

    // Bascule vers B SANS fermer le panneau : le composant doit être remonté.
    fireEvent.click(editButtonFor("Beta"));
    expect((screen.getByPlaceholderText("My Provider") as HTMLInputElement).value).toBe("Beta");
    expect((screen.getByDisplayValue(providerB.baseUrl) as HTMLInputElement).value).toBe(providerB.baseUrl);
    expect((container.querySelector('input[type="number"]') as HTMLInputElement).value).toBe("7");
  });

  it("enregistrer après ✎A→✎B fait un PUT sur l'id de B avec le payload de B", () => {
    renderTab();

    fireEvent.click(editButtonFor("Alpha"));
    fireEvent.click(editButtonFor("Beta"));
    fireEvent.click(screen.getByText("SAVE"));

    const mutation = fetchCalls().find((c) => c.method !== "GET")!;
    expect(mutation.method).toBe("PUT");
    expect(mutation.url).toBe("/api/providers/pb");
    expect(mutation.body).toMatchObject({
      name: "Beta",
      type: "ollama",
      baseUrl: "http://b.local/v1",
      maxConcurrentCalls: 7,
    });
    // Le payload de A ne doit JAMAIS fuiter.
    expect(JSON.stringify(mutation.body)).not.toContain("Alpha");
    expect(JSON.stringify(mutation.body)).not.toContain("a.local");
  });
});

describe("ProvidersTab — « Ajouter » et « Modifier » mutuellement exclusifs", () => {
  it("ajout puis ✎ effectue un PUT (pas de POST / doublon)", () => {
    renderTab();

    fireEvent.click(screen.getByText("ADD PROVIDER").closest("button")!); // ouvre le panneau d'ajout
    fireEvent.click(editButtonFor("Beta")); // bascule vers l'édition de B
    fireEvent.click(screen.getByText("SAVE"));

    const mutations = fetchCalls().filter((c) => c.method !== "GET");
    expect(mutations).toHaveLength(1);
    expect(mutations[0].method).toBe("PUT");
    expect(mutations[0].url).toBe("/api/providers/pb");
    expect(mutations.some((m) => m.method === "POST")).toBe(false);
  });

  it("les panneaux « Ajouter » et « Modifier » ne peuvent pas coexister", () => {
    renderTab();

    fireEvent.click(screen.getByText("ADD PROVIDER").closest("button")!);
    expect(screen.getByText("ADD PROVIDER")).toBeTruthy(); // en-tête du panneau d'ajout

    fireEvent.click(editButtonFor("Alpha"));
    expect(screen.getByText("EDIT PROVIDER")).toBeTruthy();
    // Le panneau d'ajout a été refermé (son en-tête/bouton n'existe plus).
    expect(screen.queryByText("ADD PROVIDER")).toBeNull();
  });

  it("annuler puis réouvrir repart de la bonne source", () => {
    const { container } = renderTab();

    fireEvent.click(editButtonFor("Alpha"));
    fireEvent.click(screen.getByText("CANCEL"));
    fireEvent.click(editButtonFor("Beta"));

    expect((screen.getByPlaceholderText("My Provider") as HTMLInputElement).value).toBe("Beta");
    expect((container.querySelector('input[type="number"]') as HTMLInputElement).value).toBe("7");
  });
});

// ── Défauts ① ④ + refonte du bouton TEST ────────────────────────────────────
//
// ① le champ CLÉ API affichait `provider.apiKey`, jamais renvoyé par l'API
//   (seul `hasApiKey`) → champ toujours vide et muet.
// ④ les échecs de PUT/POST/DELETE étaient silencieux (pas de test de `res.ok`,
//   panneau fermé malgré l'échec).
// ⑤ le bouton TEST n'avait ni état « en cours » ni résultat persistant.

const providerWithKey: ProviderConfig = {
  id: "pc",
  name: "Compatible",
  type: "openai-compatible",
  baseUrl: "https://api.example.com/v1",
  hasApiKey: true,
  maxConcurrentCalls: 3,
  discoveredModels: [],
  connectionStatus: "untested",
};

function jsonResponse(body: any, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as any;
}

/** Installe un `fetch` routé ; `override(method, url, init)` peut forcer une réponse. */
function stubFetch(
  providers: ProviderConfig[],
  override?: (method: string, url: string, init?: any) => any
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: any) => {
      const method = init?.method ?? "GET";
      const forced = override?.(method, String(url), init);
      if (forced) return forced;
      if (String(url).startsWith("/api/model-library")) {
        return jsonResponse({ models: [], defaultModelId: null });
      }
      if (String(url) === "/api/providers") return jsonResponse(providers);
      const id = String(url).split("/").pop();
      return jsonResponse({ ...(providers.find((p) => p.id === id) ?? providers[0]) });
    })
  );
}

function renderModal(providers: ProviderConfig[], override?: (method: string, url: string, init?: any) => any) {
  stubFetch(providers, override);
  return render(
    <I18nProvider>
      <ModelLibraryModal onClose={vi.fn()} session={null} />
    </I18nProvider>
  );
}

/** Bouton TEST de la ligne du provider `name`. */
function testButtonFor(name: string): HTMLButtonElement {
  const row = screen.getByText(name).closest("div.flex")!;
  return row.querySelectorAll("button")[0] as HTMLButtonElement;
}

describe("Défaut ① — la clé enregistrée est signalée sans jamais être exposée", () => {
  it("placeholder « clé enregistrée » et aide quand hasApiKey est vrai ; champ vide", async () => {
    renderModal([providerWithKey]);
    await screen.findByText("Compatible");

    fireEvent.click(editButtonFor("Compatible"));

    const field = (await screen.findByPlaceholderText("•••••••• (key saved)")) as HTMLInputElement;
    expect(field.value).toBe(""); // la clé n'est JAMAIS renvoyée en clair
    expect(screen.getByText("Leave empty to keep the current key")).toBeTruthy();
  });

  it("sans clé enregistrée : pas de placeholder ni d'aide", async () => {
    renderModal([{ ...providerWithKey, hasApiKey: false }]);
    await screen.findByText("Compatible");

    fireEvent.click(editButtonFor("Compatible"));
    await screen.findByText("EDIT PROVIDER");

    expect(screen.queryByPlaceholderText("•••••••• (key saved)")).toBeNull();
    expect(screen.queryByText("Leave empty to keep the current key")).toBeNull();
  });
});

describe("Défaut ④ — un échec d'enregistrement n'est plus silencieux", () => {
  it("PUT 400 : le panneau RESTE ouvert et l'erreur du serveur s'affiche", async () => {
    renderModal([providerWithKey], (method, url) =>
      method === "PUT" && url === "/api/providers/pc"
        ? jsonResponse({ error: "maxConcurrentCalls must be an integer between 1 and 100000" }, 400)
        : undefined
    );
    await screen.findByText("Compatible");

    fireEvent.click(editButtonFor("Compatible"));
    fireEvent.click(screen.getByText("SAVE"));

    // panneau toujours ouvert
    expect(screen.getByText("EDIT PROVIDER")).toBeTruthy();
    // message du serveur dans la bannière (et non « HTTP 400 »)
    expect(
      await screen.findByText(/maxConcurrentCalls must be an integer between 1 and 100000/)
    ).toBeTruthy();
  });

  it("DELETE en échec : erreur affichée et provider conservé", async () => {
    renderModal([providerWithKey], (method, url) =>
      method === "DELETE" && url === "/api/providers/pc"
        ? jsonResponse({ error: "Provider not found" }, 404)
        : undefined
    );
    await screen.findByText("Compatible");

    const row = screen.getByText("Compatible").closest("div.flex")!;
    fireEvent.click(row.querySelectorAll("button")[2]); // 🗑

    expect(await screen.findByText(/Provider not found/)).toBeTruthy();
    expect(screen.getByText("Compatible")).toBeTruthy(); // liste inchangée
  });
});

describe("Bouton TEST — état « en cours », résultat persistant, erreur effacée", () => {
  it("pendant le test : bouton désactivé, aria-busy, libellé « Test… » (un seul test à la fois)", async () => {
    let release!: (v: any) => void;
    const pending = new Promise<any>((r) => { release = r; });
    renderModal([providerWithKey, { ...providerWithKey, id: "pd", name: "Deux" }], (method, url) =>
      method === "POST" && String(url).endsWith("/test") ? pending : undefined
    );
    await screen.findByText("Compatible");

    fireEvent.click(testButtonFor("Compatible"));

    const btn = testButtonFor("Compatible");
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.textContent).toContain("Test…");
    // Un seul test à la fois : l'autre fournisseur est aussi verrouillé.
    expect(testButtonFor("Deux").disabled).toBe(true);

    release(jsonResponse({ ok: true, models: [{ id: "m1" }, { id: "m2" }], durationMs: 1234 }));
    await waitFor(() => expect(testButtonFor("Compatible").disabled).toBe(false));
  });

  it("succès : « ✓ Connected — N models · 1.2 s » s'affiche dans la ligne, en role=status", async () => {
    renderModal([providerWithKey], (method, url) =>
      method === "POST" && String(url).endsWith("/test")
        ? jsonResponse({ ok: true, models: [{ id: "m1" }, { id: "m2" }], durationMs: 1234 })
        : undefined
    );
    await screen.findByText("Compatible");

    fireEvent.click(testButtonFor("Compatible"));

    const result = await screen.findByText("✓ Connected — 2 models · 1.2 s");
    expect(result.getAttribute("role")).toBe("status");
    expect(result.getAttribute("aria-live")).toBe("polite");
    expect(result.className).toContain("text-hacker-accent");
  });

  it("échec : « ✗ Failed — <message> » s'affiche dans la ligne", async () => {
    renderModal([providerWithKey], (method, url) =>
      method === "POST" && String(url).endsWith("/test")
        ? jsonResponse({ ok: false, models: [], error: "HTTP 401: unauthorized", durationMs: 90 })
        : undefined
    );
    await screen.findByText("Compatible");

    fireEvent.click(testButtonFor("Compatible"));

    const result = await screen.findByText("✗ Failed — HTTP 401: unauthorized");
    expect(result.className).toContain("text-hacker-error");
  });

  it("un test réussi EFFACE l'erreur antérieure de la bannière", async () => {
    renderModal([providerWithKey], (method, url) => {
      if (method === "PUT" && url === "/api/providers/pc") {
        return jsonResponse({ error: "boom-erreur-collante" }, 400);
      }
      if (method === "POST" && String(url).endsWith("/test")) {
        return jsonResponse({ ok: true, models: [{ id: "m1" }], durationMs: 2000 });
      }
      return undefined;
    });
    await screen.findByText("Compatible");

    // 1) une erreur est affichée (PUT refusé)
    fireEvent.click(editButtonFor("Compatible"));
    fireEvent.click(screen.getByText("SAVE"));
    expect(await screen.findByText(/boom-erreur-collante/)).toBeTruthy();

    // 2) un test réussi depuis la ligne efface cette erreur
    fireEvent.click(testButtonFor("Compatible"));
    await screen.findByText("✓ Connected — 1 model · 2.0 s");
    await waitFor(() => expect(screen.queryByText(/boom-erreur-collante/)).toBeNull());
  });

  it("le test du panneau d'édition envoie la clé SAISIE (non enregistrée) dans le corps", async () => {
    renderModal([providerWithKey]);
    await screen.findByText("Compatible");

    fireEvent.click(editButtonFor("Compatible"));
    const field = (await screen.findByPlaceholderText("•••••••• (key saved)")) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "sk-brouillon-non-enregistre" } });
    // Le bouton TEST du panneau (le seul bouton avec ce libellé dans le panneau).
    const panelTest = screen.getByTitle("Tests the entered configuration (including the unsaved key)");
    fireEvent.click(panelTest);

    await waitFor(() => {
      const call = fetchCalls().find((c) => c.url === "/api/providers/pc/test");
      expect(call).toBeTruthy();
      expect(call!.body).toMatchObject({ apiKey: "sk-brouillon-non-enregistre" });
    });
  });
});
