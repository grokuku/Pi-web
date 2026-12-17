// @vitest-environment jsdom
/**
 * Tests de la Sidebar — UNE SEULE liste de sous-projets pour un projet LIÉ.
 *
 * Signalement du 2026-12-17 : avec un projet lié sélectionné, les sous-projets
 * apparaissaient DEUX fois dans la barre latérale (liste compacte sous le
 * sélecteur + section « Projets liés » du GitPanel). La liste compacte a été
 * retirée : la section du GitPanel (branche + état + « Tout pousser ») est la
 * liste UNIQUE. Ces tests verrouillent :
 *  - une seule occurrence de chaque nom de sous-projet dans la barre latérale
 *    (même quand l'ancienne clé localStorage pi-web.hide-linked-origins
 *    demandait l'affichage des origines) ;
 *  - la sélection d'un sous-projet reste possible (dropdown du ProjectSwitcher,
 *    case « Masquer les projets déjà liés » décochée) ;
 *  - les contrôles git de la section « Projets liés » sont toujours rendus ;
 *  - un projet SIMPLE (non lié) n'affiche aucune section « Projets liés ».
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { Sidebar } from "./Sidebar";
import type { Project } from "../../types";
import { resetFetchThrottle } from "../../utils/git-verification";

// ── Helpers ─────────────────────────────────────────────

function makeProject(id: string, name: string, overrides: Partial<Project> = {}): Project {
  return {
    id,
    name,
    storage: "local",
    versioning: "git",
    cwd: `/projects/${name}`,
    git: { remote: `https://github.com/example/${name}.git`, branch: "main", provider: "github", lastSync: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

// parseJsonResponse exige un content-type JSON : le mock de fetch doit le fournir.
function jsonResponse(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => data,
  } as unknown as Response;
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

const SUB_NAMES = ["holaf-lib", "Libry", "Pi-Web", "Switchy", "Yuki"];

let projects: Project[];
let linkedGroup: Project;

beforeEach(() => {
  localStorage.setItem("pi-web-language", "fr");
  sessionStorage.clear();
  // Le throttle d'auto-fetch est une mémoire de MODULE : sans purge, le fetch
  // d'un test précédent empêcherait celui du test suivant.
  resetFetchThrottle();
  // État de l'utilisateur au moment du signalement : les « origines » étaient
  // ré-affichées (ancienne clé localStorage). Elle ne doit plus rien changer.
  localStorage.setItem("pi-web.hide-linked-origins", "false");

  const subs = SUB_NAMES.map((name, i) => makeProject(`sub${i}`, name));
  linkedGroup = makeProject("grp", "Pi-Web + Libry (Linked)", {
    storage: "linked",
    cwd: "/projects/Pi-Web+Libry",
    git: undefined as unknown as Project["git"],
    linkedProjectIds: subs.map((s) => s.id),
  });
  projects = [...subs, linkedGroup, makeProject("solo", "SoloProjet")];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url === "/api/settings/version") return jsonResponse({ piWeb: "0.2.1", piAgent: "1.10.0" });
      if (url === "/api/settings/update-check") {
        return jsonResponse({ updateAvailable: false, current: "1.10.0", latest: "1.10.0" });
      }
      if (url === "/api/cbm/status") return jsonResponse({ installed: false });
      if (/^\/api\/projects\/[^/]+\/git\/status$/.test(url)) return jsonResponse(cleanStatus);
      if (/^\/api\/projects\/[^/]+\/git\/fetch$/.test(url)) {
        return jsonResponse({ ok: true, fetchedAt: new Date().toISOString(), status: cleanStatus });
      }
      throw new Error(`unexpected fetch: ${url}`);
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

function renderSidebar(active: Project) {
  return render(
    <I18nProvider>
      <Sidebar
        projects={projects}
        activeProject={active}
        onSelectProject={() => {}}
        onAddProject={() => {}}
        onDeleteProject={() => {}}
        session={null}
        onSendCommand={() => {}}
        onProjectsChanged={() => {}}
        on={() => () => {}}
        send={() => true}
      />
    </I18nProvider>
  );
}

/** Nombre d'éléments FEUILLES dont le texte est exactement `name`. */
function countLeafMatches(container: HTMLElement, name: string): number {
  return Array.from(container.querySelectorAll("*")).filter(
    (el) => el.children.length === 0 && (el.textContent ?? "").trim() === name
  ).length;
}

