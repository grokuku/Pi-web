/**
 * POST /api/cbm/reindex — (ré)indexation CBM à la demande (bouton « Mettre à
 * jour CBM » du GitPanel).
 *
 * Verrouille :
 *  - `projectId` OBLIGATOIRE (400, jamais deviné) et projet inconnu → 404 ;
 *  - projet simple → UN appel MCP `index_repository` (racine réelle, mode
 *    « moderate ») et un compte-rendu `{ ok, indexed, total, targets, durationMs }` ;
 *  - workspace LIÉ → un appel PAR sous-projet, à sa racine RÉELLE (le symlink
 *    est résolu : CBM ne suit pas les symlinks) ;
 *  - échec CBM (`isError`) → 502 + `CBM_REINDEX_FAILED` + compte-rendu ;
 *  - une seule indexation à la fois → 409 `CBM_REINDEX_IN_PROGRESS` ;
 *  - binaire absent → 503 `CBM_BINARY_NOT_FOUND`.
 *
 * Aucun réseau, aucun process : le client MCP stdio et le registre des projets
 * sont simulés ; les seules I/O réelles sont des dossiers temporaires.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";

const { cbmStdioCallMock, getProjectMock, getLinkedSubprojectsByCwdMock } = vi.hoisted(() => ({
  cbmStdioCallMock: vi.fn(),
  getProjectMock: vi.fn(),
  getLinkedSubprojectsByCwdMock: vi.fn(),
}));

vi.mock("../pi/cbm-stdio.js", () => ({ cbmStdioCall: cbmStdioCallMock }));
vi.mock("../projects/manager.js", () => ({
  getProject: getProjectMock,
  getLinkedSubprojectsByCwd: getLinkedSubprojectsByCwdMock,
}));

let workDir: string;
let realMain: string;
let realSubA: string;
let realSubB: string;
let linkedComposite: string;
let server: import("http").Server;
let base: string;

/** Enveloppe JSON-RPC de succès telle que la renvoie CBM (tools/call). */
function okEnvelope(text = "Indexed 42 files") {
  return {
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text }] },
  };
}

/** Réponse d'un outil CBM en ÉCHEC (erreur métier dans un résultat valide). */
function errorEnvelope(message: string) {
  return {
    jsonrpc: "2.0",
    id: 1,
    result: {
      isError: true,
      content: [{ type: "text", text: message }],
      structuredContent: { error: message },
    },
  };
}

function makeProject(id: string, name: string, cwd: string, storage = "local") {
  return { id, name, cwd, storage, versioning: "standalone" };
}

