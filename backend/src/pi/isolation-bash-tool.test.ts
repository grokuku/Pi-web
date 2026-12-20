/**
 * isolation-bash-tool.test.ts — BARRIÈRE A : l'outil `bash` confiné.
 *
 * Un FAUX `bwrap` (script temporaire pointé par PIWEB_BWRAP_PATH) journalise
 * ses arguments : aucun vrai bwrap n'est lancé, sauf le test d'intégration
 * final, sauté quand bwrap est absent de la machine.
 *
 * Verrouille : réglage désactivé → comportement local inchangé ; réglage actif
 * → argv bwrap attendu ; réglage relu à chaud ; bwrap disparu → REFUS explicite
 * (jamais de repli silencieux).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Fichier de réglage TEMPORAIRE (jamais le .data du serveur).
const { CONFIG_FILE } = vi.hoisted(() => {
  const file = `/tmp/piweb-iso-bash-cfg-${process.pid}-${Date.now()}.json`;
  process.env.PIWEB_ISOLATION_CONFIG = file;
  return { CONFIG_FILE: file };
});
import {
  ISOLATION_BWRAP_ENV,
  ISOLATION_TMP_ROOT,
  buildBwrapArgv,
  buildIsolationTarget,
  ensureProjectTmpDir,
  projectTmpDir,
  resolveBwrap,
  saveIsolationSettings,
} from "../utils/isolation.js";
import {
  ISOLATION_UNAVAILABLE_MESSAGE,
  createIsolationBashOperations,
  createIsolationBashTool,
} from "./isolation-bash-tool.js";

const previousBwrapEnv = process.env[ISOLATION_BWRAP_ENV];

const workDir = mkdtempSync(path.join(os.tmpdir(), "piweb-iso-bash-"));
const projectCwd = path.join(workDir, "MonProjet");
mkdirSync(projectCwd, { recursive: true });
const argvLog = path.join(workDir, "bwrap-argv.log");
const fakeBwrap = path.join(workDir, "fake-bwrap");

writeFileSync(
  fakeBwrap,
  `#!/bin/sh
# Faux bwrap : journalise chaque argument (un par ligne) puis simule la commande.
: > "${argvLog}.tmp"
for a in "$@"; do printf '%s\\n' "$a" >> "${argvLog}.tmp"; done
mv "${argvLog}.tmp" "${argvLog}"
echo "sandbox-ok"
exit 0
`,
  "utf-8",
);
chmodSync(fakeBwrap, 0o755);

const PROJECT_ID = `iso-test-${process.pid}`;
const cleanupTmp = () => rmSync(projectTmpDir(PROJECT_ID), { recursive: true, force: true });

function cleanupConfig() {
  try {
    if (existsSync(CONFIG_FILE)) unlinkSync(CONFIG_FILE);
  } catch {
    /* ignore */
  }
  try {
    if (existsSync(argvLog)) unlinkSync(argvLog);
  } catch {
    /* ignore */
  }
}

