// @vitest-environment jsdom
/**
 * StatusBar — indicateur de taille du contexte.
 *
 * Défaut corrigé : après une compaction, l'indicateur restait figé sur la
 * valeur du tour précédent (le SDK renvoie `contextUsage.tokens = null` et le
 * front ignorait cette mise à jour). Il doit désormais afficher un état
 * HONNÊTE (« compacté — taille exacte au prochain message ») jusqu'à la mesure
 * réelle du tour suivant, et continuer à se mettre à jour normalement hors
 * compaction.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { StatusBar } from "./StatusBar";
import { OPEN_MODEL_SELECTOR_EVENT } from "../../utils/open-model-selector";
import type { ContextStats } from "../../utils/context-usage";

const SESSION = { model: { name: "DeepSeek V4.1", contextWindow: 1048576 }, thinkingLevel: "off" };

function renderBar(stats: ContextStats | null) {
  return render(
    <I18nProvider>
      <StatusBar
        activeProject={null}
        isStreaming={false}
        stats={stats}
        session={SESSION}
        connected
        activeMode="code"
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "fr");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("StatusBar — taille du contexte", () => {
  it("affiche la mesure réelle hors compaction (non-régression)", () => {
    renderBar({ tokens: 42000, contextPercent: 4, totalTokens: 1000 });
    expect(screen.getByText("ctx 42.0K")).toBeTruthy();
    expect(screen.getByText("4%")).toBeTruthy();
    expect(screen.getByText("/1M")).toBeTruthy();
  });

  it("après compaction : plus d'ancienne valeur, état explicite « compacté »", () => {
    renderBar({ tokens: null, contextPercent: null, totalTokens: 1000 });
    expect(screen.queryByText("ctx 649.6K")).toBeNull();
    expect(screen.queryByText(/^ctx \d/)).toBeNull();
    const label = screen.getByText("ctx — compacté");
    expect(label).toBeTruthy();
    // Le titre explique POURQUOI la valeur est absente (prochain message).
    expect(label.getAttribute("title")).toContain("prochain message");
    // Aucun pourcentage inventé.
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("retrouve un nombre réel dès que le tour suivant fournit la mesure", () => {
    const { rerender } = renderBar({ tokens: null, contextPercent: null, totalTokens: 1000 });
    expect(screen.getByText("ctx — compacté")).toBeTruthy();
    rerender(
      <I18nProvider>
        <StatusBar
          activeProject={null}
          isStreaming={false}
          stats={{ tokens: 18500, contextPercent: 2, totalTokens: 1000 }}
          session={SESSION}
          connected
          activeMode="code"
        />
      </I18nProvider>,
    );
    expect(screen.queryByText("ctx — compacté")).toBeNull();
    expect(screen.getByText("ctx 18.5K")).toBeTruthy();
  });
});

// ── ① Modèle de la session introuvable : état EXPLICITE + action ──
// Avant : la barre n'affichait RIEN quand `session.model` était absent (ou
// opaque quand le fournisseur valait la sentinelle `unknown`), et le SDK
// émettait ensuite « No API key found for the selected model ».
function renderSessionBar(session: any) {
  return render(
    <I18nProvider>
      <StatusBar
        activeProject={null}
        isStreaming={false}
        stats={null}
        session={session}
        connected
        activeMode="code"
      />
    </I18nProvider>,
  );
}

describe("StatusBar — modèle de la session introuvable", () => {
  it("`session.model` absent ⇒ état explicite « Modèle introuvable — choisir un modèle »", () => {
    renderSessionBar({ model: null, thinkingLevel: "off" });

    const el = screen.getByTestId("status-model-missing");
    expect(el.textContent).toContain("Modèle introuvable");
    expect(el.textContent).toContain("choisir un modèle");
  });

  it("fournisseur `unknown` ⇒ état explicite, identifiant brut seulement s'il est lisible", () => {
    renderSessionBar({
      model: { id: "ghost-model", name: "Fantôme", provider: "unknown" },
      thinkingLevel: "off",
    });

    const el = screen.getByTestId("status-model-missing");
    expect(el.textContent).toContain("Modèle introuvable");
    // L'identifiant brut est montré (lisible) mais JAMAIS présenté comme un nom.
    expect(el.textContent).toContain("ghost-model");
    expect(el.textContent).not.toContain("Fantôme");
  });

  it("modèle retiré de la bibliothèque (`modelResolved: false`) ⇒ état explicite mêlé à un nom présent", () => {
    renderSessionBar({
      model: { id: "disparu", name: "Modele Disparu", provider: "p1" },
      modelResolved: false,
      modelError: "Modèle « p1/disparu » introuvable dans la bibliothèque — choisir un modèle",
      thinkingLevel: "off",
    });

    const el = screen.getByTestId("status-model-missing");
    expect(el.textContent).toContain("Modèle introuvable");
    // L'explication du backend est reprise en info-bulle (jamais un nom inventé).
    expect(el.getAttribute("title")).toContain("introuvable dans la bibliothèque");
    expect(screen.queryByText("Modele Disparu")).toBeNull();
  });

  it("modèle résolu ⇒ nom affiché, aucun état « introuvable » (non-régression)", () => {
    renderSessionBar({
      model: { id: "qwen", name: "Qwen4 Balanced", provider: "p1" },
      modelResolved: true,
      thinkingLevel: "off",
    });

    expect(screen.queryByTestId("status-model-missing")).toBeNull();
    expect(screen.getByText("Qwen4 Balanced")).toBeTruthy();
  });

  it("le clic sur l'état introuvable demande l'ouverture du sélecteur de modèle", () => {
    const spy = vi.fn();
    window.addEventListener(OPEN_MODEL_SELECTOR_EVENT, spy);
    try {
      renderSessionBar({ model: null, thinkingLevel: "off" });
      fireEvent.click(screen.getByTestId("status-model-missing"));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_MODEL_SELECTOR_EVENT, spy);
    }
  });

  it("sans session (page d'accueil) ⇒ aucun état « introuvable »", () => {
    renderSessionBar(null);
    expect(screen.queryByTestId("status-model-missing")).toBeNull();
  });

  it("libellé traduit en anglais", () => {
    localStorage.setItem("pi-web-language", "en");
    renderSessionBar({ model: null, thinkingLevel: "off" });
    expect(screen.getByTestId("status-model-missing").textContent).toContain("Model not found");
  });
});
