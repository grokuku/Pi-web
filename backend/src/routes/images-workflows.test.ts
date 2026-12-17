/**
 * Tests des routes de workflows ComfyUI PAR PROJET :
 *   GET    /api/images/projects/:projectId/workflows
 *   POST   /api/images/projects/:projectId/workflows
 *   PUT    /api/images/projects/:projectId/workflows/:workflowId
 *   DELETE /api/images/projects/:projectId/workflows/:workflowId
 *
 * - `fs` mocké en mémoire (aucun fichier réel) ;
 * - `projects/manager` mocké : seuls `p1` et `p2` existent ;
 * - AUCUN appel réseau.
 *
 * Contrat : projet inconnu ⇒ 404 `IMAGES_PROJECT_NOT_FOUND` ; isolation entre
 * projets ; refus d'étiquettes ⇒ 400 `IMAGES_WORKFLOW_LABELS_MISSING` + liste ;
 * erreurs en anglais avec `code`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fsState } = vi.hoisted(() => ({
  fsState: { files: {} as Record<string, string> },
}));

vi.mock("fs", () => ({
  existsSync: (p: string) => Object.prototype.hasOwnProperty.call(fsState.files, p),
  mkdirSync: vi.fn(() => {}),
  readFileSync: (p: string) => fsState.files[p],
  writeFileSync: (p: string, data: string) => {
    fsState.files[p] = data;
  },
  renameSync: (from: string, to: string) => {
    fsState.files[to] = fsState.files[from] as string;
    delete fsState.files[from];
  },
  rmSync: (p: string) => {
    delete fsState.files[p];
  },
}));

vi.mock("../utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../projects/manager.js", () => ({
  getProject: (id: string) =>
    id === "p1" || id === "p2" ? { id, name: `projet ${id}`, cwd: `/tmp/${id}` } : undefined,
}));

import imagesRouter from "./images.js";

function callRouter(method: string, url: string, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req: any = {
      method,
      url,
      body,
      headers: {},
      query: {},
      params: {},
      get path() {
        return url.split("?")[0];
      },
    };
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
    (imagesRouter as any)(req, res, () => resolve({ status: 404, body: { error: "no matching route" } }));
  });
}

/** Graphe valide : PIWEB_PROMPT + PIWEB_OUTPUT. */
function graph(): Record<string, unknown> {
  return {
    "1": { class_type: "CLIPTextEncode", inputs: { text: "a cat" }, _meta: { title: "PIWEB_PROMPT" } },
    "2": { class_type: "SaveImage", inputs: { filename_prefix: "piweb" }, _meta: { title: "PIWEB_OUTPUT" } },
  };
}

const BASE = (project: string) => `/projects/${project}/workflows`;

