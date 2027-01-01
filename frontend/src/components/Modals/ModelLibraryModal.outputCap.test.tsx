// @vitest-environment jsdom
/**
 * Indication du PLAFOND DE SORTIE dans la bibliothèque de modèles.
 *
 * Ce que l'utilisateur voit à côté de la case « sortie max » d'un modèle :
 *   - fenêtre de contexte + marge + plafond (`fenêtre − marge`) + maximum effectif ;
 *   - « plafonné à X » quand la valeur saisie dépasse le plafond ;
 *   - « fenêtre inconnue — pas de plafond » (AUCUN chiffre de plafond inventé) ;
 *   - la mention que la limite réelle change à chaque requête ;
 *   - le renvoi vers le réglage de la marge.
 *
 * Les VALEURS sont calculées par le serveur (`GET /api/model-library/output-cap`,
 * formule unique : backend/src/pi/output-cap.ts) : ici on simule cette réponse et
 * on vérifie l'AFFICHAGE (aucune formule n'est réimplémentée côté front).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ModelsTab, OutputCapHint, asOutputCapIndication } from "./ModelLibraryModal";
import type { ModelLibrary, OutputCapIndication, ProviderConfig } from "../../types";

const provider: ProviderConfig = {
  id: "p1",
  name: "Local",
  type: "ollama",
  baseUrl: "http://local/v1",
  maxConcurrentCalls: 3,
  discoveredModels: [],
  connectionStatus: "ok",
};

const library: ModelLibrary = {
  models: [
    {
      id: "m1",
      providerId: "p1",
      modelId: "gemma3:27b",
      name: "Gemma 3",
      isDefault: true,
      reasoning: false,
      vision: true,
      contextWindow: 131072,
      maxTokens: 16384,
    },
  ],
  defaultModelId: "m1",
  commitModelId: null,
  visionModelId: null,
  audioModelId: null,
  librarianModelId: null,
  projectModes: {},
};

/** Réponse serveur simulée (mêmes champs que `GET /api/model-library/output-cap`). */
let capResponse: any = {
  fenetre: 131072,
  marge: 1311,
  margeSource: "auto",
  plafond: 129761,
  sortieEffective: 16384,
  plafonne: false,
};

function capQueries(): string[] {
  return (globalThis.fetch as any).mock.calls
    .map((c: any[]) => String(c[0]))
    .filter((u: string) => u.includes("/api/model-library/output-cap"));
}

function renderModelsTab(onOpenMarginSettings?: () => void) {
  return render(
    <I18nProvider>
      <ModelsTab
        library={library}
        providers={[provider]}
        onAdd={vi.fn(async () => {})}
        onUpdate={vi.fn(async () => {})}
        onRemove={vi.fn()}
        onSetDefault={vi.fn()}
        loading={false}
        setLoading={vi.fn()}
        setError={vi.fn()}
        setStatus={vi.fn()}
        refreshLibrary={vi.fn(async () => {})}
        onOpenMarginSettings={onOpenMarginSettings}
      />
    </I18nProvider>
  );
}

/** Ouvre le panneau d'édition inline du modèle en cliquant sur son crayon (dernière icône de la ligne). */
function openEditor() {
  const rowButton = screen.getByText("Gemma 3").closest("button");
  const icons = rowButton?.querySelectorAll("svg") ?? [];
  fireEvent.click(icons[icons.length - 1] as Element);
}

