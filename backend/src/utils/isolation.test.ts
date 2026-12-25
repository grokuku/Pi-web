/**
 * isolation.test.ts — cœur de l'isolation disque du LLM.
 *
 * Verrouille :
 *  - le calcul PUR de l'argv `bwrap` (masques, binds lecture+écriture des
 *    sous-projets liés, session courante en lecture SEULE, /tmp propre au projet) ;
 *  - le réglage persistant (`.data/isolation.json`) : défaut DÉSACTIVÉ et
 *    relecture à chaud (aucun cache) ;
 *  - la détection de `bwrap` (variable d'environnement de surcharge, tests avec
 *    un faux bwrap — JAMAIS de vrai bwrap lancé ici).
 */
import { chmodSync, existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Fichier de réglage TEMPORAIRE (jamais le .data du serveur) : aucun état partagé
// entre suites de tests.
const { CONFIG_FILE } = vi.hoisted(() => {
  const file = `/tmp/piweb-iso-cfg-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
  process.env.PIWEB_ISOLATION_CONFIG = file;
  return { CONFIG_FILE: file };
});
import {
  ISOLATION_BWRAP_ENV,
  ISOLATION_MASKED_PATHS,
  ISOLATION_READONLY_ROOTS,
  ISOLATION_TMP_ROOT,
  buildBwrapArgv,
  getIsolationStatus,
  isIsolationEnabled,
  isolationRoots,
  loadIsolationSettings,
  projectSessionDir,
  resolveIsolationTarget,
  projectTmpDir,
  resolveBwrap,
  saveIsolationSettings,
  type IsolationTarget,
} from "./isolation.js";

// .data/isolation.json n'est PAS touché : le réglage vit dans CONFIG_FILE.

function cleanupConfig() {
  try {
    if (existsSync(CONFIG_FILE)) unlinkSync(CONFIG_FILE);
  } catch {
    /* ignore */
  }
}

afterAll(() => {
  cleanupConfig();
});

function target(over: Partial<IsolationTarget> = {}): IsolationTarget {
  return {
    projectId: "pid-1",
    cwd: "/projects/MonProjet",
    linkedCwds: [],
    sessionDir: "/root/.pi/agent/sessions/projects/pid-1",
    tmpDir: path.join(ISOLATION_TMP_ROOT, "pid-1"),
    ...over,
  };
}

const OPTS = { bwrapPath: "/usr/bin/bwrap", command: "ls -la", homeDir: "/root" };

/** Index de la première occurrence d'une paire d'arguments (`--flag`, valeur). */
function indexOfPair(argv: string[], flag: string, value: string): number {
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === flag && argv[i + 1] === value) return i;
  }
  return -1;
}

describe("buildBwrapArgv — projet simple", () => {
  const argv = buildBwrapArgv(target(), OPTS);

  it("commence par le binaire puis --ro-bind / /", () => {
    expect(argv[0]).toBe("/usr/bin/bwrap");
    expect(argv.slice(1, 4)).toEqual(["--ro-bind", "/", "/"]);
  });

  it("masque /projects, /mnt/smb, le home, /app/.data, /sessions, /var/lib/docker", () => {
    for (const masked of ISOLATION_MASKED_PATHS) {
      expect(indexOfPair(argv, "--tmpfs", masked), `--tmpfs ${masked}`).toBeGreaterThan(0);
    }
    expect(indexOfPair(argv, "--tmpfs", "/root")).toBeGreaterThan(0);
  });

  it("masque AVANT de re-monter (l'ordre compte : bwrap applique dans l'ordre)", () => {
    expect(indexOfPair(argv, "--tmpfs", "/projects")).toBeLessThan(
      indexOfPair(argv, "--bind", "/projects/MonProjet"),
    );
    expect(indexOfPair(argv, "--tmpfs", "/root")).toBeLessThan(
      indexOfPair(argv, "--ro-bind", "/root/.pi/agent/sessions/projects/pid-1"),
    );
  });

  it("monte le projet en lecture+écriture au même chemin", () => {
    expect(indexOfPair(argv, "--bind", "/projects/MonProjet")).toBeGreaterThan(0);
  });

  it("monte la session du projet courant en LECTURE SEULE", () => {
    const session = "/root/.pi/agent/sessions/projects/pid-1";
    expect(indexOfPair(argv, "--ro-bind", session)).toBeGreaterThan(0);
    // Jamais en --bind (écriture interdite sur l'historique).
    expect(indexOfPair(argv, "--bind", session)).toBe(-1);
  });

  it("monte le /tmp du projet sur /tmp et passe /var/tmp en RAM", () => {
    expect(indexOfPair(argv, "--bind", path.join(ISOLATION_TMP_ROOT, "pid-1"))).toBeGreaterThan(0);
    expect(argv[indexOfPair(argv, "--bind", path.join(ISOLATION_TMP_ROOT, "pid-1")) + 2]).toBe("/tmp");
    expect(indexOfPair(argv, "--tmpfs", "/var/tmp")).toBeGreaterThan(0);
  });

  it("termine par --chdir <cwd> --die-with-parent --new-session -- bash -c <cmd>", () => {
    const tail = argv.slice(-8);
    expect(tail).toEqual([
      "--chdir",
      "/projects/MonProjet",
      "--die-with-parent",
      "--new-session",
      "--",
      "bash",
      "-c",
      "ls -la",
    ]);
  });

  it("sans sessionDir, aucun --ro-bind de session n'est ajouté", () => {
    const noSession = buildBwrapArgv(target({ sessionDir: null }), OPTS);
    expect(noSession.filter((a) => a === "--ro-bind")).toHaveLength(1); // seulement « / »
  });

  it("fonction PURE : deux appels identiques → même argv", () => {
    expect(buildBwrapArgv(target(), OPTS)).toEqual(argv);
  });
});

describe("buildBwrapArgv — projet LIÉ (groupe de confiance)", () => {
  const linked = target({
    cwd: "/projects/Groupe",
    linkedCwds: ["/projects/SubA", "/mnt/smb/Share"],
  });
  const argv = buildBwrapArgv(linked, OPTS);

  it("monte le groupe ET chacun des sous-projets liés en lecture+écriture", () => {
    for (const p of ["/projects/Groupe", "/projects/SubA", "/mnt/smb/Share"]) {
      expect(indexOfPair(argv, "--bind", p), `--bind ${p}`).toBeGreaterThan(0);
    }
  });

  it("les sous-projets liés sont montés APRÈS les masques /projects et /mnt/smb", () => {
    expect(indexOfPair(argv, "--tmpfs", "/mnt/smb")).toBeLessThan(indexOfPair(argv, "--bind", "/mnt/smb/Share"));
    expect(indexOfPair(argv, "--tmpfs", "/projects")).toBeLessThan(indexOfPair(argv, "--bind", "/projects/SubA"));
  });

  it("déduplique le groupe s'il apparaît aussi dans les sous-projets", () => {
    const dup = buildBwrapArgv(target({ cwd: "/projects/Groupe", linkedCwds: ["/projects/Groupe"] }), OPTS);
    // Une seule paire « --bind <chemin> <chemin> » (les autres occurrences sont
    // le masque /projects et le --chdir final).
    const bindPairs = dup.filter((a, i) => a === "--bind" && dup[i + 1] === "/projects/Groupe").length;
    expect(bindPairs).toBe(1);
  });

  it("isolationRoots = cwd + sous-projets liés + /tmp du projet + session", () => {
    const roots = isolationRoots(linked);
    expect(roots).toContain("/projects/Groupe");
    expect(roots).toContain("/projects/SubA");
    expect(roots).toContain("/mnt/smb/Share");
    expect(roots).toContain(projectTmpDir("pid-1"));
    expect(roots).toContain("/root/.pi/agent/sessions/projects/pid-1");
    expect(roots).not.toContain("/projects"); // la racine partagée n'est JAMAIS une racine autorisée
  });

  it("isolationRoots inclut /app/skills (skills livrées par l'image, lecture seule)", () => {
    // Sans cette racine, `read /app/skills/<nom>/SKILL.md` était refusé : la copie
    // semée dans ~/.pi/agent/skills est invisible dans le bac à sable (home tmpfs).
    expect(isolationRoots(linked)).toContain("/app/skills");
    expect(ISOLATION_READONLY_ROOTS).toEqual(["/app/skills"]);
    // Le reste du périmètre est inchangé : aucun autre dossier de l'image n'est ouvert.
    const roots = isolationRoots(linked);
    expect(roots.filter((r) => r.startsWith("/app"))).toEqual(["/app/skills"]);
  });
});

describe("réglage persistant (.data/isolation.json)", () => {
  beforeEach(() => cleanupConfig());

  it("défaut DÉSACTIVÉ (fichier absent)", () => {
    expect(loadIsolationSettings()).toEqual({ enabled: false });
    expect(isIsolationEnabled()).toBe(false);
  });

  it("activé puis RELU À CHAUD (aucun cache)", () => {
    saveIsolationSettings({ enabled: true });
    expect(isIsolationEnabled()).toBe(true);
    saveIsolationSettings({ enabled: false });
    expect(isIsolationEnabled()).toBe(false);
  });

  it("fichier corrompu ⇒ désactivé (défaut sûr)", () => {
    writeFileSync(CONFIG_FILE, "{ not json", "utf-8");
    expect(loadIsolationSettings()).toEqual({ enabled: false });
  });

  it("valeur non booléenne ⇒ désactivé", () => {
    writeFileSync(CONFIG_FILE, JSON.stringify({ enabled: "yes" }), "utf-8");
    expect(loadIsolationSettings()).toEqual({ enabled: false });
  });
});

describe("détection de bwrap", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "piweb-bwrap-"));
  const fake = path.join(dir, "bwrap");
  const previous = process.env[ISOLATION_BWRAP_ENV];

  function setEnv(value: string | undefined) {
    if (value === undefined) delete process.env[ISOLATION_BWRAP_ENV];
    else process.env[ISOLATION_BWRAP_ENV] = value;
  }

  afterAll(() => {
    setEnv(previous);
    rmSync(dir, { recursive: true, force: true });
  });

  it("surcharge par variable d'environnement (faux bwrap exécutable)", () => {
    writeFileSync(fake, "#!/bin/sh\necho fake\n", "utf-8");
    chmodSync(fake, 0o755);
    setEnv(fake);
    expect(resolveBwrap()).toEqual({ path: fake, reason: null });
  });

  it("chemin de surcharge inexistant ⇒ indisponible + raison anglaise", () => {
    setEnv(path.join(dir, "absent"));
    const res = resolveBwrap();
    expect(res.path).toBeNull();
    expect(res.reason).toContain(ISOLATION_BWRAP_ENV);
    expect(res.reason).not.toMatch(/[àâäçéèêëîïôöùûüÿœ]/i);
  });

  it("getIsolationStatus : reflète le réglage ET la disponibilité", () => {
    setEnv(fake);
    saveIsolationSettings({ enabled: true });
    expect(getIsolationStatus()).toEqual({ enabled: true, available: true, reason: null });
    setEnv(path.join(dir, "absent"));
    expect(getIsolationStatus()).toMatchObject({ enabled: true, available: false });
    cleanupConfig();
  });
});

describe("chemins par projet", () => {
  it("/tmp propre au projet sous /var/tmp/pi-web-iso/<id>", () => {
    expect(projectTmpDir("abc")).toBe(path.join(ISOLATION_TMP_ROOT, "abc"));
  });

  it("session du projet : ~/.pi/agent/sessions/projects/<id>", () => {
    expect(projectSessionDir("abc")).toBe(path.join(os.homedir(), ".pi", "agent", "sessions", "projects", "abc"));
  });

  it("resolveIsolationTarget : projet inconnu ⇒ cible réduite au cwd (aucun sous-projet lié)", () => {
    const t = resolveIsolationTarget("projet-inexistant-xyz", "/projects/Seul");
    expect(t.cwd).toBe("/projects/Seul");
    expect(t.linkedCwds).toEqual([]);
    expect(t.tmpDir).toBe(projectTmpDir("projet-inexistant-xyz"));
  });
});
