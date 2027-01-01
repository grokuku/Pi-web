// @vitest-environment jsdom
/**
 * Bouton « Mettre à jour CBM » du GitPanel (à GAUCHE de « Tout pousser »).
 *
 * Verrouille :
 *  - le bouton est placé À GAUCHE de « Tout pousser », dans la MÊME rangée
 *    (même parent DOM), et existe aussi pour un projet SIMPLE (sans
 *    « Tout pousser ») ;
 *  - un clic envoie `POST /api/cbm/reindex` avec le `projectId` du projet
 *    affiché (jamais deviné), montre l'état « en cours » (bouton désactivé,
 *    libellé « CBM indexing… ») puis le compte-rendu de succès ;
 *  - une erreur serveur avec `code` est traduite (doctrine d'erreurs) et le
 *    bouton redevient cliquable.
 *
 * Aucun réseau : `fetch` est entièrement moqué.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { GitPanel } from "./GitPanel";
import type { Project } from "../../types";

function makeProject(id: string, name: string, storage = "local"): Project {
  return {
    id,
    name,
    storage,
    versioning: "git",
    cwd: `/projects/${name}`,
    git: {
      remote: `https://github.com/example/${name}.git`,
      branch: "main",
      provider: "github",
      lastSync: null,
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as Project;
}

const cleanStatus = {
  branch: "main",
  ahead: 0,
  behind: 0,
  staged: [],
  modified: [],
  deleted: [],
  created: [],
  conflict: [],
  files: [],
  isClean: true,
};

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => data,
  } as unknown as Response;
}

let reindexCalls: Array<{ url: string; body: any }>;
let reindexResponder: (body: any) => Response;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en");
  sessionStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;

  reindexCalls = [];
  reindexResponder = () => jsonResponse({ ok: true, indexed: 1, total: 1, durationMs: 12 });

  fetchMock = vi.fn(async (input: unknown, init?: any) => {
    const url = String(input);
    if (url.endsWith("/api/cbm/reindex")) {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      reindexCalls.push({ url, body });
      return reindexResponder(body);
    }
    if (url.includes("/git/status")) return jsonResponse(cleanStatus);
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

function renderPanel(project: Project, linkedProjects: Project[] = []) {
  render(
    <I18nProvider>
      <GitPanel
        project={project}
        linkedProjects={linkedProjects}
        onRefresh={vi.fn()}
        on={vi.fn(() => () => {}) as any}
      />
    </I18nProvider>
  );
}

describe("GitPanel — bouton « Mettre à jour CBM »", () => {
  it("projet LIÉ : le bouton CBM est à GAUCHE de « Push All », dans la même rangée", async () => {
    const linked = makeProject("linked", "Linked", "linked");
    const subs = [makeProject("s1", "Sub1"), makeProject("s2", "Sub2")];
    renderPanel(linked, subs);

    const cbm = screen.getByTestId("cbm-update");
    const pushAll = screen.getByText("Push All");

    expect(cbm.textContent).toContain("Update CBM");
    // Même conteneur (rangée) et CBM AVANT « Push All » dans l'ordre du document.
    expect(cbm.parentElement).toBe(pushAll.parentElement);
    expect(cbm.compareDocumentPosition(pushAll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("projet SIMPLE : le bouton CBM existe, sans « Push All »", async () => {
    renderPanel(makeProject("p1", "Solo"));
    expect(screen.getByTestId("cbm-update")).toBeTruthy();
    expect(screen.queryByText("Push All")).toBeNull();
  });

  it("clic → POST /api/cbm/reindex { projectId } → état « en cours » puis succès", async () => {
    let release!: (r: Response) => void;
    reindexResponder = () => new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response;

    renderPanel(makeProject("linked", "Linked", "linked"), [makeProject("s1", "Sub1")]);

    const btn = screen.getByTestId("cbm-update") as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(btn);
    });

    // État « en cours » : bouton désactivé, libellé d'attente.
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain("CBM indexing…");

    // Le backend a été appelé avec le projectId du projet AFFICHÉ.
    expect(reindexCalls).toHaveLength(1);
    expect(reindexCalls[0].body).toEqual({ projectId: "linked" });

    await act(async () => {
      release(jsonResponse({ ok: true, indexed: 3, total: 3, durationMs: 42 }));
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });

    expect(screen.getByTestId("cbm-update-message").textContent).toContain("3 repository(ies) indexed");
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain("Update CBM");
    expect(screen.queryByTestId("cbm-update-error")).toBeNull();
  });

  it("erreur serveur avec `code` connu → message TRADUIT, bouton réactivé", async () => {
    reindexResponder = () =>
      jsonResponse({ error: "A CBM reindex is already running", code: "CBM_REINDEX_IN_PROGRESS" }, 409);

    renderPanel(makeProject("p1", "Solo"));

    await act(async () => {
      fireEvent.click(screen.getByTestId("cbm-update"));
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });

    expect(screen.getByTestId("cbm-update-error").textContent).toContain(
      "A CBM reindex is already running: try again in a moment.",
    );
    expect(screen.queryByTestId("cbm-update-message")).toBeNull();
    expect((screen.getByTestId("cbm-update") as HTMLButtonElement).disabled).toBe(false);
  });

  it("libellés FR : « Mettre à jour CBM » / « Indexation CBM… »", async () => {
    localStorage.setItem("pi-web-language", "fr");
    renderPanel(makeProject("p1", "Solo"));
    expect(screen.getByTestId("cbm-update").textContent).toContain("Mettre à jour CBM");
  });
});