async function run(
  ops: ReturnType<typeof createIsolationBashOperations>,
  command: string,
  cwd: string,
): Promise<{ output: string; exitCode: number | null }> {
  const chunks: string[] = [];
  const res = await ops.exec(command, cwd, {
    onData: (data: Buffer) => chunks.push(data.toString()),
    env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ""}` },
  });
  return { output: chunks.join(""), exitCode: res.exitCode };
}

afterAll(() => {
  cleanupConfig();
  cleanupTmp();
  if (previousBwrapEnv === undefined) delete process.env[ISOLATION_BWRAP_ENV];
  else process.env[ISOLATION_BWRAP_ENV] = previousBwrapEnv;
  rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  cleanupConfig();
  cleanupTmp();
  process.env[ISOLATION_BWRAP_ENV] = fakeBwrap;
});

describe("outil bash — réglage désactivé (défaut)", () => {
  it("n'appelle PAS bwrap et exécute la commande localement (comportement inchangé)", async () => {
    const ops = createIsolationBashOperations(projectCwd, PROJECT_ID);
    const { output, exitCode } = await run(ops, "echo local-ok", workDir);
    expect(exitCode).toBe(0);
    expect(output).toContain("local-ok");
    expect(existsSync(argvLog)).toBe(false);
  });
});

describe("outil bash — réglage actif", () => {
  it("lance bwrap avec l'argv attendu (binds du projet, masques, /tmp du projet)", async () => {
    saveIsolationSettings({ enabled: true });
    const ops = createIsolationBashOperations(projectCwd, PROJECT_ID);
    const { output, exitCode } = await run(ops, "echo hello", projectCwd);
    expect(exitCode).toBe(0);
    expect(output).toContain("sandbox-ok");

    const argv = readFileSync(argvLog, "utf-8").split("\n").filter(Boolean);
    expect(argv[0]).toBe("--ro-bind");
    expect(argv).toContain("--tmpfs");
    expect(argv).toContain("/projects");
    // Le home de l'hôte est masqué : son chemin vient de `os.homedir()`
    // (/root dans le conteneur, /home/runner en CI) — jamais un littéral.
    const home = os.homedir();
    expect(argv.some((a, i) => a === home && argv[i - 1] === "--tmpfs")).toBe(true);
    expect(argv).toContain("/app/.data");
    // bind lecture+écriture du projet, au même chemin
    const bindIdx = argv.findIndex((a, i) => a === projectCwd && argv[i - 1] === "--bind");
    expect(bindIdx).toBeGreaterThan(0);
    // /tmp du projet
    const tmpDir = projectTmpDir(PROJECT_ID);
    expect(argv.some((a, i) => a === tmpDir && argv[i + 1] === "/tmp")).toBe(true);
    // la commande est passée telle quelle à bash -c
    expect(argv.slice(-4)).toEqual(["--", "bash", "-c", "echo hello"]);
    expect(existsSync(tmpDir)).toBe(true); // dossier /tmp du projet créé
  });

  it("le réglage est RELU à chaque appel (activation et désactivation à chaud)", async () => {
    const ops = createIsolationBashOperations(projectCwd, PROJECT_ID);
    // 1er appel : désactivé → local
    await run(ops, "echo first", workDir);
    expect(existsSync(argvLog)).toBe(false);
    // activation à chaud : le MÊME objet ops pas bwrap
    saveIsolationSettings({ enabled: true });
    await run(ops, "echo second", projectCwd);
    expect(existsSync(argvLog)).toBe(true);
    // désactivation à chaud : retour au comportement local
    cleanupConfig();
    const { output } = await run(ops, "echo third", workDir);
    expect(output).toContain("third");
  });

  it("bwrap introuvable ⇒ REFUS explicite, jamais de repli silencieux", async () => {
    saveIsolationSettings({ enabled: true });
    process.env[ISOLATION_BWRAP_ENV] = path.join(workDir, "bwrap-absent");
    const ops = createIsolationBashOperations(projectCwd, PROJECT_ID);
    await expect(run(ops, "echo nope", projectCwd)).rejects.toThrow(ISOLATION_UNAVAILABLE_MESSAGE);
  });
});

describe("outil bash — définition du tool", () => {
  it("porte le nom `bash` (écrase donc l'outil intégré du SDK)", () => {
    const def = createIsolationBashTool(projectCwd, PROJECT_ID) as any;
    expect(def.name).toBe("bash");
    expect(typeof def.execute).toBe("function");
    // Même contribution au prompt que l'outil intégré.
    expect(typeof def.promptSnippet).toBe("string");
  });
});

// ── Intégration : vrai bwrap (sauté s'il est absent de la machine) ──────────
const realBwrap = (() => {
  const previous = process.env[ISOLATION_BWRAP_ENV];
  delete process.env[ISOLATION_BWRAP_ENV];
  const found = resolveBwrap().path;
  if (previous !== undefined) process.env[ISOLATION_BWRAP_ENV] = previous;
  return found;
})();

/**
 * Le bac à sable FONCTIONNE-t-il sur cette machine ? `bwrap` peut être présent
 * dans le PATH sans pouvoir créer son bac à sable (user namespaces interdits,
 * montage refusé : c'est le cas du runner GitHub Actions). On le VÉRIFIE en
 * lançant un vrai `bwrap` avec l'argv du test et la commande `true` : si ça
 * échoue, le test d'intégration est SAUTÉ (avec la raison) au lieu d'échouer.
 */
const sandbox = (() => {
  if (!realBwrap) return { ok: false, reason: "bwrap not found in PATH" };
  try {
    const target = buildIsolationTarget(PROJECT_ID, projectCwd);
    ensureProjectTmpDir(target.projectId);
    const argv = buildBwrapArgv(target, { bwrapPath: realBwrap, command: "true" });
    const probe = spawnSync(argv[0], argv.slice(1), { encoding: "utf-8", timeout: 20_000 });
    if (probe.status === 0) return { ok: true, reason: "" };
    const detail = (probe.stderr || probe.error?.message || "").trim().split("\n")[0];
    return { ok: false, reason: detail || `bwrap exited with status ${probe.status}` };
  } catch (e: any) {
    return { ok: false, reason: e?.message || String(e) };
  }
})();

describe.skipIf(!realBwrap)("intégration bwrap réel", () => {
  it("/projects est masqué : le projet n'est visible que par son bind", async (ctx) => {
    if (!sandbox.ok) {
      ctx.skip(`sandbox unavailable in this environment (real bwrap): ${sandbox.reason}`);
    }
    process.env[ISOLATION_BWRAP_ENV] = realBwrap as string;
    saveIsolationSettings({ enabled: true });
    const ops = createIsolationBashOperations(projectCwd, PROJECT_ID);
    const { output, exitCode } = await run(ops, "ls -A /projects | wc -l", projectCwd);
    expect(exitCode).toBe(0);
    expect(output.trim()).toBe("0");
  });
});

// Garde-fou : le dossier /var/tmp/pi-web-iso est bien la racine des /tmp projets.
it("les /tmp de projet vivent sous /var/tmp/pi-web-iso", () => {
  expect(projectTmpDir("x").startsWith(ISOLATION_TMP_ROOT)).toBe(true);
});
