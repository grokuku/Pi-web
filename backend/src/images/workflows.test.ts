/**
 * Tests du store des workflows ComfyUI PAR PROJET (images/workflows.ts).
 *
 * `fs` est mocké en mémoire : aucun fichier réel n'est touché.
 *
 * Contrat verrouillé :
 *  - plafonds : 20 workflows / projet, 2 Mo par graphe, 200 car. de description,
 *    8 000 car. de consignes ;
 *  - étiquettes `PIWEB_*` : `PIWEB_PROMPT` + `PIWEB_OUTPUT` OBLIGATOIRES, un
 *    refus LISTE les étiquettes manquantes ;
 *  - un seul « par défaut » par projet ;
 *  - isolation stricte entre projets (fichier par projet) ;
 *  - un fichier illisible LÈVE (jamais de liste vide silencieuse).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import {
  listWorkflows,
  getWorkflow,
  createWorkflow,
  updateWorkflow,
  deleteWorkflow,
  listWorkflowCandidates,
  workflowsFilePath,
  validateApiWorkflow,
  ImagesWorkflowError,
  MAX_IMAGES_WORKFLOWS,
  MAX_IMAGES_WORKFLOW_BYTES,
  MAX_IMAGES_DESCRIPTION_CHARS,
  MAX_IMAGES_INSTRUCTIONS_CHARS,
  PIWEB_NODE_LABELS,
} from "./workflows.js";

/** Graphe valide minimal : PIWEB_PROMPT + PIWEB_OUTPUT (les 2 obligatoires). */
function validGraph(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    "1": {
      class_type: "CLIPTextEncode",
      inputs: { text: "a cat" },
      _meta: { title: "PIWEB_PROMPT" },
    },
    "2": {
      class_type: "SaveImage",
      inputs: { filename_prefix: "piweb" },
      _meta: { title: "PIWEB_OUTPUT" },
    },
    ...extra,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    name: "logo",
    description: "Logo — marque vectorielle sur fond uni",
    instructions: "Utilise ce workflow pour les logos.",
    workflow: validGraph(),
    ...overrides,
  };
}

/** Capture le code d'une erreur (et le message) sans faire échouer le test. */
function codeOf(fn: () => unknown): { code?: string; message?: string; missing?: string[] } {
  try {
    fn();
    return {};
  } catch (e: any) {
    if (e instanceof ImagesWorkflowError) {
      return { code: e.code, message: e.message, missing: e.missing };
    }
    throw e;
  }
}

beforeEach(() => {
  fsState.files = {};
});

// ── Étiquettes ─────────────────────────────────────────────────────────────

describe("validateApiWorkflow — étiquettes PIWEB_*", () => {
  it("reconnaît les 7 étiquettes par TITRE de nœud (_meta.title)", () => {
    const graph = validGraph({
      "3": { class_type: "CLIPTextEncode", inputs: { text: "blurry" }, _meta: { title: "PIWEB_NEGATIVE" } },
      "4": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 512 }, _meta: { title: "PIWEB_WIDTH" } },
      "5": { class_type: "EmptyLatentImage", inputs: { height: 512 }, _meta: { title: "PIWEB_HEIGHT" } },
      "6": { class_type: "KSampler", inputs: { seed: 42 }, _meta: { title: "PIWEB_SEED" } },
      "7": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sd.safetensors" }, _meta: { title: "PIWEB_MODEL" } },
    });
    const check = validateApiWorkflow(graph);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.found).toEqual([...PIWEB_NODE_LABELS]);
    expect(check.missing).toEqual([]);
    expect(check.labels.PIWEB_PROMPT).toMatchObject({ nodeId: "1", field: "text" });
    expect(check.labels.PIWEB_SEED).toMatchObject({ nodeId: "6", field: "seed" });
    expect(check.labels.PIWEB_MODEL).toMatchObject({ nodeId: "7", field: "ckpt_name" });
    // PIWEB_OUTPUT désigne un nœud LU : aucun champ d'accueil.
    expect(check.labels.PIWEB_OUTPUT).toEqual({ nodeId: "2", classType: "SaveImage" });
  });

  it("accepte l'enveloppe { prompt: {…} } d'un export ComfyUI", () => {
    const check = validateApiWorkflow({ prompt: validGraph() });
    expect(check.ok).toBe(true);
  });

  it("refuse un workflow d'INTERFACE (nodes/links) avec un code dédié", () => {
    const check = validateApiWorkflow({ nodes: [], links: [] });
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.code).toBe("IMAGES_WORKFLOW_FORMAT_UNSUPPORTED");
  });

  it("refuse un graphe vide ou non-objet", () => {
    expect(validateApiWorkflow({})).toMatchObject({ ok: false, code: "IMAGES_WORKFLOW_INVALID" });
    expect(validateApiWorkflow("nope")).toMatchObject({ ok: false, code: "IMAGES_WORKFLOW_INVALID" });
    expect(validateApiWorkflow(null)).toMatchObject({ ok: false, code: "IMAGES_WORKFLOW_INVALID" });
  });

  it("refuse une étiquette en DOUBLE (ambiguë)", () => {
    const graph = validGraph({
      "3": { class_type: "CLIPTextEncode", inputs: { text: "x" }, _meta: { title: "PIWEB_PROMPT" } },
    });
    const check = validateApiWorkflow(graph);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.code).toBe("IMAGES_WORKFLOW_LABEL_DUPLICATE");
  });

  it("refuse une étiquette posée sur un nœud sans champ inscriptible", () => {
    const graph = validGraph({
      "3": { class_type: "SaveImage", inputs: { filename_prefix: "x" }, _meta: { title: "PIWEB_SEED" } },
    });
    const check = validateApiWorkflow(graph);
    // SaveImage n'a aucun champ entier → refus explicite.
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.code).toBe("IMAGES_WORKFLOW_LABEL_UNSUPPORTED");
  });

  it("la casse compte : 'piweb_prompt' n'est PAS l'étiquette PIWEB_PROMPT", () => {
    const graph = {
      "1": { class_type: "CLIPTextEncode", inputs: { text: "a" }, _meta: { title: "piweb_prompt" } },
      "2": { class_type: "SaveImage", inputs: {}, _meta: { title: "PIWEB_OUTPUT" } },
    };
    const check = validateApiWorkflow(graph);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.code).toBe("IMAGES_WORKFLOW_LABELS_MISSING");
  });
});

