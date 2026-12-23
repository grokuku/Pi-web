/**
 * ③ `newSession()` ne crée plus de session ORPHELINE (§ cwd).
 *
 * Défaut d'origine : `newSession(projectId)` prenait `process.cwd()` (= /app)
 * quand la session n'était pas encore en mémoire → session créée avec le cwd du
 * PROCESSUS, orpheline au prochain resume (l'historique du projet, lui, vit
 * dans le dossier de sessions du projet).
 *
 * Verrouille :
 *   - `resolveNewSessionCwd` (pure, cwd injecté par le projet) : état vivant >
 *     cwd du PROJET > repli process.cwd() (projet inconnu) ;
 *   - le CÂBLAGE : le corps de `newSession` passe par ce résolveur et ne
 *     contient plus `process.cwd()` (lecture statique de la source — même
 *     patron que git-safety-wiring.test.ts, le SDK n'est pas instanciable ici).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const PROJECT_ID = "3b0c2f5a-1d4e-4a63-9f21-7c8e5d6b1a02";

const { projectCwdRef } = vi.hoisted(() => ({ projectCwdRef: { current: null as string | null } }));

vi.mock("../projects/manager.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../projects/manager.js")>()),
  // projects.json vit sur disque : on contrôle le cwd du projet visé.
  getProject: vi.fn((id: string) =>
    id === PROJECT_ID && projectCwdRef.current !== null
      ? { id, name: "Projet test", cwd: projectCwdRef.current }
      : undefined,
  ),
}));

import { __setSessionStateForTests, resolveNewSessionCwd } from "./session.js";

const SESSION_SOURCE = readFileSync(fileURLToPath(new URL("./session.ts", import.meta.url)), "utf8");

/** Corps de `newSession` (de sa déclaration à la déclaration suivante). */
function newSessionBody(): string {
  const start = SESSION_SOURCE.indexOf("export async function newSession(");
  expect(start, "newSession introuvable dans session.ts").toBeGreaterThanOrEqual(0);
  const rest = SESSION_SOURCE.slice(start + 1);
  const next = rest.search(/\nexport (async )?function /);
  return next === -1 ? rest : rest.slice(0, next);
}

describe("③ resolveNewSessionCwd — cwd d'une nouvelle session", () => {
  it("session EN MÉMOIRE → son cwd (état vivant, inchangé)", () => {
    projectCwdRef.current = "/projects/projet-test";
    __setSessionStateForTests(PROJECT_ID, { projectId: PROJECT_ID, cwd: "/projects/en-memoire" } as any);
    try {
      expect(resolveNewSessionCwd(PROJECT_ID)).toBe("/projects/en-memoire");
    } finally {
      __setSessionStateForTests(PROJECT_ID, null);
    }
  });

  it("session ABSENTE + projet connu → cwd du PROJET, jamais process.cwd()", () => {
    projectCwdRef.current = "/projects/projet-test";
    __setSessionStateForTests(PROJECT_ID, null);
    const cwd = resolveNewSessionCwd(PROJECT_ID);
    expect(cwd).toBe("/projects/projet-test");
    expect(cwd).not.toBe(process.cwd());
  });

  it("projet INCONNU → repli process.cwd() (on ne casse pas la création)", () => {
    projectCwdRef.current = null;
    __setSessionStateForTests("projet-inconnu-xyz", null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(resolveNewSessionCwd("projet-inconnu-xyz")).toBe(process.cwd());
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("cwd vide (blancs) → ignoré, on retombe sur la source suivante", () => {
    projectCwdRef.current = "/projects/projet-test";
    __setSessionStateForTests(PROJECT_ID, { projectId: PROJECT_ID, cwd: "   " } as any);
    try {
      expect(resolveNewSessionCwd(PROJECT_ID)).toBe("/projects/projet-test");
    } finally {
      __setSessionStateForTests(PROJECT_ID, null);
    }
  });
});

describe("③ câblage : `newSession` passe par le résolveur", () => {
  it("le corps de newSession appelle resolveNewSessionCwd(projectId)", () => {
    expect(newSessionBody()).toContain("resolveNewSessionCwd(projectId)");
  });

  it("le corps de newSession ne prend plus process.cwd()", () => {
    expect(newSessionBody()).not.toContain("process.cwd()");
  });
});