// ── Tests ───────────────────────────────────────────────

describe("Sidebar — projet lié : une seule liste de sous-projets", () => {
  it("n'affiche chaque sous-projet qu'UNE fois dans la barre latérale", async () => {
    const { container } = renderSidebar(linkedGroup);
    const aside = container.querySelector("aside") as HTMLElement;
    expect(aside).toBeTruthy();

    // Laisse passer le seed git (fetchs mockés) pour que la section
    // « Projets liés » soit rendue avec ses lignes.
    await waitFor(() => expect(aside.textContent).toContain("Projets liés"));
    await screen.findByText("Tout pousser");

    for (const name of SUB_NAMES) {
      expect(countLeafMatches(aside, name), `occurrences de « ${name} »`).toBe(1);
    }

    // La liste du sélecteur (anciennement sous le bloc projet) n'existe plus :
    // aucune ligne indentée « ↳ » hors menu contextuel.
    expect(aside.textContent).not.toContain("↳");
  });

  it("garde les contrôles git de la section « Projets liés » (branche + Tout pousser + identifiants)", async () => {
    renderSidebar(linkedGroup);
    expect(await screen.findByText("Tout pousser")).toBeTruthy();
    // Badge de branche des 5 sous-projets (statut git mocké : « main »).
    expect(screen.getAllByText("main").length).toBe(SUB_NAMES.length);
    // Action globale « Oublier les identifiants » toujours présente.
    expect(screen.getByTestId("forget-host-credentials")).toBeTruthy();
  });

  it("permet toujours de sélectionner un sous-projet via le sélecteur de projets", async () => {
    const onSelectProject = vi.fn();
    render(
      <I18nProvider>
        <Sidebar
          projects={projects}
          activeProject={linkedGroup}
          onSelectProject={onSelectProject}
          onAddProject={() => {}}
          onDeleteProject={() => {}}
          session={null}
          onSendCommand={() => {}}
          onProjectsChanged={() => {}}
          on={() => () => {}}
          send={() => true}
        />
      </I18nProvider>
    );

    // Ouvre le dropdown du ProjectSwitcher (porté dans <body>).
    fireEvent.click(screen.getByTitle("Changer de projet"));
    // Par défaut les membres de groupes liés sont masqués → on décoche.
    fireEvent.click(screen.getByTestId("switcher-hide-already-linked"));

    const option = (await screen.findAllByRole("option")).find(
      (el) => (el.textContent ?? "").trim() === "Yuki"
    );
    expect(option).toBeTruthy();
    fireEvent.click(option!);
    expect(onSelectProject).toHaveBeenCalledTimes(1);
    expect(onSelectProject.mock.calls[0][0].id).toBe("sub4");
  });

  it("projet SIMPLE : aucune section « Projets liés » et le nom n'apparaît qu'une fois", async () => {
    const solo = projects.find((p) => p.id === "solo")!;
    const { container } = renderSidebar(solo);
    const aside = container.querySelector("aside") as HTMLElement;

    await waitFor(() => expect(aside.textContent).toContain("GIT"));
    expect(aside.textContent).not.toContain("Projets liés");
    // Un projet simple n'expose PAS « Tout pousser ».
    expect(screen.queryByText("Tout pousser")).toBeNull();
    // Nom du projet : une fois dans le sélecteur, une fois comme section git.
    expect(countLeafMatches(aside, "SoloProjet")).toBe(2);
    // Aucun sous-projet d'un groupe lié n'apparaît dans la barre latérale.
    for (const name of SUB_NAMES) {
      expect(countLeafMatches(aside, name)).toBe(0);
    }
  });
});