// ── Création / refus (étiquettes manquantes) ───────────────────────────────

describe("createWorkflow — étiquettes obligatoires", () => {
  it("refuse SANS les deux étiquettes obligatoires : le message et le champ `missing` les LISTENT", () => {
    const graph = {
      "1": { class_type: "CLIPTextEncode", inputs: { text: "a" }, _meta: { title: "PIWEB_WIDTH" } },
    };
    const r = codeOf(() =>
      createWorkflow("p1", input({ workflow: { "1": { class_type: "KSampler", inputs: { seed: 1 }, _meta: { title: "PIWEB_SEED" } } } })),
    );
    expect(r.code).toBe("IMAGES_WORKFLOW_LABELS_MISSING");
    expect(r.missing).toContain("PIWEB_PROMPT");
    expect(r.missing).toContain("PIWEB_OUTPUT");
    expect(r.message).toMatch(/Missing required workflow label\(s\): PIWEB_PROMPT, PIWEB_OUTPUT/);
    expect(listWorkflows("p1")).toEqual([]);
    void graph;
  });

  it("refuse quand seul PIWEB_OUTPUT manque (PIWEB_PROMPT présent) et le nomme", () => {
    const graph = {
      "1": { class_type: "CLIPTextEncode", inputs: { text: "a" }, _meta: { title: "PIWEB_PROMPT" } },
    };
    const r = codeOf(() => createWorkflow("p1", input({ workflow: graph })));
    expect(r.code).toBe("IMAGES_WORKFLOW_LABELS_MISSING");
    // `missing` liste TOUTES les étiquettes absentes (les optionnelles y figurent aussi).
    expect(r.missing).toContain("PIWEB_OUTPUT");
    expect(r.missing).not.toContain("PIWEB_PROMPT");
    // Le MESSAGE, lui, ne cite que les obligatoires manquantes.
    expect(r.message).toMatch(/Missing required workflow label\(s\): PIWEB_OUTPUT \(found: PIWEB_PROMPT\)/);
  });

  it("refuse un graphe passé en texte JSON invalide", () => {
    const r = codeOf(() => createWorkflow("p1", input({ workflow: "{ pas du json" })));
    expect(r.code).toBe("IMAGES_WORKFLOW_INVALID");
    expect(r.message).toMatch(/not valid JSON/);
  });

  it("accepte un graphe passé en TEXTE JSON (collé dans l'interface)", () => {
    const summary = createWorkflow("p1", input({ workflow: JSON.stringify(validGraph()) }));
    expect(summary.nodes).toBe(2);
    expect(summary.found).toEqual(["PIWEB_PROMPT", "PIWEB_OUTPUT"]);
    expect(summary.missing).toEqual(["PIWEB_NEGATIVE", "PIWEB_WIDTH", "PIWEB_HEIGHT", "PIWEB_SEED", "PIWEB_MODEL"]);
  });
});

