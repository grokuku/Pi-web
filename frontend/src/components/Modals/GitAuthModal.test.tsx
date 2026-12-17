// @vitest-environment jsdom
/**
 * Tests du GitAuthModal :
 *  - le message d'erreur RÉEL qui a déclenché l'ouverture est affiché
 *    (`initialError`) — il n'est plus perdu derrière le formulaire ;
 *  - un origin SSH est annoncé AVANT la saisie, avec la commande de conversion ;
 *  - le texte « stored in memory only » (FAUX : les identifiants sont persistés
 *    chiffrés) a été remplacé.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { GitAuthModal } from "./GitAuthModal";
import type { Project } from "../../types";

function makeProject(remote: string, provider: "github" | "gitlab" = "github"): Project {
  return {
    id: "p1",
    name: "Yuki",
    storage: "local",
    versioning: "git",
    cwd: "/projects/Yuki",
    git: { remote, branch: "main", provider, lastSync: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as Project;
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en");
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

function renderModal(project: Project, initialError?: string) {
  return render(
    <I18nProvider>
      <GitAuthModal project={project} onClose={vi.fn()} onConfigured={vi.fn()} initialError={initialError} />
    </I18nProvider>
  );
}

describe("GitAuthModal", () => {
  it("affiche la cause réelle de l'échec passée par le parent", () => {
    renderModal(makeProject("https://github.com/grokuku/Yuki.git"), "Git push authentication failed: 403 Bad credentials");
    expect(screen.getByText("Git push authentication failed: 403 Bad credentials")).toBeTruthy();
  });

  it("origin SSH → avertissement explicite + commande `git remote set-url`", () => {
    renderModal(makeProject("git@github.com:grokuku/Yuki.git"));
    expect(screen.getByText(/uses an/)).toBeTruthy();
    expect(screen.getByText("git remote set-url origin https://github.com/grokuku/Yuki.git")).toBeTruthy();
  });

  it("origin HTTPS → aucun avertissement SSH", () => {
    renderModal(makeProject("https://github.com/grokuku/Yuki.git"));
    expect(screen.queryByText(/git remote set-url/)).toBeNull();
  });

  it("ne prétend plus que les identifiants restent en mémoire seule", () => {
    renderModal(makeProject("https://github.com/grokuku/Yuki.git"));
    expect(screen.queryByText(/stored in memory only/i)).toBeNull();
    expect(screen.getByText(/saved encrypted/i)).toBeTruthy();
  });
});

// ── LOT A : le nom d'utilisateur n'est plus obligatoire ─────────────────────
// Un jeton d'accès personnel n'a pas de nom d'utilisateur : l'exiger bloquait
// l'enregistrement du jeton. Le serveur applique le défaut de l'hôte
// (oauth2 / x-access-token).
describe("GitAuthModal — jeton seul accepté (username optionnel)", () => {
  let bodies: any[] = [];

  beforeEach(() => {
    bodies = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: any) => {
        bodies.push(init?.body ? JSON.parse(init.body) : null);
        return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response;
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function flush() {
    await act(async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
  }

  it("jeton saisi SANS nom d'utilisateur → la requête part quand même (username omis)", async () => {
    renderModal(makeProject("https://gitlab.exemple.fr/groupe/projet.git", "gitlab"));

    fireEvent.change(screen.getByPlaceholderText("glpat-xxxxxxxxxxxxxxxxxxxx"), {
      target: { value: "glpat-fake-for-tests" },
    });
    fireEvent.click(screen.getByText(/^(ENREGISTRER|SAVE)$/i));
    await flush();

    expect(bodies).toHaveLength(1);
    expect(bodies[0].password).toBe("glpat-fake-for-tests");
    // ⚠️ Aucun nom d'utilisateur imposé : le serveur applique le défaut de l'hôte.
    expect(bodies[0].username).toBeUndefined();
  });

  it("nom d'utilisateur saisi → transmis tel quel", async () => {
    renderModal(makeProject("https://gitlab.exemple.fr/groupe/projet.git", "gitlab"));

    fireEvent.change(screen.getByPlaceholderText("your-gitlab-username"), {
      target: { value: "moi" },
    });
    fireEvent.change(screen.getByPlaceholderText("glpat-xxxxxxxxxxxxxxxxxxxx"), {
      target: { value: "glpat-fake-for-tests" },
    });
    fireEvent.click(screen.getByText(/^(ENREGISTRER|SAVE)$/i));
    await flush();

    expect(bodies[0].username).toBe("moi");
  });

  it("jeton vide → bouton ENREGISTRER désactivé, aucune requête (nom d'utilisateur seul inutile)", async () => {
    renderModal(makeProject("https://gitlab.exemple.fr/groupe/projet.git", "gitlab"));

    const save = screen.getByText(/^(ENREGISTRER|SAVE)$/i).closest("button") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    await flush();

    expect(bodies).toHaveLength(0);
  });

  it("lien d'aide GitLab → l'hôte RÉEL du dépôt (self-hosted, pas gitlab.com)", () => {
    renderModal(makeProject("https://gitlab.exemple.fr/groupe/projet.git", "gitlab"));
    const link = screen.getByRole("link", { name: /gitlab\.exemple\.fr/i }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(
      "https://gitlab.exemple.fr/-/user_settings/personal_access_tokens",
    );
    expect(link.getAttribute("href")).not.toContain("gitlab.com");
  });
});
