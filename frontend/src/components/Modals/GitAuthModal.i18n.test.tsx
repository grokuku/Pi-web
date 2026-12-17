// @vitest-environment jsdom
/**
 * Pass 2b — les modales Git suivaient encore la langue de l'interface.
 *
 * `GitAuthModal` et `GitIdentityModal` poussaient des chaînes EN codées en dur
 * (« GIT AUTHENTICATION REQUIRED », « USERNAME », « PASSWORD / TOKEN »,
 * placeholders, phrases d'explication, messages d'erreur affichés par
 * `setError("…")`) : en interface française, toute la modale restait anglaise.
 * Ce test rend les modales dans les DEUX langues et vérifie que chaque texte
 * vient bien de la langue active.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { GitAuthModal } from "./GitAuthModal";
import { GitIdentityModal } from "./GitIdentityModal";
import type { Project } from "../../types";

function makeProject(remote: string): Project {
  return {
    id: "p1",
    name: "Yuki",
    storage: "local",
    versioning: "git",
    cwd: "/projects/Yuki",
    git: { remote, branch: "main", provider: "github", lastSync: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as Project;
}

beforeEach(() => {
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
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function renderAuth(lang: "fr" | "en", remote = "https://github.com/grokuku/Yuki.git") {
  localStorage.setItem("pi-web-language", lang);
  return render(
    <I18nProvider>
      <GitAuthModal project={makeProject(remote)} onClose={vi.fn()} onConfigured={vi.fn()} />
    </I18nProvider>,
  );
}

function renderIdentity(lang: "fr" | "en") {
  localStorage.setItem("pi-web-language", lang);
  return render(
    <I18nProvider>
      <GitIdentityModal project={makeProject("https://github.com/grokuku/Yuki.git")} onClose={vi.fn()} onConfigured={vi.fn()} />
    </I18nProvider>,
  );
}

describe("GitAuthModal — libellés i18n (pass 2b)", () => {
  it("en français : titre, libellés, placeholders et aide en français", () => {
    renderAuth("fr");

    expect(screen.getByText("AUTHENTIFICATION GIT REQUISE")).toBeTruthy();
    expect(screen.getByText("NOM D'UTILISATEUR (OPTIONNEL)")).toBeTruthy();
    expect(screen.getByText("MOT DE PASSE / JETON")).toBeTruthy();
    expect(screen.getByPlaceholderText("votre-nom-github")).toBeTruthy();
    expect(screen.getByText(/Le dépôt distant exige une authentification/)).toBeTruthy();
    expect(screen.getByText(/volume de données de Pi-Web/)).toBeTruthy();

    // Les chaînes anglaises d'origine ne subsistent pas.
    expect(screen.queryByText("GIT AUTHENTICATION REQUIRED")).toBeNull();
    expect(screen.queryByText(/USERNAME/)).toBeNull();
    expect(screen.queryByText(/The remote repository requires authentication/)).toBeNull();
  });

  it("en anglais : mêmes libellés en anglais", () => {
    renderAuth("en");

    expect(screen.getByText("GIT AUTHENTICATION REQUIRED")).toBeTruthy();
    expect(screen.getByText("USERNAME (OPTIONAL)")).toBeTruthy();
    expect(screen.getByText("PASSWORD / TOKEN")).toBeTruthy();
    expect(screen.getByPlaceholderText("your-github-username")).toBeTruthy();
    expect(screen.getByText(/The remote repository requires authentication/)).toBeTruthy();

    expect(screen.queryByText("AUTHENTIFICATION GIT REQUISE")).toBeNull();
  });

  it("message d'erreur affiché (setError) traduit", () => {
    renderAuth("fr");
    // Jeton vide + Entrée ⇒ handleSave ⇒ message d'erreur affiché (le nom
    // d'utilisateur, lui, est FACULTATIF : un jeton d'accès n'en a pas).
    fireEvent.keyDown(screen.getByPlaceholderText("votre-nom-github"), { key: "Enter" });
    expect(screen.getByText("Le jeton d'accès est requis")).toBeTruthy();
    expect(screen.queryByText("The access token is required")).toBeNull();
  });

  it("avertissement SSH traduit, avec la commande conservée telle quelle", () => {
    renderAuth("fr", "git@github.com:grokuku/Yuki.git");

    expect(screen.getByText(/Ce dépôt utilise un distant/)).toBeTruthy();
    expect(screen.getByText(/ne peut être utilisé qu'en HTTPS/)).toBeTruthy();
    // La commande git reste un littéral (jamais traduite).
    expect(screen.getByText("git remote set-url origin https://github.com/grokuku/Yuki.git")).toBeTruthy();
  });
});

describe("GitIdentityModal — libellés i18n (pass 2b)", () => {
  it("en français : titre, libellés et message d'erreur en français", () => {
    renderIdentity("fr");

    expect(screen.getByText("IDENTITÉ GIT REQUISE")).toBeTruthy();
    expect(screen.getByText("NOM")).toBeTruthy();
    expect(screen.getByText("EMAIL")).toBeTruthy();
    expect(screen.getByText(/Git a besoin de votre nom et de votre email/)).toBeTruthy();

    fireEvent.keyDown(screen.getByPlaceholderText("John Doe"), { key: "Enter" });
    expect(screen.getByText("Le nom et l'email sont requis")).toBeTruthy();
    expect(screen.queryByText("Both name and email are required")).toBeNull();
  });

  it("en anglais : libellés d'origine conservés", () => {
    renderIdentity("en");

    expect(screen.getByText("GIT IDENTITY REQUIRED")).toBeTruthy();
    expect(screen.getByText("NAME")).toBeTruthy();
    expect(screen.getByText(/Git needs your name and email to create commits/)).toBeTruthy();
  });
});
