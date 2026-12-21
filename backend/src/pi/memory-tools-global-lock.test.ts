/**
 * memory-tools-global-lock.test.ts — la mémoire GLOBALE n'est plus modifiable
 * par l'agent.
 *
 * Trou d'isolation refermé ici : `memory_store` acceptait `scope: "global"` et
 * le prompt l'invitait même (« scope='global' pour les préférences
 * utilisateur »). Or la mémoire globale (`~/.unipi/memory/_global_`) est
 * PARTAGÉE par tous les projets et réinjectée dans chaque prompt : un agent
 * pouvait y écrire du contenu venu d'un autre projet, relu ensuite partout.
 *
 * Correctif verrouillé :
 *   - `memory_store` / `memory_delete` avec scope='global' ⇒ REFUS explicite
 *     (message clair, renvoi vers scope='project' et vers l'interface) ;
 *   - `memory_store` avec scope='project' ⇒ fonctionne (non-régression) ;
 *   - la LECTURE de la global reste possible (`memory_search scope='global'` :
 *     le profil utilisateur est ce que l'interface a écrit) ;
 *   - les textes de prompt ne disent plus d'écrire en global.
 *
 * HOME est redirigé vers un dossier temporaire AVANT l'import : aucune
 * écriture dans la vraie mémoire de la machine.
 */
import { mkdtempSync, rmSync } from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

type ToolResult = { content: Array<{ type: string; text?: string }>; details?: unknown };
type ToolLike = { name: string; description?: string; execute: (...args: any[]) => Promise<ToolResult> };

let tmpHome: string;
let originalHome: string | undefined;
let tools: typeof import("./memory-tools.js");
let svc: typeof import("./memory-service.js");
let projectCwd: string;

beforeAll(async () => {
  originalHome = process.env.HOME;
  tmpHome = mkdtempSync(path.join(os.tmpdir(), "pi-memory-global-lock-"));
  process.env.HOME = tmpHome;
  vi.resetModules();
  svc = await import("./memory-service.js");
  tools = await import("./memory-tools.js");
  projectCwd = path.join(tmpHome, "projet-a");
});

afterAll(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  try {
    rmSync(tmpHome, { recursive: true, force: true });
  } catch {
    /* nettoyage best-effort */
  }
});

function text(result: ToolResult): string {
  return result.content.map((c) => c.text ?? "").join("\n");
}

function call(tool: ToolLike, params: Record<string, unknown>): Promise<ToolResult> {
  return tool.execute("call-1", params, undefined, undefined, { cwd: projectCwd });
}

const storeTool = () => tools.memoryStoreToolDef as unknown as ToolLike;
const deleteTool = () => tools.memoryDeleteToolDef as unknown as ToolLike;
const searchTool = () => tools.memorySearchToolDef as unknown as ToolLike;

describe("memory_store — écriture en mémoire globale refusée", () => {
  it("scope='global' ⇒ refus explicite, aucune entrée créée", async () => {
    const res = await call(storeTool(), {
      scope: "global",
      title: "Preference globale injectee par un agent",
      content: "ne doit jamais exister",
      type: "preference",
    });
    const out = text(res);
    expect(out).toMatch(/Refusé/i);
    expect(out).toMatch(/LECTURE SEULE/i);
    expect(out).toMatch(/scope='project'/);
    expect(out).toMatch(/interface/i);
    // Rien n'a été écrit dans la mémoire globale.
    const found = await svc.searchMemories({ kind: "global" }, "Preference globale injectee par un agent", { limit: 5 });
    expect(found).toEqual([]);
  });

  it("scope='project' ⇒ enregistrement normal (non-régression)", async () => {
    const res = await call(storeTool(), {
      scope: "project",
      title: "Build via npm dans backend",
      content: "cd backend && npm run build",
      type: "decision",
      tags: ["build"],
    });
    expect(text(res)).toMatch(/Mémoire projet enregistrée/);
    // Lecture du dossier du PROJET (listMemories prend un MemoryScope objet).
    const found = await svc.listMemories({ kind: "project", cwd: projectCwd });
    expect(found.map((e) => e.title)).toContain("Build via npm dans backend");
    // Et rien n'a fui dans la mémoire globale.
    const globals = await svc.listMemories({ kind: "global" });
    expect(globals.map((e) => e.title)).not.toContain("Build via npm dans backend");
  });
});

describe("memory_delete — suppression en mémoire globale refusée", () => {
  it("scope='global' ⇒ refus explicite, l'entrée globale survit", async () => {
    // Entrée globale écrite par l'INTERFACE (service appelé directement, comme
    // la route PUT /api/memory/global) — l'agent ne doit pas pouvoir la retirer.
    const created = await svc.upsertMemory({ kind: "global" }, {
      title: "Langue de travail : francais",
      content: "L'utilisateur ecrit en francais.",
      type: "preference",
    });
    expect(created.ok).toBe(true);

    const res = await call(deleteTool(), {
      scope: "global",
      title: "Langue de travail : francais",
    });
    const out = text(res);
    expect(out).toMatch(/Refusé/i);
    expect(out).toMatch(/LECTURE SEULE/i);
    expect(out).toMatch(/scope='project'/);

    const still = await svc.searchMemories({ kind: "global" }, "Langue de travail", { limit: 5 });
    expect(still.length).toBe(1);
  });

  it("scope='project' ⇒ suppression normale (non-régression)", async () => {
    const res = await call(deleteTool(), {
      scope: "project",
      title: "Build via npm dans backend",
    });
    expect(text(res)).toMatch(/Mémoire projet supprimée/);
  });
});

describe("lecture de la mémoire globale — toujours autorisée", () => {
  it("memory_search scope='global' retrouve le profil utilisateur", async () => {
    const res = await call(searchTool(), { query: "Langue de travail", scope: "global" });
    const out = text(res);
    expect(out).toMatch(/Mémoires trouvées/);
    expect(out).toMatch(/Langue de travail : francais/);
  });

  it("memory_search scope='all' reste le défaut", async () => {
    const res = await call(searchTool(), { query: "Langue de travail" });
    expect(text(res)).toMatch(/Langue de travail : francais/);
  });
});

describe("prompt — l'agent ne reçoit plus la consigne d'écrire en global", () => {
  it("memory_store : description et guidelines ne proposent plus scope='global'", () => {
    const t = storeTool() as unknown as {
      description?: string;
      promptGuidelines?: string[];
    };
    const all = [t.description ?? "", ...(t.promptGuidelines ?? [])].join("\n");
    expect(all).not.toMatch(/scope='global'\s+for\s+user-wide/i);
    expect(all).not.toMatch(/avec scope='global'/i);
    expect(all).toMatch(/scope='project'/);
    expect(all).toMatch(/read-only/i);
  });
});