// ── Plafonds ───────────────────────────────────────────────────────────────

describe("createWorkflow — plafonds", () => {
  it(`description : ${MAX_IMAGES_DESCRIPTION_CHARS} caractères acceptés, au-delà refusé`, () => {
    const ok = createWorkflow("p1", input({ name: "ok", description: "x".repeat(MAX_IMAGES_DESCRIPTION_CHARS) }));
    expect(ok.description.length).toBe(MAX_IMAGES_DESCRIPTION_CHARS);
    const r = codeOf(() =>
      createWorkflow("p1", input({ name: "trop-long", description: "x".repeat(MAX_IMAGES_DESCRIPTION_CHARS + 1) })),
    );
    expect(r.code).toBe("IMAGES_WORKFLOW_DESCRIPTION_TOO_LONG");
    expect(r.message).toMatch(/201 characters, maximum 200/);
  });

  it("description vide → refus (elle sert au choix)", () => {
    expect(codeOf(() => createWorkflow("p1", input({ description: "   " }))).code).toBe(
      "IMAGES_WORKFLOW_DESCRIPTION_INVALID",
    );
  });

  it(`consignes : ${MAX_IMAGES_INSTRUCTIONS_CHARS} caractères acceptés, au-delà refusé (jamais tronqué)`, () => {
    const ok = createWorkflow("p1", input({ instructions: "i".repeat(MAX_IMAGES_INSTRUCTIONS_CHARS) }));
    expect(ok.instructions.length).toBe(MAX_IMAGES_INSTRUCTIONS_CHARS);
    const r = codeOf(() =>
      createWorkflow("p1", input({ name: "autre", instructions: "i".repeat(MAX_IMAGES_INSTRUCTIONS_CHARS + 1) })),
    );
    expect(r.code).toBe("IMAGES_WORKFLOW_INSTRUCTIONS_TOO_LONG");
    expect(r.message).toMatch(/8001 characters/);
  });

  it("graphe > 2 Mo → refus IMAGES_WORKFLOW_TOO_LARGE", () => {
    const big = validGraph({
      "3": {
        class_type: "CLIPTextEncode",
        inputs: { text: "a".repeat(MAX_IMAGES_WORKFLOW_BYTES + 10) },
        _meta: { title: "PIWEB_NEGATIVE" },
      },
    });
    const r = codeOf(() => createWorkflow("p1", input({ workflow: big })));
    expect(r.code).toBe("IMAGES_WORKFLOW_TOO_LARGE");
    expect(listWorkflows("p1")).toEqual([]);
  });

  it(`20 workflows maximum par projet, le 21e est refusé`, () => {
    for (let i = 0; i < MAX_IMAGES_WORKFLOWS; i++) {
      createWorkflow("p1", input({ name: `wf-${i}`, description: `Description ${i}` }));
    }
    expect(listWorkflows("p1")).toHaveLength(MAX_IMAGES_WORKFLOWS);
    const r = codeOf(() => createWorkflow("p1", input({ name: "wf-20" })));
    expect(r.code).toBe("IMAGES_WORKFLOW_LIMIT_REACHED");
    expect(r.message).toMatch(/\(20\)/);
  });

  it("nom déjà pris (casse/accents neutralisés) → refus", () => {
    createWorkflow("p1", input({ name: "Logo jeu" }));
    const r = codeOf(() => createWorkflow("p1", input({ name: "logo  JEU" })));
    expect(r.code).toBe("IMAGES_WORKFLOW_NAME_DUPLICATE");
  });

  it("nom vide ou trop long → refus", () => {
    expect(codeOf(() => createWorkflow("p1", input({ name: "  " }))).code).toBe("IMAGES_WORKFLOW_NAME_INVALID");
    expect(codeOf(() => createWorkflow("p1", input({ name: "n".repeat(61) }))).code).toBe(
      "IMAGES_WORKFLOW_NAME_INVALID",
    );
  });

  it("ratio invalide → refus ; ratio valide enregistré", () => {
    expect(codeOf(() => createWorkflow("p1", input({ ratio: "seize-neuf" }))).code).toBe(
      "IMAGES_WORKFLOW_RATIO_INVALID",
    );
    const ok = createWorkflow("p1", input({ ratio: "16:9" }));
    expect(ok.ratio).toBe("16:9");
  });
});

