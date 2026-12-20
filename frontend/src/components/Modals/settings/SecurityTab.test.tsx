// @vitest-environment jsdom
/**
 * Tests — SecurityTab, bloc « Isolation disque du LLM ».
 *
 * Contrat verrouillé :
 *  - l'état vient du SERVEUR (`GET /api/settings/isolation` → { enabled,
 *    available, reason }) : aucune supposition côté client ;
 *  - `available:false` (bubblewrap absent de l'image) ⇒ case DÉSACTIVÉE + message
 *    d'indisponibilité explicite (et le PUT n'est jamais appelé) ;
 *  - `available:true` ⇒ case opérationnelle, le changement envoie un PUT
 *    `{ enabled }` et l'état affiché vient de la réponse ;
 *  - un refus serveur est AFFICHÉ (erreur jamais silencieuse).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import SecurityTab from "./SecurityTab";

const ORIGINS = {
  origins: [],
  effectiveOrigins: [],
  allowAll: true,
  sources: [],
};

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

/** fetch routé par URL : /isolation (GET/PUT) et /allowed-origins. */
function stubFetch(isolationGet: unknown, isolationPut?: (body: any) => Response) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/settings/isolation") {
      if (init?.method === "PUT") {
        return isolationPut
          ? isolationPut(JSON.parse(String(init.body)))
          : jsonResponse({ enabled: true, available: true, reason: null });
      }
      return jsonResponse(isolationGet);
    }
    return jsonResponse(ORIGINS);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function renderTab() {
  return render(
    <I18nProvider>
      <SecurityTab />
    </I18nProvider>,
  );
}

const putCalls = (mock: ReturnType<typeof vi.fn>) =>
  mock.mock.calls.filter((c: any[]) => c[1]?.method === "PUT");

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en"); // libellés déterministes
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SecurityTab — isolation disque", () => {
  it("available:false → case désactivée + message d'indisponibilité (bubblewrap)", async () => {
    const mock = stubFetch({
      enabled: false,
      available: false,
      reason: "bwrap not found in PATH",
    });
    renderTab();

    const toggle = (await screen.findByTestId("isolation-toggle")) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(screen.getByText(/bubblewrap/i)).toBeTruthy();
    expect(screen.getByText("bwrap not found in PATH")).toBeTruthy();
    // Aucune tentative d'écriture quand l'isolation est indisponible.
    fireEvent.click(toggle);
    expect(putCalls(mock)).toHaveLength(0);
  });

  it("available:true → case opérationnelle, changement = PUT {enabled:true}", async () => {
    const mock = stubFetch(
      { enabled: false, available: true, reason: null },
      () => jsonResponse({ enabled: true, available: true, reason: null }),
    );
    renderTab();

    const toggle = (await screen.findByTestId("isolation-toggle")) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);

    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    expect(JSON.parse(String(putCalls(mock)[0][1].body))).toEqual({ enabled: true });
    await waitFor(() => expect((screen.getByTestId("isolation-toggle") as HTMLInputElement).checked).toBe(true));
  });

  it("refus serveur (bwrap indisponible) → l'erreur est affichée et la case reste décochée", async () => {
    stubFetch(
      { enabled: false, available: true, reason: null },
      () =>
        jsonResponse(
          {
            error: "isolation_unavailable",
            code: "SETTINGS_ISOLATION_UNAVAILABLE",
            details: "bwrap not found in PATH",
          },
          false,
          400,
        ),
    );
    renderTab();

    const toggle = (await screen.findByTestId("isolation-toggle")) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    fireEvent.click(toggle);

    // Message d'erreur localisé (via le `code`), jamais silencieux.
    await waitFor(() => expect(screen.getByText(/isolation/i, { selector: "div" })).toBeTruthy());
    expect((screen.getByTestId("isolation-toggle") as HTMLInputElement).checked).toBe(false);
  });

  it("l'état activé est relu du serveur (pas d'état optimiste)", async () => {
    stubFetch({ enabled: true, available: true, reason: null });
    renderTab();
    const toggle = (await screen.findByTestId("isolation-toggle")) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(toggle.disabled).toBe(false);
  });
});
