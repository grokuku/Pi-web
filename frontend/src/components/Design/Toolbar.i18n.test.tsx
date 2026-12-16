// @vitest-environment jsdom
/**
 * Pass 2b — la barre d'outils de l'éditeur de design suivait encore la langue
 * de l'interface : en anglais elle affichait « Envoyer le design au chat » (FR
 * codé en dur) et en français « Back to design list » / « Undo » / « Redo » /
 * « Save » / « Preview » / « Export ».
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { Toolbar } from "./Toolbar";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function renderToolbar(lang: "fr" | "en") {
  localStorage.setItem("pi-web-language", lang);
  return render(
    <I18nProvider>
      <Toolbar
        onBack={vi.fn()}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onSave={vi.fn()}
        onPreview={vi.fn()}
        onSendToChat={vi.fn()}
        onExport={vi.fn()}
        isDirty
      />
    </I18nProvider>,
  );
}

describe("Design Toolbar — libellés i18n (pass 2b)", () => {
  it("en français : infobulles et libellé de retour en français", () => {
    renderToolbar("fr");

    expect(screen.getByTitle("Retour à la liste des designs")).toBeTruthy();
    expect(screen.getByTitle("Envoyer le design au chat")).toBeTruthy();
    expect(screen.getByText("← Retour")).toBeTruthy();
    expect(screen.getByText("Exporter")).toBeTruthy();

    expect(screen.queryByTitle("Back to design list")).toBeNull();
    expect(screen.queryByTitle("Undo")).toBeNull();
  });

  it("en anglais : plus aucune chaîne française", () => {
    renderToolbar("en");

    expect(screen.getByTitle("Back to design list")).toBeTruthy();
    expect(screen.getByTitle("Send design to chat")).toBeTruthy();
    expect(screen.getByText("Export")).toBeTruthy();

    // Le libellé FR qui fuyait en interface anglaise a disparu.
    expect(screen.queryByTitle("Envoyer le design au chat")).toBeNull();
  });
});