// ── Un seul « par défaut » ─────────────────────────────────────────────────

describe("un seul workflow « par défaut » par projet", () => {
  it("désigner un nouveau défaut retire l'ancien", () => {
    const a = createWorkflow("p1", input({ name: "a", isDefault: true }));
    expect(a.isDefault).toBe(true);
    const b = createWorkflow("p1", input({ name: "b", isDefault: true }));
    expect(b.isDefault).toBe(true);
    const list = listWorkflows("p1");
    expect(list.find((w) => w.id === a.id)?.isDefault).toBe(false);
    expect(list.filter((w) => w.isDefault)).toHaveLength(1);
    // Persisté : relu depuis le fichier.
    const reloaded = listWorkflows("p1");
    expect(reloaded.filter((w) => w.isDefault).map((w) => w.id)).toEqual([b.id]);
  });

  it("PUT isDefault:true sur un autre → un seul défaut ; isDefault:false → plus aucun", () => {
    const a = createWorkflow("p1", input({ name: "a", isDefault: true }));
    const b = createWorkflow("p1", input({ name: "b" }));
    updateWorkflow("p1", b.id, { isDefault: true });
    expect(listWorkflows("p1").filter((w) => w.isDefault).map((w) => w.id)).toEqual([b.id]);
    updateWorkflow("p1", b.id, { isDefault: false });
    expect(listWorkflows("p1").filter((w) => w.isDefault)).toHaveLength(0);
    expect(getWorkflow("p1", a.id)?.isDefault).toBe(false);
  });

  it("fichier retouché à la main avec 2 défauts → un seul conservé au chargement", () => {
    createWorkflow("p1", input({ name: "a", isDefault: false }));
    createWorkflow("p1", input({ name: "b", isDefault: false }));
    const file = workflowsFilePath("p1");
    const parsed = JSON.parse(fsState.files[file] as string);
    for (const wf of parsed.workflows) wf.isDefault = true;
    fsState.files[file] = JSON.stringify(parsed);
    const list = listWorkflows("p1");
    expect(list.filter((w) => w.isDefault)).toHaveLength(1);
  });
});

// ── CRUD complet ───────────────────────────────────────────────────────────

describe("CRUD par projet", () => {
  it("create → list (sans le graphe) → get (avec le graphe)", () => {
    const created = createWorkflow("p1", input());
    expect(created.id).toMatch(/^wf_[0-9a-f]+$/);
    // La liste ne contient JAMAIS le graphe.
    const list = listWorkflows("p1");
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("class_type");
    // L'entrée interne porte le graphe et les champs résolus.
    const entry = getWorkflow("p1", created.id);
    expect(entry?.workflow).toBeTruthy();
    expect(entry?.labels.PIWEB_PROMPT).toMatchObject({ nodeId: "1", field: "text" });
    expect(entry?.isDefault).toBe(false);
    expect(entry?.bytes).toBeGreaterThan(0);
  });

  it("update : patch partiel (les champs absents sont conservés)", () => {
    const created = createWorkflow("p1", input({ ratio: "1:1" }));
    const updated = updateWorkflow("p1", created.id, { description: "Nouvelle description" });
    expect(updated.description).toBe("Nouvelle description");
    expect(updated.name).toBe("logo");
    expect(updated.instructions).toBe(created.instructions);
    expect(updated.ratio).toBe("1:1");
    expect(updated.addedAt).toBe(created.addedAt);
  });

  it("update : le graphe n'est remplacé QUE s'il est fourni (et re-validé)", () => {
    const created = createWorkflow("p1", input());
    const withoutGraph = updateWorkflow("p1", created.id, { name: "logo-v2" });
    expect(withoutGraph.nodes).toBe(2);
    // Graphe fourni SANS les étiquettes obligatoires → refus, rien n'est écrit.
    const r = codeOf(() => updateWorkflow("p1", created.id, { workflow: {
        "1": { class_type: "CLIPTextEncode", inputs: { text: "x" }, _meta: { title: "PIWEB_PROMPT" } },
      }, instructions: "ne-doit-pas-etre-ecrit" }));
    expect(r.code).toBe("IMAGES_WORKFLOW_LABELS_MISSING");
    expect(getWorkflow("p1", created.id)?.instructions).toBe(created.instructions);
    // Graphe fourni valide (avec PIWEB_NEGATIVE) → remplacé.
    const replaced = updateWorkflow("p1", created.id, {
      workflow: validGraph({
        "3": { class_type: "CLIPTextEncode", inputs: { text: "blurry" }, _meta: { title: "PIWEB_NEGATIVE" } },
      }),
    });
    expect(replaced.nodes).toBe(3);
    expect(replaced.found).toContain("PIWEB_NEGATIVE");
  });

  it("update : un ratio vide efface le ratio ; des consignes vides effacent les consignes", () => {
    const created = createWorkflow("p1", input({ ratio: "16:9" }));
    const updated = updateWorkflow("p1", created.id, { ratio: "", instructions: "" });
    expect(updated.ratio).toBeUndefined();
    expect(updated.instructions).toBe("");
  });

  it("update d'un workflow inconnu → 404 IMAGES_WORKFLOW_NOT_FOUND", () => {
    const r = codeOf(() => updateWorkflow("p1", "wf_inconnu", { name: "x" }));
    expect(r.code).toBe("IMAGES_WORKFLOW_NOT_FOUND");
  });

  it("delete retire le workflow ; supprimer un inconnu → 404", () => {
    const created = createWorkflow("p1", input());
    deleteWorkflow("p1", created.id);
    expect(listWorkflows("p1")).toEqual([]);
    expect(codeOf(() => deleteWorkflow("p1", created.id)).code).toBe("IMAGES_WORKFLOW_NOT_FOUND");
  });
});

