/**
 * fs-guard.test.ts — BARRIÈRE B : garde-fou des outils FICHIERS du SDK.
 *
 * Les outils fichiers du SDK acceptent n'importe quel chemin : sans cette
 * barrière, `read /projects/AutreProjet/…` contournait le bac à sable de bash.
 *
 * Verrouille : chemin normal, `..`, lien symbolique DEDANS / DEHORS, sous-projet
 * lié autorisé, autre projet refusé, /tmp du projet (réécrit), et surtout :
 * réglage DÉSACTIVÉ ⇒ aucune vérification (comportement d'aujourd'hui).
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Fichier de réglage TEMPORAIRE (jamais le .data du serveur).
const { CONFIG_FILE } = vi.hoisted(() => {
  const file = `/tmp/piweb-fsguard-cfg-${process.pid}-${Date.now()}.json`;
  process.env.PIWEB_ISOLATION_CONFIG = file;
  return { CONFIG_FILE: file };
});
import { saveIsolationSettings } from "../utils/isolation.js";
import { FS_TOOLS, checkFsPath, guardFsToolCall, isInsideRoot } from "./fs-guard.js";

// Hors /tmp volontairement : /tmp est le dossier /tmp du bac à sable (réécrit),
// donc un projet de test placé sous /tmp serait toujours autorisé.
const workDir = mkdtempSync(path.join("/var/tmp", "piweb-fsguard-"));
const projA = path.join(workDir, "ProjA");
const projB = path.join(workDir, "ProjB");
const subLinked = path.join(workDir, "SubLinked");
const tmpDir = path.join(workDir, "var-tmp", "projA");
for (const d of [projA, projB, subLinked, tmpDir]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(projA, "file.txt"), "a", "utf-8");
writeFileSync(path.join(projB, "secret.txt"), "b", "utf-8");
// Lien symbolique DEDANS (autorisé) et DEHORS (refusé).
symlinkSync(path.join(projA, "file.txt"), path.join(projA, "link-inside.txt"));
symlinkSync(path.join(projB, "secret.txt"), path.join(projA, "link-outside.txt"));
// Sous-projet lié : dossier « groupe » avec lien RELATIF (comme en production).
const groupDir = projA;
symlinkSync(path.relative(groupDir, subLinked) + "/", path.join(groupDir, "sub"), "dir");

const ROOTS = [projA, subLinked, tmpDir];
const OPTS = { cwd: projA, roots: ROOTS, tmpDir };

function cleanupConfig() {
  try {
    if (existsSync(CONFIG_FILE)) unlinkSync(CONFIG_FILE);
  } catch {
    /* ignore */
  }
}

afterAll(() => {
  cleanupConfig();
  rmSync(workDir, { recursive: true, force: true });
});

describe("checkFsPath — fonction PURE", () => {
  it("chemin normal du projet → autorisé", () => {
    expect(checkFsPath("file.txt", OPTS).allowed).toBe(true);
    expect(checkFsPath(path.join(projA, "sous", "f.ts"), OPTS).allowed).toBe(true);
  });

  it("`..` qui sort du projet → refusé", () => {
    expect(checkFsPath("../ProjB/secret.txt", OPTS).allowed).toBe(false);
    expect(checkFsPath("/etc/passwd", OPTS).allowed).toBe(false);
  });

  it("lien symbolique DEDANS le projet → autorisé", () => {
    expect(checkFsPath(path.join(projA, "link-inside.txt"), OPTS).allowed).toBe(true);
  });

  it("lien symbolique du projet qui pointe DEHORS → refusé (résolution réelle)", () => {
    const verdict = checkFsPath(path.join(projA, "link-outside.txt"), OPTS);
    expect(verdict.allowed).toBe(false);
  });

  it("autre projet → refusé", () => {
    expect(checkFsPath(projB, OPTS).allowed).toBe(false);
    expect(checkFsPath(path.join(projB, "secret.txt"), OPTS).allowed).toBe(false);
  });

  it("sous-projet lié (lien relatif du groupe) → autorisé", () => {
    expect(checkFsPath(path.join(projA, "sub", "doc.md"), OPTS).allowed).toBe(true);
  });

  it("~ (home) → refusé", () => {
    expect(checkFsPath("~/.unipi", OPTS).allowed).toBe(false);
    expect(checkFsPath("~", OPTS).allowed).toBe(false);
  });

  it("/tmp/… est réécrit vers le /tmp du projet (même fichier que bash)", () => {
    const verdict = checkFsPath("/tmp/sortie.txt", OPTS);
    expect(verdict.allowed).toBe(true);
    expect(verdict.remapped).toBe(true);
    expect(verdict.path).toBe(path.join(tmpDir, "sortie.txt"));
  });

  it("isInsideRoot : égalité et préfixe strict", () => {
    expect(isInsideRoot("/a/b", "/a/b")).toBe(true);
    expect(isInsideRoot("/a/b/c", "/a/b")).toBe(true);
    expect(isInsideRoot("/a/bc", "/a/b")).toBe(false);
  });
});

