// @vitest-environment jsdom
/**
 * Modale de compaction (« contexte trop grand ») — pass 2c i18n.
 *
 * Le titre, les deux lignes de mesures, le paragraphe d'aide et les boutons
 * venaient d'un texte codé en dur (anglais pour l'essentiel, « CANCEL ») : en
 * interface française la modale restait anglaise. Ils suivent désormais la
 * langue de l'interface.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ModelQuickSwitch } from "./ModelQuickSwitch";

const PROJECT_ID = "8ea1c87a-5081-4780-9ca8-24ae1975450b";

// Le modèle cible a une fenêtre plus PETITE que le contexte courant : c'est
// exactement la condition qui ouvre la modale de confirmation.
const LIBRARY = {
  models: [
    {
      id: "m-petit",
      providerId: "p1",
      modelId: "qwen-small",
      name: "Qwen Small",
      contextWindow: 32_000,
    },
  ],
  defaultModelId: "m-petit",
  projectModes: {
    [PROJECT_ID]: {
      code: { modelId: "m-petit" },
      harness: { modelId: null, enabled: false, config: { agents: [], synthesize: true } },
    },
  },
};

const MODE_STATE = {
  projectMode: "code",
  modeModelId: "m-petit",
  routingState: { configured: false, globalEnabled: true, active: false, reason: "off" },
};

function response(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url === "/api/model-library") return response(LIBRARY);
    if (url === "/api/providers") return response([]);
    if (url.endsWith(`/projects/${PROJECT_ID}/mode`)) return response(MODE_STATE);
    return response({});
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function openCompactModal(lang: "fr" | "en") {
  localStorage.setItem("pi-web-language", lang);
  render(
    <I18nProvider>
      <ModelQuickSwitch
        activeProjectId={PROJECT_ID}
        activeMode="code"
        session={{ contextUsage: { tokens: 200_000 } }}
      />
    </I18nProvider>,
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/model-library"));
  // Ouvre le menu du sélecteur puis choisit le modèle (fenêtre trop petite).
  const selector = await screen.findByLabelText(/Qwen Small|Modèle par défaut|Default model/);
  fireEvent.click(selector);
  // Le nom du modèle figure déjà dans le bouton du sélecteur (modèle courant) :
  // l'occurrence du menu déroulant est la DERNIÈRE (portée dans <body>).
  const options = await screen.findAllByText("Qwen Small");
  fireEvent.click(options[options.length - 1]);
  await screen.findByText(/CONTEXTE TROP GRAND|CONTEXT TOO LARGE/);
}

describe("ModelQuickSwitch — modale de compaction (pass 2c)", () => {
  it("en français : titre, mesures, aide et boutons en français", async () => {
    await openCompactModal("fr");

    expect(screen.getByText("CONTEXTE TROP GRAND")).toBeTruthy();
    expect(screen.getByText(/Contexte actuel :/)).toBeTruthy();
    expect(screen.getByText(/Fenêtre du nouveau modèle :/)).toBeTruthy();
    expect(screen.getByText(/Vous pouvez d'abord compacter la conversation/)).toBeTruthy();
    expect(screen.getByText("ANNULER")).toBeTruthy();
    expect(screen.getByText("COMPACTER ET CHANGER")).toBeTruthy();
    // Les anciennes chaînes anglaises ne subsistent pas en interface française.
    expect(screen.queryByText("CONTEXT TOO LARGE")).toBeNull();
    expect(screen.queryByText(/Current context:/)).toBeNull();
  });

  it("en anglais : les mêmes libellés sont en anglais", async () => {
    await openCompactModal("en");

    expect(screen.getByText("CONTEXT TOO LARGE")).toBeTruthy();
    expect(screen.getByText(/Current context:/)).toBeTruthy();
    expect(screen.getByText(/New model's window:/)).toBeTruthy();
    expect(screen.getByText("CANCEL")).toBeTruthy();
    expect(screen.getByText("COMPACT & SWITCH")).toBeTruthy();
    expect(screen.queryByText("CONTEXTE TROP GRAND")).toBeNull();
  });
});