// ── Isolation entre projets ────────────────────────────────────────────────

describe("isolation des projets", () => {
  it("un workflow du projet A n'apparaît JAMAIS dans le projet B", () => {
    const a = createWorkflow("projet-a", input({ name: "logo-a" }));
    createWorkflow("projet-b", input({ name: "perso-b" }));

    expect(listWorkflows("projet-a").map((w) => w.name)).toEqual(["logo-a"]);
    expect(listWorkflows("projet-b").map((w) => w.name)).toEqual(["perso-b"]);
    expect(listWorkflows("projet-c")).toEqual([]);

    // Un id de A est introuvable dans B (et ne peut pas y être modifié/supprimé).
    expect(getWorkflow("projet-b", a.id)).toBeNull();
    expect(codeOf(() => deleteWorkflow("projet-b", a.id)).code).toBe("IMAGES_WORKFLOW_NOT_FOUND");
    // Les fichiers sont distincts.
    expect(workflowsFilePath("projet-a")).not.toBe(workflowsFilePath("projet-b"));
  });

  it("un identifiant de projet dangereux (../) est refusé", () => {
    expect(codeOf(() => listWorkflows("../etc"))).toBeTruthy();
    expect(codeOf(() => listWorkflows("../etc")).code).toBe("IMAGES_PROJECT_INVALID");
    expect(codeOf(() => listWorkflows("a/b")).code).toBe("IMAGES_PROJECT_INVALID");
  });
});

// ── Fichier illisible ──────────────────────────────────────────────────────

describe("fichier corrompu", () => {
  it("un JSON illisible LÈVE (503) au lieu de repartir d'une liste vide", () => {
    fsState.files[workflowsFilePath("p1")] = "{ tronqué";
    try {
      listWorkflows("p1");
      throw new Error("aurait dû lever");
    } catch (e: any) {
      expect(e).toBeInstanceOf(ImagesWorkflowError);
      expect(e.code).toBe("IMAGES_WORKFLOWS_STORAGE_CORRUPT");
      expect(e.httpStatus).toBe(503);
    }
  });

  it("une entrée invalide du fichier est ignorée sans perdre les autres", () => {
    createWorkflow("p1", input({ name: "valide" }));
    const file = workflowsFilePath("p1");
    const parsed = JSON.parse(fsState.files[file] as string);
    parsed.workflows.push({ id: "wf_casse", name: "", description: "x" });
    fsState.files[file] = JSON.stringify(parsed);
    expect(listWorkflows("p1").map((w) => w.name)).toEqual(["valide"]);
  });
});

// ── Candidats (liste bornée envoyée au modèle) ─────────────────────────────

describe("listWorkflowCandidates", () => {
  it("ne porte NI consignes NI graphe (nom + description + défaut seulement)", () => {
    createWorkflow("p1", input({ name: "logo", isDefault: true }));
    const candidates = listWorkflowCandidates("p1");
    expect(candidates).toEqual([
      { id: expect.any(String), name: "logo", description: "Logo — marque vectorielle sur fond uni", isDefault: true },
    ]);
    expect(JSON.stringify(candidates)).not.toContain("Utilise ce workflow");
    expect(JSON.stringify(candidates)).not.toContain("class_type");
  });
});
