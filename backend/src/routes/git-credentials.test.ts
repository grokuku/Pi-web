/**
 * Tests de l'effacement des identifiants git PAR HÔTE.
 *
 * Pourquoi ces tests : le store d'identifiants est indexé par HOSTNAME, pas par
 * dépôt. Un jeton inutilisable (ex. token GitHub sans le scope `workflow`, qui
 * fait échouer tout push de `.github/workflows/*`) doit pouvoir être oublié
 * SANS dépendre d'un projet particulier — sinon l'utilisateur ne peut pas
 * changer de jeton et reste bloqué.
 *
 * Aucun réseau, aucun disque : `credentialStore` est mocké.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { storeState, storeMock } = vi.hoisted(() => {
  const storeState = {
    entries: new Map<string, { username: string; password: string }>(),
    // Simule le refus d'écriture du store (credentials.enc illisible au démarrage).
    setThrows: false,
  };
  const storeMock = {
    listHosts: vi.fn(() => [...storeState.entries.keys()]),
    has: vi.fn((host: string) => storeState.entries.has(host)),
    delete: vi.fn((host: string) => {
      storeState.entries.delete(host);
    }),
    get: vi.fn((host: string) => storeState.entries.get(host)),
    set: vi.fn((host: string, username: string, password: string) => {
      if (storeState.setThrows) {
        throw new Error('Refusing to overwrite "credentials.enc": it could not be read at startup');
      }
      storeState.entries.set(host, { username, password });
    }),
  };
  return { storeState, storeMock };
});

vi.mock("../projects/credential-store.js", () => ({ credentialStore: storeMock }));

import router from "./git-credentials.js";
import { hostFromRemoteUrl } from "../projects/git.js";

// ── Harnais : invocation directe du Router Express (pas de serveur HTTP) ──
function request(method: string, url: string, body: unknown = {}) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = { method, url, body, headers: {}, query: {}, params: {} };
    const res: any = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: any) {
        resolve({ status: this.statusCode, body: payload });
        return this;
      },
    };
    (router as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

beforeEach(() => {
  storeState.entries.clear();
  storeState.setThrows = false;
  storeMock.listHosts.mockClear();
  storeMock.delete.mockClear();
  storeMock.has.mockClear();
  storeMock.set.mockClear();
});

describe("GET /api/git-credentials/hosts", () => {
  it("liste les hôtes ayant un jeton, SANS jamais renvoyer de valeur", async () => {
    storeState.entries.set("github.com", { username: "u", password: "secret-token" });

    const res = await request("GET", "/hosts");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hosts: ["github.com"] });
    // Aucune fuite : ni username ni jeton dans la réponse.
    expect(JSON.stringify(res.body)).not.toContain("secret-token");
  });
});

describe("DELETE /api/git-credentials/:host — efface TOUT l'hôte", () => {
  it("efface le jeton de l'hôte et le signale (removed: true)", async () => {
    storeState.entries.set("github.com", { username: "u", password: "secret-token" });

    const res = await request("DELETE", "/github.com");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, host: "github.com", removed: true });
    expect(storeMock.delete).toHaveBeenCalledWith("github.com");
    expect(storeState.entries.has("github.com")).toBe(false);
  });

  it("sans jeton enregistré : succès honnête (removed: false), pas d'effacement fictif", async () => {
    const res = await request("DELETE", "/gitlab.com");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, host: "gitlab.com", removed: false });
  });

  it("normalise la casse de l'hôte (clé du store en minuscules)", async () => {
    storeState.entries.set("github.com", { username: "u", password: "secret-token" });

    const res = await request("DELETE", "/GitHub.COM");

    expect(res.status).toBe(200);
    expect(res.body.host).toBe("github.com");
    expect(storeMock.delete).toHaveBeenCalledWith("github.com");
  });

  it("hôte invalide (schéma, caractères interdits, vide) → 400 sans rien effacer", async () => {
    for (const bad of ["https:", "-", "-x.com", "a_b", ".."]) {
      const res = await request("DELETE", `/${bad}`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("GIT_CREDENTIALS_INVALID_HOST");
    }
    // Une valeur avec chemin n'est même pas routée (aucune route ne la couvre
    // et aucun effacement n'a lieu).
    expect((await request("DELETE", "/a/b")).status).toBe(404);
    expect(storeMock.delete).not.toHaveBeenCalled();
  });
});

describe("POST /api/git-credentials/:host — jeton par HÔTE (avant le clone)", () => {
  const TOKEN = "fake-token-for-tests";

  it("hôte + jeton valides → 200, jeton enregistré sous l'hôte normalisé, JAMAIS renvoyé", async () => {
    const res = await request("POST", "/GitLab.Exemple.FR", { token: TOKEN });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, host: "gitlab.exemple.fr", replaced: false });
    expect(storeState.entries.get("gitlab.exemple.fr")).toEqual({ username: "oauth2", password: TOKEN });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
  });

  it("hôte invalide (vide, `--`, schéma+chemin) → 400 GIT_CREDENTIALS_INVALID_HOST, rien n'est écrit", async () => {
    for (const bad of ["%20", "--", "https%3A%2F%2Fh%2Fp", "-x.com", "a_b"]) {
      const res = await request("POST", `/${bad}`, { token: TOKEN });
      expect(res.status, bad).toBe(400);
      expect(res.body.code).toBe("GIT_CREDENTIALS_INVALID_HOST");
    }
    expect(storeMock.set).not.toHaveBeenCalled();
    expect(storeState.entries.size).toBe(0);
  });

  it("jeton vide / non-string / trop long → 400 GIT_CREDENTIALS_INVALID, rien n'est écrit", async () => {
    for (const body of [{}, { token: "" }, { token: "   " }, { token: 42 }, { token: null }, { token: "t".repeat(4097) }]) {
      const res = await request("POST", "/gitlab.exemple.fr", body as any);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("GIT_CREDENTIALS_INVALID");
    }
    expect(storeMock.set).not.toHaveBeenCalled();
  });

  it("hôte déjà pourvu SANS `overwrite: true` → 409 GIT_CREDENTIALS_EXISTS et set() N'EST PAS appelé", async () => {
    storeState.entries.set("gitlab.exemple.fr", { username: "oauth2", password: "ancien-jeton" });

    const res = await request("POST", "/gitlab.exemple.fr", { token: TOKEN });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("GIT_CREDENTIALS_EXISTS");
    // Assertion clé : aucun écrasement silencieux d'un jeton partagé par tout l'hôte.
    expect(storeMock.set).not.toHaveBeenCalled();
    expect(storeState.entries.get("gitlab.exemple.fr")!.password).toBe("ancien-jeton");
    expect(JSON.stringify(res.body)).not.toContain("ancien-jeton");
  });

  it("avec `overwrite: true` → 200 replaced:true et le jeton est remplacé", async () => {
    storeState.entries.set("gitlab.exemple.fr", { username: "oauth2", password: "ancien-jeton" });

    const res = await request("POST", "/gitlab.exemple.fr", { token: TOKEN, overwrite: true });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, host: "gitlab.exemple.fr", replaced: true });
    expect(storeState.entries.get("gitlab.exemple.fr")!.password).toBe(TOKEN);
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
  });

  it("store qui refuse l'écriture → 503 CREDENTIALS_STORE_UNREADABLE (message actionnable, pas 500)", async () => {
    storeState.setThrows = true;

    const res = await request("POST", "/gitlab.exemple.fr", { token: TOKEN });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe("CREDENTIALS_STORE_UNREADABLE");
    expect(res.body.error).toContain("credentials.enc");
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
  });

  it("username par défaut dérivé de l'hôte (gitlab → oauth2, github → x-access-token)", async () => {
    await request("POST", "/gitlab.exemple.fr", { token: TOKEN });
    await request("POST", "/github.com", { token: TOKEN });

    expect(storeState.entries.get("gitlab.exemple.fr")!.username).toBe("oauth2");
    expect(storeState.entries.get("github.com")!.username).toBe("x-access-token");
  });

  it("username fourni → utilisé tel quel (aucun défaut imposé)", async () => {
    const res = await request("POST", "/gitlab.exemple.fr", { token: TOKEN, username: "  moi  " });

    expect(res.status).toBe(200);
    expect(storeState.entries.get("gitlab.exemple.fr")!.username).toBe("moi");
  });

  it("username non-string → 400 GIT_CREDENTIALS_INVALID", async () => {
    const res = await request("POST", "/gitlab.exemple.fr", { token: TOKEN, username: { evil: 1 } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("GIT_CREDENTIALS_INVALID");
  });
});

describe("POST /api/git-credentials — hôte DÉRIVÉ du remote (variante du frontend)", () => {
  const TOKEN = "fake-token-for-tests";

  it("https://hôte/groupe/projet.git → jeton enregistré sous l'hôte dérivé", async () => {
    const res = await request("POST", "/", {
      remote: "https://gitlab-ncsa.example.org/groupe/projet.git",
      token: TOKEN,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, host: "gitlab-ncsa.example.org", replaced: false });
    expect(storeState.entries.get("gitlab-ncsa.example.org")).toEqual({
      username: "oauth2",
      password: TOKEN,
    });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
  });

  it("URL avec identifiants embarqués → l'hôte est quand même extrait (aucune clé « user@host »)", async () => {
    const res = await request("POST", "/", {
      remote: `https://oauth2:${TOKEN}@gitlab.exemple.fr/g/p.git`,
      token: TOKEN,
    });

    expect(res.status).toBe(200);
    expect(res.body.host).toBe("gitlab.exemple.fr");
    expect(storeState.entries.has("gitlab.exemple.fr")).toBe(true);
  });

  it("remote vide ou illisible → 409 GIT_REMOTE_HOST_UNKNOWN, rien n'est écrit", async () => {
    for (const remote of ["", "   ", "pas une url"]) {
      const res = await request("POST", "/", { remote, token: TOKEN });
      expect(res.status, remote).toBe(409);
      expect(res.body.code).toBe("GIT_REMOTE_HOST_UNKNOWN");
    }
    expect(storeMock.set).not.toHaveBeenCalled();
  });

  it("jeton vide → 400 GIT_CREDENTIALS_INVALID", async () => {
    const res = await request("POST", "/", {
      remote: "https://gitlab.exemple.fr/g/p.git",
      token: "",
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("GIT_CREDENTIALS_INVALID");
  });
});

describe("hostFromRemoteUrl — hôte dérivé du remote (sans commande git)", () => {
  it("HTTPS", () => {
    expect(hostFromRemoteUrl("https://github.com/owner/repo.git")).toBe("github.com");
    expect(hostFromRemoteUrl("https://GitHub.com/owner/repo")).toBe("github.com");
  });

  it("SSH (scp-like et ssh://)", () => {
    expect(hostFromRemoteUrl("git@github.com:owner/repo.git")).toBe("github.com");
    expect(hostFromRemoteUrl("ssh://git@gitlab.example.com:2222/owner/repo.git")).toBe("gitlab.example.com");
  });

  it("valeurs vides ou illisibles → null", () => {
    expect(hostFromRemoteUrl("")).toBeNull();
    expect(hostFromRemoteUrl(null)).toBeNull();
    expect(hostFromRemoteUrl(undefined)).toBeNull();
    expect(hostFromRemoteUrl("pas une url")).toBeNull();
  });
});
