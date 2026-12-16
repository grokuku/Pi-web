// @vitest-environment jsdom
/**
 * Réglages / routage — pass 2c i18n : les libellés qui restaient en dur dans
 * les onglets (Extensions, Disposition, Raccourcis, Clés API), dans la section
 * des ressources, dans le bloc des seuils de la modale de routage et dans les
 * libellés de panneaux (`PANEL_LABEL_KEYS`) suivent la langue de l'interface.
 *
 * Chaque zone est rendue dans les DEUX langues : la valeur attendue est celle
 * du dictionnaire actif (donc plus figée dans le JSX).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import { SettingsModal } from "../SettingsModal";
import LayoutTab from "./LayoutTab";
import ResourceSection from "./ResourceSection";
import ShortcutsTab from "./ShortcutsTab";
import ApiKeysTab from "./ApiKeysTab";
import { RoutingConfigModal } from "../RoutingConfigModal";
import type { PanelId } from "../../../types";

vi.mock("../../../utils/holaf-toast", () => ({ toast: vi.fn() }));
vi.mock("../../common/ModalDialog", () => ({
  ModalDialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../ModelLibraryModal", () => ({ ProvidersTab: () => null, ModelsTab: () => null }));
vi.mock("../MemorySettingsTab", () => ({ MemorySettingsTab: () => null }));
vi.mock("./LibrySection", () => ({ default: () => null }));
vi.mock("./DockerHubSection", () => ({ default: () => null }));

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
  "/api/agent-keys": { keys: [] },
  "/api/librarian/keys": { keys: [] },
};

function response(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: unknown) => response(initialData[String(input)] ?? {}));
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

function renderIn(lang: "fr" | "en", ui: React.ReactNode) {
  localStorage.setItem("pi-web-language", lang);
  return render(<I18nProvider>{ui}</I18nProvider>);
}

async function openSettingsTab(lang: "fr" | "en", tabLabel: string) {
  localStorage.setItem("pi-web-language", lang);
  render(
    <I18nProvider>
      <SettingsModal onClose={vi.fn()} session={{}} />
    </I18nProvider>,
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/model-library"));
  fireEvent.click(screen.getByText(tabLabel));
}

describe("SettingsModal — onglet « Extensions & Compétences » (pass 2c)", () => {
  it("en anglais : en-tête de rechargement, sous-onglets et état vide en anglais", async () => {
    await openSettingsTab("en", "Extensions & Skills");

    expect(
      screen.getByText(/Extensions and skills are loaded when a Pi session starts/),
    ).toBeTruthy();
    expect(screen.getByText("Reload session")).toBeTruthy();
    expect(screen.getByText("PACKAGES")).toBeTruthy();
    expect(screen.getByText("RESOURCES")).toBeTruthy();
    expect(screen.getByText("No packages installed yet.")).toBeTruthy();
    expect(screen.getByText("Config:")).toBeTruthy();
  });

  it("en français : les mêmes libellés sont en français", async () => {
    await openSettingsTab("fr", "Extensions & Compétences");

    expect(
      screen.getByText(/Les extensions et les compétences sont chargées au démarrage/),
    ).toBeTruthy();
    expect(screen.getByText("Recharger la session")).toBeTruthy();
    expect(screen.getByText("PAQUETS")).toBeTruthy();
    expect(screen.getByText("RESSOURCES")).toBeTruthy();
    expect(screen.getByText("Aucun paquet installé pour le moment.")).toBeTruthy();
    expect(screen.getByText("Config :")).toBeTruthy();
    // Les anciennes chaînes anglaises ne subsistent pas en interface française.
    expect(screen.queryByText("No packages installed yet.")).toBeNull();
    expect(screen.queryByText("PACKAGES")).toBeNull();
  });
});

describe("SettingsModal — onglet « Modèles d'analyse » (pass 2c)", () => {
  it("en français : les titres des blocs de modèles sont traduits", async () => {
    await openSettingsTab("fr", "Modèles d'analyse");

    expect(await screen.findByText(/Modèle de vision/)).toBeTruthy();
    expect(screen.getByText(/Modèle audio \/ transcription/)).toBeTruthy();
    expect(screen.getByText(/Modèle de message de commit/)).toBeTruthy();
    expect(screen.getByText(/Modèle du libraire/)).toBeTruthy();
    expect(screen.getByText(/Configuration Webclaw/)).toBeTruthy();
    expect(screen.getByText(/Clé API Tavily/)).toBeTruthy();
    // Option « aucun modèle » du sélecteur de vision.
    expect(screen.getByText("— Aucun (utiliser le modèle principal) —")).toBeTruthy();
    // Les anciennes chaînes anglaises ne subsistent pas.
    expect(screen.queryByText("Webclaw Configuration")).toBeNull();
    expect(screen.queryByText("— None (use main model) —")).toBeNull();
  });

  it("en anglais : les mêmes titres restent en anglais", async () => {
    await openSettingsTab("en", "Analysis Models");

    expect((await screen.findAllByText(/Vision Model/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Webclaw Configuration/)).toBeTruthy();
    expect(screen.getByText("— None (use main model) —")).toBeTruthy();
  });
});

describe("ResourceSection — libellés et état vide (pass 2c)", () => {
  const noop = () => {};

  it("en anglais : « No skills configured »", () => {
    renderIn("en", <ResourceSection type="skills" items={[]} available={[]} onToggle={noop} onAdd={noop} disabled={false} />);
    expect(screen.getByText("Skills")).toBeTruthy();
    expect(screen.getByText("No skills configured")).toBeTruthy();
  });

  it("en français : libellé traduit et message accordé", () => {
    renderIn("fr", <ResourceSection type="skills" items={[]} available={[]} onToggle={noop} onAdd={noop} disabled={false} />);
    expect(screen.getByText("Compétences")).toBeTruthy();
    expect(screen.getByText("Aucune compétence configurée")).toBeTruthy();
    expect(screen.queryByText("No skills configured")).toBeNull();
  });
});

describe("LayoutTab — libellés de disposition et noms de panneaux (pass 2c)", () => {
  it("en anglais : libellés de disposition anglais", () => {
    renderIn("en", <LayoutTab onLayoutChange={() => {}} />);
    expect(screen.getByText("◫ Side by side")).toBeTruthy();
    expect(screen.getByText("2 PANELS")).toBeTruthy();
    expect(screen.getByText("3 PANELS")).toBeTruthy();
    // Noms de panneaux (ex-PANEL_LABELS de types.ts) : lus via PANEL_LABEL_KEYS.
    expect(screen.getByText("Files")).toBeTruthy();
  });

  it("en français : libellés de disposition et noms de panneaux français", () => {
    renderIn("fr", <LayoutTab onLayoutChange={() => {}} />);
    expect(screen.getByText("◫ Côte à côte")).toBeTruthy();
    expect(screen.getByText("2 PANNEAUX")).toBeTruthy();
    expect(screen.getByText("3 PANNEAUX")).toBeTruthy();
    expect(screen.getByText("Fichiers")).toBeTruthy();
    expect(screen.queryByText("◫ Side by side")).toBeNull();
    expect(screen.queryByText("Files")).toBeNull();
  });
});

describe("ShortcutsTab — descriptions de raccourcis (pass 2c)", () => {
  it("en anglais : descriptions anglaises", () => {
    renderIn("en", <ShortcutsTab />);
    expect(screen.getByText("Send the message")).toBeTruthy();
    expect(screen.getByText("Close the modal")).toBeTruthy();
    expect(screen.getByText("APPLICATION")).toBeTruthy();
  });

  it("en français : descriptions françaises", () => {
    renderIn("fr", <ShortcutsTab />);
    expect(screen.getByText("Envoyer le message")).toBeTruthy();
    expect(screen.getByText("Fermer la modale")).toBeTruthy();
    expect(screen.queryByText("Send the message")).toBeNull();
  });
});

describe("ApiKeysTab — clés API de l'agent et du libraire (pass 2c)", () => {
  it("en anglais : en-têtes et boutons anglais", async () => {
    renderIn("en", <ApiKeysTab />);
    expect(await screen.findByText("Librarian API Keys")).toBeTruthy();
    expect(screen.getByText("+ Create")).toBeTruthy();
    expect(screen.getByText("+ Generate")).toBeTruthy();
    expect(screen.getByText("No API keys yet. Create one to enable the agent API.")).toBeTruthy();
  });

  it("en français : en-têtes et boutons français", async () => {
    renderIn("fr", <ApiKeysTab />);
    expect(await screen.findByText("Clés API du libraire")).toBeTruthy();
    expect(screen.getByText("+ Créer")).toBeTruthy();
    expect(screen.getByText("+ Générer")).toBeTruthy();
    expect(
      screen.getByText("Aucune clé API pour le moment. Créez-en une pour activer l'API agent."),
    ).toBeTruthy();
    expect(screen.queryByText("+ Create")).toBeNull();
  });
});

describe("RoutingConfigModal — bloc des seuils (pass 2c)", () => {
  function renderRouting(lang: "fr" | "en") {
    localStorage.setItem("pi-web-language", lang);
    render(
      <I18nProvider>
        <RoutingConfigModal
          onClose={vi.fn()}
          onSave={vi.fn(async () => {})}
          models={[]}
          providers={[]}
          config={null}
        />
      </I18nProvider>,
    );
  }

  it("en français : titres, bornes et aides en français", () => {
    renderRouting("fr");
    expect(screen.getByText(/Seuil de risque \(review\)/)).toBeTruthy();
    expect(screen.getByText("🎯 Confiance minimale")).toBeTruthy();
    expect(screen.getAllByText("0% (permissif)").length).toBeGreaterThan(0);
    expect(screen.getByText("0% (jamais)")).toBeTruthy();
    expect(screen.getByText("100% (toujours)")).toBeTruthy();
    expect(screen.getByText(/Classifieur de triage \(optionnel\)/)).toBeTruthy();
  });

  it("en anglais : les mêmes libellés sont en anglais", () => {
    renderRouting("en");
    expect(screen.getByText(/Review risk threshold/)).toBeTruthy();
    expect(screen.getByText("🎯 Minimum confidence")).toBeTruthy();
    expect(screen.getByText(/0% \(never\)/)).toBeTruthy();
    expect(screen.getByText(/Optional triage classifier/)).toBeTruthy();
    expect(screen.queryByText(/Seuil de risque \(review\)/)).toBeNull();
  });
});

// `PanelId` est cité pour garder le lien explicite avec PANEL_LABEL_KEYS.
const _panelIds: PanelId[] = ["pi", "terminal", "files", "skills"];
void _panelIds;