describe("guardFsToolCall — handler tool_call", () => {
  beforeEach(() => cleanupConfig());

  it("réglage DÉSACTIVÉ ⇒ laisse passer n'importe quel chemin (comportement inchangé)", () => {
    const event = { toolName: "read", input: { path: path.join(projB, "secret.txt") } };
    expect(guardFsToolCall(event, { cwd: projA, roots: ROOTS, tmpDir })).toBeUndefined();
  });

  it("réglage ACTIF ⇒ bloque un autre projet, avec un message clair", () => {
    saveIsolationSettings({ enabled: true });
    const event = { toolName: "read", input: { path: path.join(projB, "secret.txt") } };
    const decision = guardFsToolCall(event, { cwd: projA, roots: ROOTS, tmpDir });
    expect(decision?.block).toBe(true);
    expect(decision?.reason).toContain("outside this project's disk sandbox");
    // Le message est en anglais (doctrine serveur).
    expect(decision?.reason).not.toMatch(/[àâäçéèêëîïôöùûüÿœ]/i);
  });

  it("réglage ACTIF ⇒ autorise le projet, ses sous-projets liés et son /tmp", () => {
    saveIsolationSettings({ enabled: true });
    for (const p of ["file.txt", path.join(projA, "sub", "doc.md"), "/tmp/x.txt"]) {
      const event = { toolName: "read", input: { path: p } };
      expect(guardFsToolCall(event, { cwd: projA, roots: ROOTS, tmpDir }), p).toBeUndefined();
    }
  });

  it("réglage ACTIF ⇒ /tmp/… est RÉÉCRIT en place vers le /tmp du projet", () => {
    saveIsolationSettings({ enabled: true });
    const event = { toolName: "write", input: { path: "/tmp/out.txt", content: "x" } };
    expect(guardFsToolCall(event, { cwd: projA, roots: ROOTS, tmpDir })).toBeUndefined();
    expect(event.input.path).toBe(path.join(tmpDir, "out.txt"));
  });

  it("ne s'applique QU'aux outils fichiers", () => {
    saveIsolationSettings({ enabled: true });
    const event = { toolName: "librarian_search", input: { path: "/etc/passwd" } };
    expect(guardFsToolCall(event, { cwd: projA, roots: ROOTS, tmpDir })).toBeUndefined();
    expect(FS_TOOLS).toEqual(["read", "write", "edit", "grep", "find", "ls"]);
  });

  it("racine en LECTURE SEULE (/app/skills) ⇒ `read` autorisé, `write`/`edit` refusés", () => {
    saveIsolationSettings({ enabled: true });
    const skill = "/app/skills/blood/SKILL.md";
    const opts = { cwd: projA, roots: [...ROOTS, "/app/skills"], tmpDir };

    expect(guardFsToolCall({ toolName: "read", input: { path: skill } }, opts)).toBeUndefined();

    for (const toolName of ["write", "edit"]) {
      const decision = guardFsToolCall({ toolName, input: { path: skill } }, opts);
      expect(decision?.block, toolName).toBe(true);
      expect(decision?.reason).toContain("READ-ONLY");
      expect(decision?.reason).not.toMatch(/[àâäçéèêëîïôöùûüÿœ]/i);
    }
  });

  it("une écriture DANS le projet reste autorisée (la règle RO ne déborde pas)", () => {
    saveIsolationSettings({ enabled: true });
    const event = { toolName: "write", input: { path: path.join(projA, "nouveau.txt"), content: "x" } };
    expect(guardFsToolCall(event, { cwd: projA, roots: ROOTS, tmpDir })).toBeUndefined();
  });

  it("sans `path` (grep/find/ls par défaut) ⇒ laisse passer (cwd du projet)", () => {
    saveIsolationSettings({ enabled: true });
    expect(guardFsToolCall({ toolName: "ls", input: {} }, { cwd: projA, roots: ROOTS, tmpDir })).toBeUndefined();
  });

  it("événement vide ⇒ laisse passer (ne plante jamais)", () => {
    saveIsolationSettings({ enabled: true });
    expect(guardFsToolCall(undefined, { cwd: projA, roots: ROOTS, tmpDir })).toBeUndefined();
  });
});