beforeEach(() => {
  fsState.files = {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── Gardes de projet ───────────────────────────────────────────────────────

describe("gardes : projet", () => {
  it("projet inconnu → 404 IMAGES_PROJECT_NOT_FOUND (aucun fichier créé)", async () => {
    const res = await callRouter("GET", BASE("inconnu"));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Project not found.", code: "IMAGES_PROJECT_NOT_FOUND" });
    expect(Object.keys(fsState.files)).toEqual([]);
  });

  it("identifiant de projet dangereux → 400 IMAGES_PROJECT_INVALID", async () => {
    const res = await callRouter("GET", BASE("..%2Fetc"));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_PROJECT_INVALID");
  });

  it("POST sur un projet inconnu → 404 (rien n'est écrit)", async () => {
    const res = await callRouter("POST", BASE("inconnu"), {
      name: "logo",
      description: "Logo",
      workflow: graph(),
    });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("IMAGES_PROJECT_NOT_FOUND");
    expect(Object.keys(fsState.files)).toEqual([]);
  });
});

// ── CRUD ───────────────────────────────────────────────────────────────────

describe("CRUD /api/images/projects/:projectId/workflows", () => {
  it("POST crée (201) et renvoie le résumé SANS le graphe", async () => {
    const res = await callRouter("POST", BASE("p1"), {
      name: "logo",
      description: "Logo — marque vectorielle",
      instructions: "Pour les logos uniquement.",
      isDefault: true,
      ratio: "1:1",
      workflow: graph(),
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: "logo",
      description: "Logo — marque vectorielle",
      instructions: "Pour les logos uniquement.",
      isDefault: true,
      ratio: "1:1",
      nodes: 2,
      found: ["PIWEB_PROMPT", "PIWEB_OUTPUT"],
    });
    expect(JSON.stringify(res.body)).not.toContain("class_type");
  });

  it("GET liste les workflows du projet (sans graphe) + plafond", async () => {
    await callRouter("POST", BASE("p1"), { name: "logo", description: "Logo", workflow: graph() });
    await callRouter("POST", BASE("p1"), { name: "perso", description: "Personnage", workflow: graph() });
    const res = await callRouter("GET", BASE("p1"));
    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(20);
    expect(res.body.workflows.map((w: any) => w.name)).toEqual(["logo", "perso"]);
    expect(JSON.stringify(res.body)).not.toContain("class_type");
  });

  it("PUT modifie (patch partiel) et DELETE supprime", async () => {
    const created = await callRouter("POST", BASE("p1"), {
      name: "logo",
      description: "Logo",
      workflow: graph(),
    });
    const id = created.body.id as string;

    const updated = await callRouter("PUT", `${BASE("p1")}/${id}`, { description: "Logo v2", isDefault: true });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ id, name: "logo", description: "Logo v2", isDefault: true });

    const deleted = await callRouter("DELETE", `${BASE("p1")}/${id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ success: true });

    const list = await callRouter("GET", BASE("p1"));
    expect(list.body.workflows).toEqual([]);
  });

  it("PUT/DELETE d'un workflow inconnu → 404 IMAGES_WORKFLOW_NOT_FOUND", async () => {
    const put = await callRouter("PUT", `${BASE("p1")}/wf_absent`, { name: "x" });
    expect(put.status).toBe(404);
    expect(put.body.code).toBe("IMAGES_WORKFLOW_NOT_FOUND");

    const del = await callRouter("DELETE", `${BASE("p1")}/wf_absent`);
    expect(del.status).toBe(404);
    expect(del.body.code).toBe("IMAGES_WORKFLOW_NOT_FOUND");
  });
});

// ── Refus d'étiquettes ─────────────────────────────────────────────────────

describe("refus d'étiquettes (400) avec la liste des manquantes", () => {
  it("POST sans PIWEB_PROMPT ni PIWEB_OUTPUT → 400 + `missing` + message anglais qui les nomme", async () => {
    const res = await callRouter("POST", BASE("p1"), {
      name: "logo",
      description: "Logo",
      workflow: { "1": { class_type: "KSampler", inputs: { seed: 1 }, _meta: { title: "PIWEB_SEED" } } },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_WORKFLOW_LABELS_MISSING");
    expect(res.body.missing).toEqual(
      expect.arrayContaining(["PIWEB_PROMPT", "PIWEB_OUTPUT"]),
    );
    expect(res.body.error).toMatch(/Missing required workflow label\(s\): PIWEB_PROMPT, PIWEB_OUTPUT/);
    // Rien n'a été enregistré.
    const list = await callRouter("GET", BASE("p1"));
    expect(list.body.workflows).toEqual([]);
  });

  it("POST avec un graphe au format INTERFACE → 400 code dédié", async () => {
    const res = await callRouter("POST", BASE("p1"), {
      name: "logo",
      description: "Logo",
      workflow: { nodes: [], links: [] },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IMAGES_WORKFLOW_FORMAT_UNSUPPORTED");
  });

  it("POST avec un graphe trop gros → 413 IMAGES_WORKFLOW_TOO_LARGE", async () => {
    const res = await callRouter("POST", BASE("p1"), {
      name: "logo",
      description: "Logo",
      workflow: {
        "1": { class_type: "CLIPTextEncode", inputs: { text: "a".repeat(2 * 1024 * 1024 + 5) }, _meta: { title: "PIWEB_PROMPT" } },
        "2": { class_type: "SaveImage", inputs: {}, _meta: { title: "PIWEB_OUTPUT" } },
      },
    });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("IMAGES_WORKFLOW_TOO_LARGE");
  });
});

// ── Isolation ──────────────────────────────────────────────────────────────

describe("isolation entre projets (routes)", () => {
  it("le workflow du projet p1 n'apparaît pas dans p2 et n'y est pas modifiable", async () => {
    const created = await callRouter("POST", BASE("p1"), {
      name: "logo",
      description: "Logo",
      workflow: graph(),
    });
    const id = created.body.id as string;

    const p2 = await callRouter("GET", BASE("p2"));
    expect(p2.status).toBe(200);
    expect(p2.body.workflows).toEqual([]);

    const put = await callRouter("PUT", `${BASE("p2")}/${id}`, { name: "pirate" });
    expect(put.status).toBe(404);
    expect(put.body.code).toBe("IMAGES_WORKFLOW_NOT_FOUND");

    // Le workflow de p1 est intact.
    const p1 = await callRouter("GET", BASE("p1"));
    expect(p1.body.workflows.map((w: any) => w.name)).toEqual(["logo"]);
  });
});

// ── Un seul défaut ─────────────────────────────────────────────────────────

describe("un seul « par défaut » (routes)", () => {
  it("un nouveau défaut retire l'ancien", async () => {
    const a = await callRouter("POST", BASE("p1"), {
      name: "a",
      description: "A",
      isDefault: true,
      workflow: graph(),
    });
    const b = await callRouter("POST", BASE("p1"), {
      name: "b",
      description: "B",
      isDefault: true,
      workflow: graph(),
    });
    const list = await callRouter("GET", BASE("p1"));
    const defaults = list.body.workflows.filter((w: any) => w.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0].id).toBe(b.body.id);
    expect(list.body.workflows.find((w: any) => w.id === a.body.id).isDefault).toBe(false);
  });
});
