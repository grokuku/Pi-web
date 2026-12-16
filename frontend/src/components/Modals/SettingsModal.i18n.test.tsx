// @vitest-environment jsdom
/**
 * Réglages — les libellés suivent la langue de l'interface.
 *
 * Pass 2a : le bloc « Réglages » poussait encore des chaînes EN (et FR) codées
 * en dur (« SETTINGS », « How file analysis works », « API Key », « WEB
 * INTERFACE AUTHENTICATION », « Username » / « Password », l'aria-label du
 * sélecteur de vision, …) : en interface française la moitié de l'onglet
 * restait anglaise. Ces libellés viennent désormais des clés i18n.
 *
 * Ce test rend la modale dans les DEUX langues et vérifie que chaque libellé
 * est bien celui de la langue active (donc qu'il n'est plus figé dans le JSX).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { SettingsModal } from "./SettingsModal";

vi.mock("../../utils/holaf-toast", () => ({ toast: vi.fn() }));
vi.mock("../common/ModalDialog", () => ({
  ModalDialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("./ModelLibraryModal", () => ({ ProvidersTab: () => null, ModelsTab: () => null }));
vi.mock("./MemorySettingsTab", () => ({ MemorySettingsTab: () => null }));
vi.mock("./settings/LibrySection", () => ({ default: () => null }));
vi.mock("./settings/ShortcutsTab", () => ({ default: () => null }));
vi.mock("./settings/SecurityTab", () => ({ default: () => null }));
vi.mock("./settings/LayoutTab", () => ({ default: () => null }));
vi.mock("./settings/ApiKeysTab", () => ({ default: () => null }));

const initialData: Record<string, unknown> = {
  "/api/model-library": {
    models: [],
    providers: [],
    defaultModelId: null,
    commitModelId: null,
    visionModelId: null,
    audioModelId: null,
    librarianModelId: null,
    projectModes: {},
    concurrency: { providerMaxLLMSlots: {} },
  },
  "/api/providers": [],
  "/api/settings/webclaw": { url: "", hasApiKey: false },
  "/api/settings/tavily": { hasApiKey: false },
  "/api/settings/concurrency": { config: {}, stats: null },
  "/api/pi/packages": [],
  "/api/pi/available": { extensions: [], skills: [], prompts: [], themes: [] },
  "/api/pi": { skills: [] },
};

function response(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: unknown) => response(initialData[String(input)] ?? {}));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function renderSettings(lang: "fr" | "en") {
  localStorage.setItem("pi-web-language", lang);
  render(
    <I18nProvider>
      <SettingsModal onClose={vi.fn()} session={{}} />
    </I18nProvider>,
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/model-library"));
}

describe("SettingsModal — libellés i18n (pass 2a)", () => {
  it("en anglais : onglet « Analysis Models » en anglais", async () => {
    await renderSettings("en");

    expect(screen.getByText("SETTINGS")).toBeTruthy();

    fireEvent.click(screen.getByText("Analysis Models"));
    expect(await screen.findByText("How file analysis works")).toBeTruthy();
    expect(screen.getByText("PDFs & Text")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Vision model" })).toBeTruthy();
    // « API Key » : un libellé pour WebClaw, un pour Tavily.
    expect(screen.getAllByText("API Key")).toHaveLength(2);

    fireEvent.click(screen.getByText("General"));
    expect(screen.getByText("WEB INTERFACE AUTHENTICATION")).toBeTruthy();
    expect(screen.getByText("Username")).toBeTruthy();
    expect(screen.getByText("Password")).toBeTruthy();
  });

  it("en français : les mêmes libellés sont en français", async () => {
    await renderSettings("fr");

    expect(screen.getByText("RÉGLAGES")).toBeTruthy();

    fireEvent.click(screen.getByText("Modèles d'analyse"));
    expect(await screen.findByText("Fonctionnement de l'analyse de fichiers")).toBeTruthy();
    expect(screen.getByText("PDF et texte")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Modèle de vision" })).toBeTruthy();
    expect(screen.getAllByText("Clé API")).toHaveLength(2);

    // Les anciennes chaînes anglaises ne subsistent pas en interface française.
    expect(screen.queryByText("How file analysis works")).toBeNull();
    expect(screen.queryByText("API Key")).toBeNull();

    fireEvent.click(screen.getByText("Général"));
    expect(screen.getByText("AUTHENTIFICATION DE L'INTERFACE WEB")).toBeTruthy();
    expect(screen.getByText("Nom d'utilisateur")).toBeTruthy();
    expect(screen.getByText("Mot de passe")).toBeTruthy();
    expect(screen.queryByText("WEB INTERFACE AUTHENTICATION")).toBeNull();
  });
});
