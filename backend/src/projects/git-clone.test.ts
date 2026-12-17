/**
 * Tests de `gitClone` — le piège du `--branch` FORCÉ.
 *
 * Bug d'origine : `gitClone(cwd, remote, branch = "main")` passait TOUJOURS
 * `--branch main`. Un dépôt dont la branche par défaut est `master`/`develop`
 * échouait donc (« Remote branch main not found ») MÊME avec un jeton valide,
 * et le message d'erreur ne parlait pas d'authentification : l'utilisateur
 * cherchait un problème de jeton qui n'existait pas.
 *
 * Contrat vérifié :
 *  - sans branche explicite → AUCUN `--branch` dans la commande git (git prend
 *    la branche par défaut du dépôt) ;
 *  - avec branche explicite → `--branch <branche>` présent ;
 *  - jeton en store → l'URL d'authentification est utilisée, puis le remote est
 *    nettoyé (le jeton ne reste pas dans `.git/config`) — chemin vérifié aussi
 *    sans `--branch`.
 *
 * Aucun réseau, aucun binaire git : `simple-git` et `credentialStore` sont
 * mockés.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "os";
import path from "path";
import { mkdtempSync, rmSync } from "fs";

const state = vi.hoisted(() => ({
  calls: [] as string[][],
  creds: new Map<string, { username: string; password: string }>(),
  cloneError: null as unknown,
}));

vi.mock("simple-git", () => {
  const fakeGit = () => {
    const api: any = {
      raw: async (args: string[]) => {
        state.calls.push(args);
        if (args.includes("clone") && state.cloneError) throw state.cloneError;
        return "";
      },
    };
    api.env = () => api;
    return api;
  };
  return { simpleGit: fakeGit, default: fakeGit };
});

vi.mock("./credential-store.js", () => ({
  credentialStore: {
    has: (host: string) => state.creds.has(host),
    get: (host: string) => state.creds.get(host),
    set: (host: string, username: string, password: string) =>
      state.creds.set(host, { username, password }),
    delete: (host: string) => state.creds.delete(host),
    listHosts: () => [...state.creds.keys()],
  },
}));

const { gitClone } = await import("./git.js");

const REMOTE = "https://gitlab.exemple.fr/groupe/projet.git";
let parentDir: string;
let cwd: string;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  state.calls.length = 0;
  state.creds.clear();
  state.cloneError = null;
  parentDir = mkdtempSync(path.join(os.tmpdir(), "git-clone-test-"));
  cwd = path.join(parentDir, "projet");
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(parentDir, { recursive: true, force: true });
});

/** Arguments de la commande `clone` effectivement lancée. */
function cloneArgs(): string[] {
  const call = state.calls.find((c) => c.includes("clone"));
  expect(call, "aucune commande clone n'a été lancée").toBeTruthy();
  return call!;
}

describe("gitClone — `--branch` seulement si demandé", () => {
  it("sans branche explicite (undefined) → AUCUN `--branch` (branche par défaut du dépôt)", async () => {
    state.creds.set("gitlab.exemple.fr", { username: "oauth2", password: "fake-token-for-tests" });

    await gitClone(cwd, REMOTE);

    const args = cloneArgs();
    expect(args).not.toContain("--branch");
    expect(args).toContain("projet");
  });

  it("branche vide → AUCUN `--branch` (même contrat que « non renseignée »)", async () => {
    await gitClone(cwd, REMOTE, "   ");

    expect(cloneArgs()).not.toContain("--branch");
  });

  it("branche explicite → `--branch <branche>` transmis à git", async () => {
    await gitClone(cwd, REMOTE, "develop");

    const args = cloneArgs();
    const at = args.indexOf("--branch");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(args[at + 1]).toBe("develop");
  });

  it("avec jeton : URL authentifiée + remote nettoyé, sans `--branch` forcé", async () => {
    state.creds.set("gitlab.exemple.fr", { username: "oauth2", password: "fake-token-for-tests" });

    const message = await gitClone(cwd, REMOTE);

    const args = cloneArgs();
    expect(args).not.toContain("--branch");
    // URL d'authentification (jamais persistée : le remote est remis au propre).
    const cloneUrl = args[args.indexOf("clone") + 1];
    expect(cloneUrl.startsWith("https://oauth2:")).toBe(true);
    const cleanup = state.calls.find((c) => c[0] === "remote" && c[1] === "set-url");
    expect(cleanup?.[3]).toBe(REMOTE);
    // Le message affiché ne prétend pas avoir cloné « main ».
    expect(message).not.toContain("main");
  });
});
