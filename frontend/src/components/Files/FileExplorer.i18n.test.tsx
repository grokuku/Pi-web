// @vitest-environment jsdom
/**
 * Pass 2b — l'explorateur de fichiers suivait encore la langue de l'interface.
 *
 * `FileExplorer` poussait une quinzaine de chaînes en dur (« Select a project to
 * browse files... », « Select all files », « Upload files », « Refresh »,
 * « CLEAR », « Select a file to preview », « EDIT » / « SAVE » / « CANCEL »,
 * les messages d'erreur affichés, …) : en interface française tout le panneau
 * restait anglais. Ce test rend le panneau dans les DEUX langues.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { FileExplorer } from "./FileExplorer";
import type { Project } from "../../types";

const project = {
  id: "p1",
  name: "Yuki",
  storage: "local",
  versioning: "git",
  cwd: "/projects/Yuki",
  git: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as Project;

function browseResponse(): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => ({
      path: "/projects/Yuki",
      parent: null,
      entries: [
        { name: "src", type: "dir", size: 0 },
        { name: "README.md", type: "file", size: 12 },
      ],
    }),
  } as unknown as Response;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => browseResponse()));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderExplorer(lang: "fr" | "en", proj: Project | null) {
  localStorage.setItem("pi-web-language", lang);
  return render(
    <I18nProvider>
      <FileExplorer project={proj} />
    </I18nProvider>,
  );
}

describe("FileExplorer — libellés i18n (pass 2b)", () => {
  it("en français : titre du panneau, infobulles et invitation en français", async () => {
    renderExplorer("fr", project);

    await waitFor(() => expect(screen.getByText("src")).toBeTruthy());

    expect(screen.getByText("FICHIERS")).toBeTruthy();
    expect(screen.getByTitle("Tout sélectionner")).toBeTruthy();
    expect(screen.getByTitle("Téléverser des fichiers")).toBeTruthy();
    expect(screen.getByTitle("Actualiser")).toBeTruthy();
    expect(screen.getByTitle("Redimensionner")).toBeTruthy();
    expect(screen.getByText("Sélectionnez un fichier pour l'aperçu")).toBeTruthy();

    // Les chaînes anglaises d'origine ne subsistent pas.
    expect(screen.queryByText("FILES")).toBeNull();
    expect(screen.queryByTitle("Select all files")).toBeNull();
    expect(screen.queryByText("Select a file to preview")).toBeNull();
  });

  it("en anglais : libellés d'origine conservés", async () => {
    renderExplorer("en", project);

    await waitFor(() => expect(screen.getByText("src")).toBeTruthy());

    expect(screen.getByText("FILES")).toBeTruthy();
    expect(screen.getByTitle("Select all files")).toBeTruthy();
    expect(screen.getByText("Select a file to preview")).toBeTruthy();
    expect(screen.queryByText("FICHIERS")).toBeNull();
  });

  it("sans projet actif : invitation traduite", () => {
    renderExplorer("fr", null);
    expect(screen.getByText("Sélectionnez un projet pour parcourir les fichiers...")).toBeTruthy();
    expect(screen.queryByText("Select a project to browse files...")).toBeNull();
  });
});