async function postReindex(body: unknown) {
  const res = await fetch(`${base}/api/cbm/reindex`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

beforeAll(async () => {
  workDir = mkdtempSync(path.join(tmpdir(), "cbm-reindex-"));
  realMain = path.join(workDir, "Pi-Web");
  realSubA = path.join(workDir, "SubA");
  realSubB = path.join(workDir, "SubB");
  linkedComposite = path.join(workDir, "linked");
  mkdirSync(realMain, { recursive: true });
  mkdirSync(realSubA, { recursive: true });
  mkdirSync(realSubB, { recursive: true });
  mkdirSync(linkedComposite, { recursive: true });
  writeFileSync(path.join(linkedComposite, ".pi-web-linked"), "{}");
  symlinkSync(realSubA, path.join(linkedComposite, "SubA"));
  symlinkSync(realSubB, path.join(linkedComposite, "SubB"));

  // Binaire factice : CBM_BIN_PATH est lu AU CHARGEMENT de cbm-bin.ts, donc
  // avant l'import du routeur (cf. routes/cbm-status-nonblocking.test.ts).
  const fakeBin = path.join(workDir, "codebase-memory-mcp");
  writeFileSync(fakeBin, "#!/bin/sh\n");
  process.env.CBM_BIN_PATH = fakeBin;

  const express = (await import("express")).default;
  const cbmRouter = (await import("./cbm.js")).default;
  const app = express();
  app.use(express.json());
  app.use("/api/cbm", cbmRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

beforeEach(() => {
  cbmStdioCallMock.mockReset();
  cbmStdioCallMock.mockResolvedValue(okEnvelope());
  getProjectMock.mockReset();
  getLinkedSubprojectsByCwdMock.mockReset();
  getLinkedSubprojectsByCwdMock.mockReturnValue([]);
});

afterAll(async () => {
  delete process.env.CBM_BIN_PATH;
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {}
});

describe("POST /api/cbm/reindex — validation", () => {
  it("projectId absent → 400 CBM_PROJECT_ID_REQUIRED (jamais deviné)", async () => {
    const { status, body } = await postReindex({});
    expect(status).toBe(400);
    expect(body).toEqual({ error: "projectId is required", code: "CBM_PROJECT_ID_REQUIRED" });
    expect(cbmStdioCallMock).not.toHaveBeenCalled();
  });

  it("projectId vide (espaces) → 400 CBM_PROJECT_ID_REQUIRED", async () => {
    const { status, body } = await postReindex({ projectId: "   " });
    expect(status).toBe(400);
    expect(body.code).toBe("CBM_PROJECT_ID_REQUIRED");
  });

  it("projectId inconnu → 404 CBM_PROJECT_NOT_FOUND", async () => {
    getProjectMock.mockReturnValue(undefined);
    const { status, body } = await postReindex({ projectId: "nope" });
    expect(status).toBe(404);
    expect(body).toMatchObject({ error: "Project not found", code: "CBM_PROJECT_NOT_FOUND" });
  });
});

describe("POST /api/cbm/reindex — projet simple", () => {
  it("indexe le projet (racine réelle, mode moderate) et rend un compte-rendu", async () => {
    getProjectMock.mockReturnValue(makeProject("p1", "Pi-Web", realMain));
    const { status, body } = await postReindex({ projectId: "p1" });

    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, projectId: "p1", linked: false, mode: "moderate", indexed: 1, total: 1 });
    expect(body.targets).toHaveLength(1);
    expect(body.targets[0]).toMatchObject({ name: "Pi-Web", rootPath: realMain, ok: true });
    expect(typeof body.durationMs).toBe("number");

    expect(cbmStdioCallMock).toHaveBeenCalledTimes(1);
    expect(cbmStdioCallMock).toHaveBeenCalledWith("tools/call", {
      name: "index_repository",
      arguments: { repo_path: realMain, mode: "moderate" },
    });
  });

  it("échec CBM (isError) → 502 CBM_REINDEX_FAILED + compte-rendu de la cible", async () => {
    getProjectMock.mockReturnValue(makeProject("p1", "Pi-Web", realMain));
    cbmStdioCallMock.mockResolvedValue(errorEnvelope("repo_path is not a directory"));

    const { status, body } = await postReindex({ projectId: "p1" });
    expect(status).toBe(502);
    expect(body.code).toBe("CBM_REINDEX_FAILED");
    expect(String(body.error)).toContain("repo_path is not a directory");
    expect(body.report.ok).toBe(false);
    expect(body.report.targets[0]).toMatchObject({ ok: false, error: "repo_path is not a directory" });
  });

  it("exception du client MCP (process mort) → 502 CBM_REINDEX_FAILED", async () => {
    getProjectMock.mockReturnValue(makeProject("p1", "Pi-Web", realMain));
    cbmStdioCallMock.mockRejectedValue(new Error("codebase-memory-mcp stdio exited (code=1, signal=null)"));

    const { status, body } = await postReindex({ projectId: "p1" });
    expect(status).toBe(502);
    expect(body.code).toBe("CBM_REINDEX_FAILED");
  });
});

describe("POST /api/cbm/reindex — workspace LIÉ", () => {
  it("indexe CHAQUE sous-projet à sa racine RÉELLE (symlinks résolus), une par une", async () => {
    getProjectMock.mockReturnValue(makeProject("linked", "Pi-Web + Libry", linkedComposite, "linked"));
    getLinkedSubprojectsByCwdMock.mockReturnValue([
      { name: "SubA", rootPath: path.join(linkedComposite, "SubA") },
      { name: "SubB", rootPath: path.join(linkedComposite, "SubB") },
    ]);

    const { status, body } = await postReindex({ projectId: "linked" });

    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, linked: true, indexed: 2, total: 2 });
    // Racines RÉELLES (et non les chemins de symlinks) : CBM ne suit pas les symlinks.
    expect(cbmStdioCallMock).toHaveBeenNthCalledWith(1, "tools/call", {
      name: "index_repository",
      arguments: { repo_path: realSubA, mode: "moderate" },
    });
    expect(cbmStdioCallMock).toHaveBeenNthCalledWith(2, "tools/call", {
      name: "index_repository",
      arguments: { repo_path: realSubB, mode: "moderate" },
    });
    expect(body.targets.map((t: any) => t.name)).toEqual(["SubA", "SubB"]);
  });

  it("workspace lié sans sous-projet résolu → 400 CBM_LINKED_NO_SUBPROJECTS (jamais le dossier de symlinks)", async () => {
    getProjectMock.mockReturnValue(makeProject("linked", "Pi-Web + Libry", linkedComposite, "linked"));
    getLinkedSubprojectsByCwdMock.mockReturnValue([]);

    const { status, body } = await postReindex({ projectId: "linked" });
    expect(status).toBe(400);
    expect(body.code).toBe("CBM_LINKED_NO_SUBPROJECTS");
    expect(cbmStdioCallMock).not.toHaveBeenCalled();
  });

  it("un sous-projet en échec n'empêche pas les autres : 502 + les DEUX cibles rapportées", async () => {
    getProjectMock.mockReturnValue(makeProject("linked", "Pi-Web + Libry", linkedComposite, "linked"));
    getLinkedSubprojectsByCwdMock.mockReturnValue([
      { name: "SubA", rootPath: realSubA },
      { name: "SubB", rootPath: realSubB },
    ]);
    cbmStdioCallMock.mockResolvedValueOnce(errorEnvelope("boom")).mockResolvedValueOnce(okEnvelope());

    const { status, body } = await postReindex({ projectId: "linked" });
    expect(status).toBe(502);
    expect(body.report.indexed).toBe(1);
    expect(body.report.total).toBe(2);
    expect(body.report.targets.map((t: any) => t.ok)).toEqual([false, true]);
  });
});

describe("POST /api/cbm/reindex — une seule indexation à la fois", () => {
  it("deuxième demande pendant une indexation → 409 CBM_REINDEX_IN_PROGRESS", async () => {
    getProjectMock.mockReturnValue(makeProject("p1", "Pi-Web", realMain));
    let release!: (v: unknown) => void;
    cbmStdioCallMock.mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; }),
    );

    const first = postReindex({ projectId: "p1" });
    // Laisse la première requête atteindre l'appel MCP (réservation posée).
    await new Promise((r) => setTimeout(r, 30));
    const second = await postReindex({ projectId: "p1" });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({
      error: "A CBM reindex is already running",
      code: "CBM_REINDEX_IN_PROGRESS",
    });

    release(okEnvelope());
    const done = await first;
    expect(done.status).toBe(200);
    // La réservation est libérée : une nouvelle demande repasse.
    const third = await postReindex({ projectId: "p1" });
    expect(third.status).toBe(200);
  });
});

describe("POST /api/cbm/reindex — binaire absent", () => {
  it("binaire introuvable → 503 CBM_BINARY_NOT_FOUND", async () => {
    vi.resetModules();
    process.env.CBM_BIN_PATH = path.join(workDir, "absent", "codebase-memory-mcp");
    getProjectMock.mockReturnValue(makeProject("p1", "Pi-Web", realMain));
    const express = (await import("express")).default;
    const freshRouter = (await import("./cbm.js")).default;
    const app = express();
    app.use(express.json());
    app.use("/api/cbm", freshRouter);
    const srv = app.listen(0);
    await new Promise<void>((resolve) => srv.once("listening", () => resolve()));
    const addr = srv.address() as { port: number };
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/cbm/reindex`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "p1" }),
      });
      const body: any = await res.json();
      expect(res.status).toBe(503);
      expect(body.code).toBe("CBM_BINARY_NOT_FOUND");
      expect(String(body.error)).toContain("codebase-memory-mcp binary not found");
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      // Restaure le chemin factice (le registre de modules est isolé par test).
      process.env.CBM_BIN_PATH = path.join(workDir, "codebase-memory-mcp");
    }
  });
});
