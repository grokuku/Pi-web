// @vitest-environment jsdom
/**
 * Champ « jeton d'accès » du formulaire « Ajouter un projet » (LOT A — dépôt privé).
 *
 * Bug d'origine : impossible de cloner un dépôt PRIVÉ depuis ce formulaire.
 * Le jeton ne pouvait être enregistré qu'APRÈS la création du projet — donc
 * après un clone qui, lui, avait déjà besoin du jeton (et l'enregistrement par
 * projet exige un remote `origin` : `GIT_REMOTE_HOST_UNKNOWN`). Boucle fermée.
 *
 * Contrat vérifié ici :
 *  - jeton saisi → `POST /api/git-credentials` part AVANT `POST /api/projects` ;
 *  - `GIT_CREDENTIALS_EXISTS` renvoyé → erreur affichée ET aucun projet créé ;
 *  - l'URL collée avec identifiants est nettoyée avant tout envoi ;
 *  - le jeton est purgé de l'état après succès (jamais conservé côté client) ;
 *  - branche laissée vide → aucune branche imposée (git choisit la branche par
 *    défaut du dépôt) ;
 *  - sans jeton → aucun appel à /api/git-credentials (dépôt public inchangé).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { AddProjectModal } from "./AddProjectModal";

const TOKEN = "glpat-fake-for-tests";

type Call = { url: string; method: string; body: any };

let calls: Call[] = [];
let credResponse: { ok: boolean; status: number; body: any } = { ok: true, status: 200, body: { success: true } };

function jsonRes(status: number, body: any) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  calls = [];
  credResponse = { ok: true, status: 200, body: { success: true, host: "gitlab.exemple.fr", replaced: false } };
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

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: any) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      let body: any = null;
      if (typeof init?.body === "string") {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
      calls.push({ url, method, body });

      if (url === "/api/projects" && method === "GET") return jsonRes(200, []);
      if (url === "/api/git-credentials") return jsonRes(credResponse.status, credResponse.body);
      if (url === "/api/projects" && method === "POST") {
        return jsonRes(201, { id: "p1", name: body?.name ?? "demo" });
      }
      // Browse fichiers (FileBrowser + checkConflicts)
      return jsonRes(200, { entries: [], path: "/projects", parent: null });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

/** Amène le formulaire à l'étape 2, onglet Git, et remplit les champs. */
async function fillGitStep(opts: { remote: string; token?: string; branch?: string }) {
  render(
    <I18nProvider>
      <AddProjectModal onClose={vi.fn()} onCreated={vi.fn()} />
    </I18nProvider>,
  );
  await flush();

  fireEvent.change(screen.getByPlaceholderText("my-awesome-project"), { target: { value: "demo" } });
  // Étape 1 → 2
  fireEvent.click(screen.getByText(/NEXT|SUIVANT/i));
  await flush();

  // Versionnement = Git
  fireEvent.click(screen.getByText(/^Git$|^GIT$/));
  await flush();

  fireEvent.change(screen.getByPlaceholderText("https://github.com/user/repo.git"), {
    target: { value: opts.remote },
  });
  if (opts.token !== undefined) {
    // Le placeholder du jeton est dérivé de l'hôte (glpat-… pour un hôte GitLab).
    fireEvent.change(screen.getByPlaceholderText(/^glpat-|^ghp_|access token/i), {
      target: { value: opts.token },
    });
  }
  if (opts.branch !== undefined) {
    const branchInput = screen.getAllByPlaceholderText(/^main$/).pop()!;
    fireEvent.change(branchInput, { target: { value: opts.branch } });
  }

  fireEvent.click(screen.getByText(/^CREATE$|^CRÉER$/));
  await flush();
}

const postCalls = () => calls.filter((c) => c.method === "POST");

describe("AddProjectModal — jeton d'accès avant le clone", () => {
  it("jeton saisi → POST /api/git-credentials AVANT POST /api/projects", async () => {
    await fillGitStep({ remote: "https://gitlab.exemple.fr/groupe/projet.git", token: TOKEN });

    const posts = postCalls().map((c) => c.url);
    expect(posts).toEqual(["/api/git-credentials", "/api/projects"]);

    const cred = postCalls()[0];
    expect(cred.body.remote).toBe("https://gitlab.exemple.fr/groupe/projet.git");
    expect(cred.body.token).toBe(TOKEN);
    // Un jeton neuf remplace celui de l'hôte : l'écrasement doit être explicite.
    expect(cred.body.overwrite).toBe(true);
  });

  it("échec de l'enregistrement (409 GIT_CREDENTIALS_EXISTS) → erreur affichée, AUCUN projet créé", async () => {
    credResponse = {
      ok: false,
      status: 409,
      body: { error: "A token is already stored", code: "GIT_CREDENTIALS_EXISTS" },
    };

    await fillGitStep({ remote: "https://gitlab.exemple.fr/groupe/projet.git", token: TOKEN });

    // Le projet n'est PAS créé.
    expect(postCalls().map((c) => c.url)).toEqual(["/api/git-credentials"]);
    // L'erreur serveur (traduite par code) est affichée à l'écran.
    expect(screen.getByText(/already stored for this host/i)).toBeTruthy();
  });

  it("URL collée avec identifiants → nettoyée avant l'envoi (le jeton ne part pas dans le projet)", async () => {
    await fillGitStep({
      remote: `https://user:${TOKEN}@gitlab.exemple.fr/groupe/projet.git`,
      token: TOKEN,
    });

    const posts = postCalls();
    expect(posts[0].body.remote).toBe("https://gitlab.exemple.fr/groupe/projet.git");
    expect(posts[1].body.git.remote).toBe("https://gitlab.exemple.fr/groupe/projet.git");
    // Le corps du projet ne contient JAMAIS le jeton.
    expect(JSON.stringify(posts[1].body)).not.toContain(TOKEN);
  });

  it("le jeton est purgé de l'état après succès (champ vide, rien dans localStorage)", async () => {
    await fillGitStep({ remote: "https://gitlab.exemple.fr/groupe/projet.git", token: TOKEN });

    const tokenInput = screen.getByPlaceholderText(/^glpat-|^ghp_|access token/i) as HTMLInputElement;
    expect(tokenInput.value).toBe("");
    // Aucune trace du jeton dans le stockage local du navigateur.
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      expect(String(localStorage.getItem(key))).not.toContain(TOKEN);
    }
  });

  it("sans jeton → aucun appel à /api/git-credentials (dépôt public inchangé)", async () => {
    await fillGitStep({ remote: "https://github.com/user/repo.git" });

    expect(postCalls().map((c) => c.url)).toEqual(["/api/projects"]);
  });

  it("branche laissée vide → aucune branche imposée dans le corps du projet", async () => {
    await fillGitStep({ remote: "https://github.com/user/repo.git" });

    const projectPost = postCalls()[0];
    expect(projectPost.body.git.branch).toBeUndefined();
  });

  it("branche saisie explicitement → transmise telle quelle", async () => {
    await fillGitStep({ remote: "https://github.com/user/repo.git", branch: "develop" });

    expect(postCalls()[0].body.git.branch).toBe("develop");
  });
});