beforeEach(() => {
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
  capResponse = {
    fenetre: 131072,
    marge: 1311,
    margeSource: "auto",
    plafond: 129761,
    sortieEffective: 16384,
    plafonne: false,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("/api/model-library/output-cap")) {
        return { ok: true, status: 200, json: async () => capResponse } as any;
      }
      return { ok: true, status: 200, json: async () => library } as any;
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OutputCapHint — affichage", () => {
  const base: OutputCapIndication = {
    fenetre: 131072,
    marge: 1311,
    margeSource: "auto",
    plafond: 129761,
    sortieEffective: 16384,
    plafonne: false,
  };

  it("fenêtre connue : fenêtre + marge + plafond + maximum effectif + mention par requête", () => {
    render(<I18nProvider><OutputCapHint indication={base} /></I18nProvider>);
    const bloc = screen.getByTestId("output-cap-hint");
    expect(bloc.textContent).toContain("OUTPUT CAP");
    expect(bloc.textContent).toContain("131 072"); // fenêtre
    expect(bloc.textContent).toContain("1 311"); // marge automatique
    expect(bloc.textContent).toContain("129 761"); // plafond = fenêtre − marge
    expect(bloc.textContent).toContain("16 384"); // maximum effectif
    expect(bloc.textContent).toContain("on every request"); // limite réelle recalculée
    expect(bloc.textContent).not.toContain("capped at");
  });

  it("valeur saisie > plafond : « plafonné à X » ET maximum effectif = plafond", () => {
    render(
      <I18nProvider>
        <OutputCapHint indication={{ ...base, sortieEffective: 129761, plafonne: true }} />
      </I18nProvider>
    );
    const bloc = screen.getByTestId("output-cap-hint");
    expect(bloc.textContent).toContain("capped at 129 761");
    expect(bloc.textContent).toContain("Effective maximum: 129 761");
  });

  it("marge RÉGLÉE : l'origine est signalée", () => {
    render(
      <I18nProvider>
        <OutputCapHint indication={{ ...base, marge: 4096, margeSource: "reglee", plafond: 126976 }} />
      </I18nProvider>
    );
    expect(screen.getByTestId("output-cap-hint").textContent).toContain("Configured margin: 4 096");
  });

  it("fenêtre INCONNUE : mention explicite, AUCUN chiffre de plafond", () => {
    render(
      <I18nProvider>
        <OutputCapHint
          indication={{ fenetre: null, marge: null, margeSource: null, plafond: null, sortieEffective: 16384, plafonne: false }}
        />
      </I18nProvider>
    );
    const txt = screen.getByTestId("output-cap-hint").textContent ?? "";
    expect(txt).toContain("Unknown window — no cap");
    expect(txt).not.toContain("Cap (");
    expect(txt).not.toContain("capped at");
    expect(txt).toContain("16 384"); // la valeur saisie, telle quelle
  });

  it("aucune sortie max déclarée : mention dédiée, pas de maximum effectif", () => {
    render(<I18nProvider><OutputCapHint indication={{ ...base, sortieEffective: null }} /></I18nProvider>);
    const txt = screen.getByTestId("output-cap-hint").textContent ?? "";
    expect(txt).toContain("No declared max output");
    expect(txt).not.toContain("Effective maximum");
  });

  it("indication absente (serveur pas encore répondu) : rien plutôt qu'un chiffre faux", () => {
    render(<I18nProvider><OutputCapHint indication={null} /></I18nProvider>);
    expect(screen.queryByTestId("output-cap-hint")).toBeNull();
  });

  it("renvoi vers la marge : bouton quand le réglage est atteignable, sinon simple mention", () => {
    const onOpen = vi.fn();
    render(<I18nProvider><OutputCapHint indication={base} onOpenMarginSettings={onOpen} /></I18nProvider>);
    fireEvent.click(screen.getByRole("button", { name: /output margin/i }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    cleanup();
    render(<I18nProvider><OutputCapHint indication={base} /></I18nProvider>);
    expect(screen.getByTestId("output-cap-hint").textContent).toContain("Settings → General → ⤒ OUTPUT CAP");
  });
});

describe("asOutputCapIndication — contrat tolérant", () => {
  it("accepte la réponse du serveur", () => {
    expect(asOutputCapIndication({
      fenetre: 131072, marge: 1311, margeSource: "auto", plafond: 129761, sortieEffective: 16384, plafonne: false,
    })).toEqual({
      fenetre: 131072, marge: 1311, margeSource: "auto", plafond: 129761, sortieEffective: 16384, plafonne: false,
    });
  });

  it("rejette tout ce qui n'est pas l'indication (jamais de chiffre fabriqué)", () => {
    expect(asOutputCapIndication(null)).toBeNull();
    expect(asOutputCapIndication("nope")).toBeNull();
    expect(asOutputCapIndication([])).toBeNull();
    expect(asOutputCapIndication({ models: [] })).toBeNull();
    // Champs illisibles → null (pas 0, pas NaN affiché).
    expect(asOutputCapIndication({ fenetre: "x", plafond: null, sortieEffective: "y", plafonne: "oui" })).toEqual({
      fenetre: null, marge: null, margeSource: null, plafond: null, sortieEffective: null, plafonne: false,
    });
  });
});

describe("ModelsTab — indication du plafond du modèle en cours d'édition", () => {
  it("ouvrir le crayon → l'indication vient du SERVEUR (aucune formule recalculée ici)", async () => {
    renderModelsTab();
    openEditor();
    await waitFor(() => expect(screen.getByTestId("output-cap-hint")).toBeTruthy());
    expect(screen.getByTestId("output-cap-hint").textContent).toContain("129 761");
    const q = capQueries();
    expect(q.length).toBeGreaterThan(0);
    expect(q[q.length - 1]).toContain("contextWindow=131072");
    expect(q[q.length - 1]).toContain("maxTokens=16384");
  });

  it("valeur saisie au-dessus du plafond → « plafonné à » (état serveur plafonne:true)", async () => {
    capResponse = {
      fenetre: 131072, marge: 1311, margeSource: "auto",
      plafond: 129761, sortieEffective: 129761, plafonne: true,
    };
    renderModelsTab();
    openEditor();
    const field = await waitFor(() => screen.getByPlaceholderText("16384"));
    fireEvent.change(field, { target: { value: "200000" } });
    await waitFor(() => expect(screen.getByTestId("output-cap-hint").textContent).toContain("capped at 129 761"));
    // La valeur saisie est bien transmise au calcul serveur.
    await waitFor(() => expect(capQueries().some((u) => u.includes("maxTokens=200000"))).toBe(true));
  });

  it("fenêtre inconnue (serveur sans fenêtre) → mention, pas de plafond chiffré", async () => {
    capResponse = {
      fenetre: null, marge: null, margeSource: null,
      plafond: null, sortieEffective: 16384, plafonne: false,
    };
    renderModelsTab();
    openEditor();
    await waitFor(() =>
      expect(screen.getByTestId("output-cap-hint").textContent).toContain("Unknown window — no cap")
    );
    expect(screen.getByTestId("output-cap-hint").textContent).not.toContain("capped at");
  });

  it("le renvoi vers le réglage de la marge est cliquable quand la modale le fournit", async () => {
    const onOpen = vi.fn();
    renderModelsTab(onOpen);
    openEditor();
    await waitFor(() => expect(screen.getByTestId("output-cap-hint")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /output margin/i }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("i18n — mêmes libellés en FRANÇAIS (parité fr/en)", () => {
  it("les 4 lignes + mentions sont traduites en français", () => {
    localStorage.setItem("pi-web-language", "fr");
    try {
      render(
        <I18nProvider>
          <OutputCapHint
            indication={{
              fenetre: 131072, marge: 1311, margeSource: "auto",
              plafond: 129761, sortieEffective: 129761, plafonne: true,
            }}
          />
        </I18nProvider>
      );
      const txt = screen.getByTestId("output-cap-hint").textContent ?? "";
      expect(txt).toContain("PLAFOND DE SORTIE");
      expect(txt).toContain("Fenêtre de contexte : 131 072");
      expect(txt).toContain("Marge automatique : 1 311");
      expect(txt).toContain("Plafond (fenêtre − marge, entrée vide) : 129 761");
      expect(txt).toContain("Maximum effectif : 129 761");
      expect(txt).toContain("plafonné à 129 761");
      expect(txt).toContain("chaque requête");
      expect(txt).toContain("Réglages → Général → ⤒ PLAFOND DE SORTIE");

      cleanup();
      render(
        <I18nProvider>
          <OutputCapHint
            indication={{ fenetre: null, marge: null, margeSource: null, plafond: null, sortieEffective: 16384, plafonne: false }}
          />
        </I18nProvider>
      );
      expect(screen.getByTestId("output-cap-hint").textContent).toContain("Fenêtre inconnue — pas de plafond");
    } finally {
      localStorage.removeItem("pi-web-language");
    }
  });
});
