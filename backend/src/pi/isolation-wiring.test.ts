/**
 * isolation-wiring.test.ts — LES DEUX BARRIÈRES SONT-ELLES BRANCHÉES ?
 *
 * Une barrière écrite mais non branchée ne protège rien. L'extension
 * harness-orchestrator n'est pas importable depuis le backend (dépend du SDK) :
 * on verrouille donc son câblage par LECTURE STATIQUE de sa source (aucun réseau,
 * aucun SDK instancié), comme git-safety-wiring.test.ts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

// Réglage TEMPORAIRE (vide → désactivé) : le test « réglage désactivé » ne doit
// pas dépendre du .data/isolation.json du serveur.
vi.hoisted(() => {
  process.env.PIWEB_ISOLATION_CONFIG = `/tmp/piweb-iso-wiring-${process.pid}-${Date.now()}.json`;
});
import { guardFsToolCall, FS_TOOLS } from "./fs-guard.js";
import { guardBashToolCall } from "./bash-guard.js";

const EXTENSION_SOURCE = readFileSync(
  fileURLToPath(new URL("../../../extensions/harness-orchestrator/index.ts", import.meta.url)),
  "utf8",
);
const SYSTEM_PROMPT_SOURCE = readFileSync(fileURLToPath(new URL("./system-prompt.ts", import.meta.url)), "utf8");
const SESSION_SOURCE = readFileSync(fileURLToPath(new URL("./session.ts", import.meta.url)), "utf8");

describe("barrière A — outil bash confiné (bwrap)", () => {
  it("session principale : le tool `bash` de Pi-Web est passé en customTools", () => {
    expect(SESSION_SOURCE).toContain("createIsolationBashTool(");
    expect(SESSION_SOURCE).toContain("createIsolationBashTool(cwd, projectId)");
  });

  it("sous-agents : le même tool est injecté dans la tempSession", () => {
    expect(EXTENSION_SOURCE).toContain("isolation-bash-tool.js");
    expect(EXTENSION_SOURCE).toContain("createIsolationBashTool(cwd, subagentProjectId)");
  });

  it("l'outil porte bien le nom `bash` (homonyme de l'outil intégré)", () => {
    const toolSource = readFileSync(fileURLToPath(new URL("./isolation-bash-tool.ts", import.meta.url)), "utf8");
    expect(toolSource).toContain("createBashToolDefinition(");
    expect(toolSource).toContain("createLocalBashOperations()");
    expect(toolSource).toContain("isIsolationEnabled()");
  });
});

describe("barrière B — garde-fou des outils fichiers", () => {
  it("session principale : le hook tool_call appelle guardFsToolCall", () => {
    expect(SYSTEM_PROMPT_SOURCE).toContain('pi.on("tool_call"');
    expect(SYSTEM_PROMPT_SOURCE).toContain("guardFsToolCall");
    expect(SYSTEM_PROMPT_SOURCE).toContain("guardBashToolCall");
    expect(SYSTEM_PROMPT_SOURCE).toContain("isolationTarget");
  });

  it("la cible d'isolation est fournie par session.ts (projectId + cwd)", () => {
    expect(SESSION_SOURCE).toContain("isolationTarget: { projectId, cwd }");
  });

  it("sous-agents : le hook tool_call monte guardFsToolCall", () => {
    expect(EXTENSION_SOURCE).toContain("fs-guard.js");
    expect(EXTENSION_SOURCE).toContain("guardFsToolCall(event as FsToolCallLike");
    expect(EXTENSION_SOURCE).toContain("projectId: subagentProjectId");
  });

  it("les DEUX garde-fous cohabitent dans le même hook (bash puis fs)", () => {
    const bashIdx = EXTENSION_SOURCE.indexOf("guardBashToolCall(event as ToolCallLike");
    const fsIdx = EXTENSION_SOURCE.indexOf("guardFsToolCall(event as FsToolCallLike");
    expect(bashIdx).toBeGreaterThan(0);
    expect(fsIdx).toBeGreaterThan(bashIdx);
  });
});

describe("barrières — comportement quand le réglage est désactivé", () => {
  it("les deux garde-fous laissent passer (comportement d'aujourd'hui)", () => {
    // Réglage par défaut : désactivé (aucun fichier .data/isolation.json requis ici).
    const fsDecision = guardFsToolCall({ toolName: "read", input: { path: "/etc/passwd" } }, { cwd: "/projects/X" });
    expect(fsDecision).toBeUndefined();
    // Le garde-fou git, lui, reste actif (indépendant de l'isolation disque).
    expect(guardBashToolCall({ toolName: "bash", input: { command: "git reset --hard" } })?.block).toBe(true);
    expect(FS_TOOLS.length).toBe(6);
  });
});
