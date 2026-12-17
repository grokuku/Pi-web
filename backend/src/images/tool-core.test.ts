/**
 * tool-core.test.ts — LOGIQUE des 2 outils du modèle (lot 5) :
 *   - `generer_image` : choix du workflow (jamais au hasard), appel du générateur
 *     (INJECTÉ ici — aucun appel réseau), texte rendu COURT et exact (chemin
 *     relatif, dimensions réelles, workflow, durée, graine) ;
 *   - `consulter_workflow` : liste (nom + description) ou détail (consignes,
 *     format, « par défaut ») — JAMAIS le graphe.
 *
 * Verrous :
 *   - un refus de `chooseWorkflow` rend le code stable + la LISTE des workflows ;
 *   - un échec de génération ne laisse fuir NI la clé d'API NI l'URL du serveur ;
 *   - l'URL d'image pointe sur le FICHIER du projet via la route d'aperçu
 *     (`/api/preview/<projet>/<chemin>`), sans copie.
 */
import { describe, expect, it, vi } from "vitest";

import {
  CONSULT_WORKFLOW_TOOL_NAME,
  GENERATE_IMAGE_TOOL_NAME,
  previewUrlFor,
  readableDuration,
  redactSensitive,
  runConsulterWorkflow,
  runGenererImage,
  type ImagesToolDeps,
} from "./tool-core.js";
import { resetStreamWaitRegistryForTests, streamWaitState } from "../pi/stream-wait.js";
import type { ImagesWorkflowEntry, ImagesWorkflowSummary } from "./workflows.js";
import type { WorkflowCandidate } from "./selection.js";
import type { GenerateImageInput, GeneratedImage } from "./generator.js";

// ── Jeux de données ─────────────────────────────────────────────────────────

const CANDIDATES: WorkflowCandidate[] = [
  { id: "wf-aqua", name: "Aquarelle", description: "peinture douce à l'aquarelle", isDefault: true },
  { id: "wf-anime", name: "Anime", description: "style manga japonais", isDefault: false },
];

const SUMMARIES: ImagesWorkflowSummary[] = [
  {
    id: "wf-aqua",
    name: "Aquarelle",
    description: "peinture douce à l'aquarelle",
    instructions: "Écris une scène courte, mentionne la palette et l'éclairage.",
    isDefault: true,
    ratio: "16:9",
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    bytes: 1200,
    nodes: 4,
    found: ["PIWEB_PROMPT", "PIWEB_OUTPUT"],
    missing: [],
  },
  {
    id: "wf-anime",
    name: "Anime",
    description: "style manga japonais",
    instructions: "",
    isDefault: false,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    bytes: 900,
    nodes: 3,
    found: ["PIWEB_PROMPT", "PIWEB_OUTPUT"],
    missing: [],
  },
];

/** Entrée complète (graphe factice — il ne doit JAMAIS ressortir dans un texte). */
function entryOf(id: string): ImagesWorkflowEntry | null {
  const summary = SUMMARIES.find((s) => s.id === id);
  if (!summary) return null;
  return {
    ...summary,
    workflow: {
      "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "SECRET_GRAPH_NODE" } },
      "2": { class_type: "KSampler", inputs: { seed: 1 } },
    },
    labels: {
      PIWEB_PROMPT: { nodeId: "2", field: "text", classType: "KSampler" },
      PIWEB_OUTPUT: { nodeId: "2", field: "images", classType: "KSampler" },
    },
  };
}

function produced(overrides: Partial<GeneratedImage> = {}): GeneratedImage {
  return {
    path: "assets/images/aquarelle-20261216-231500.png",
    width: 1024,
    height: 768,
    bytes: 123_456,
    mimeType: "image/png",
    workflowId: "wf-aqua",
    workflowName: "Aquarelle",
    durationMs: 42_000,
    promptId: "p-1",
    seed: 918_273_645,
    labels: ["PIWEB_PROMPT", "PIWEB_OUTPUT"],
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ImagesToolDeps> = {}): ImagesToolDeps & {
  generate: ReturnType<typeof vi.fn>;
} {
  const generate = vi.fn(async (_input: GenerateImageInput) => produced());
  return {
    candidates: () => CANDIDATES,
    summaries: () => SUMMARIES,
    workflow: (_projectId: string, id: string) => entryOf(id),
    generate,
    ...overrides,
  } as any;
}

// ── Noms d'outils ───────────────────────────────────────────────────────────

describe("noms des outils", () => {
  it("sont exactement generer_image et consulter_workflow", () => {
    expect(GENERATE_IMAGE_TOOL_NAME).toBe("generer_image");
    expect(CONSULT_WORKFLOW_TOOL_NAME).toBe("consulter_workflow");
  });
});

// ── URL d'aperçu du fichier du projet (pas de copie) ────────────────────────

describe("previewUrlFor — l'image est servie depuis le FICHIER du projet", () => {
  it("pointe sur la route d'aperçu /api/preview/<projet>/<chemin relatif>", () => {
    expect(previewUrlFor("proj-1", "assets/images/logo-20260101-120000.png")).toBe(
      "/api/preview/proj-1/assets/images/logo-20260101-120000.png",
    );
  });

  it("encode chaque segment (espaces, accents) sans casser les séparateurs", () => {
    expect(previewUrlFor("p", "assets/images/été 2026.png")).toBe(
      "/api/preview/p/assets/images/%C3%A9t%C3%A9%202026.png",
    );
  });

  it("n'est jamais une URL de pièce jointe (/api/attachments)", () => {
    expect(previewUrlFor("p", "assets/images/a.png")).not.toContain("/api/attachments");
  });
});

// ── generer_image ───────────────────────────────────────────────────────────

describe("generer_image — sélection du workflow et texte rendu", () => {
  it("choisit le workflow par NOM explicite et rend un texte exact et court", async () => {
    const deps = makeDeps();
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "un phare au crépuscule", workflow: "Anime" },
      deps,
    );

    expect(out.ok).toBe(true);
    // Le générateur a reçu l'entrée Anon (nom explicite), le prompt = la scène.
    expect(deps.generate).toHaveBeenCalledTimes(1);
    const input = deps.generate.mock.calls[0][0] as GenerateImageInput;
    expect(input.workflow.name).toBe("Anime");
    expect(input.prompt).toBe("un phare au crépuscule");
    expect(input.projectRoot).toBe("/tmp/proj");
    // Aucun format demandé → PAS de ratio (le workflow Anime n'en déclare pas).
    expect(input.ratio).toBeUndefined();

    // Texte : chemin relatif, workflow, dimensions RÉELLES, durée, seed.
    expect(out.text).toContain("assets/images/aquarelle-20261216-231500.png");
    expect(out.text).toContain("Workflow: Aquarelle");
    expect(out.text).toContain("1024x768");
    expect(out.text).toContain("42 s");
    expect(out.text).toContain("seed 918273645");
    expect(out.text).toContain("displayed in the chat thread");
    // Court : le prompt reste économe.
    expect(out.text.length).toBeLessThan(400);
    // La référence pour le fil : URL d'aperçu du fichier du projet.
    expect(out.image?.url).toBe(
      "/api/preview/proj-1/assets/images/aquarelle-20261216-231500.png",
    );
    expect(out.image?.name).toBe("aquarelle-20261216-231500.png");
    expect(out.image?.width).toBe(1024);
  });

  it("sélectionne par PROXIMITÉ des mots-clés de la scène (pas de nom fourni)", async () => {
    const deps = makeDeps({ generate: vi.fn(async () => produced({ workflowName: "Anime", workflowId: "wf-anime" })) });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "une héroïne de manga japonais" },
      deps as any,
    );
    expect(out.ok).toBe(true);
    const input = (deps.generate as any).mock.calls[0][0] as GenerateImageInput;
    expect(input.workflow.name).toBe("Anime");
    expect(out.text).toContain("(closest match)");
  });

  it("applique le RATIO DU WORKFLOW quand `format` est absent, et le format explicite sinon", async () => {
    const deps = makeDeps();
    await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "une forêt brumeuse" },
      deps,
    );
    expect((deps.generate.mock.calls[0][0] as GenerateImageInput).ratio).toBe("16:9");

    const deps2 = makeDeps();
    await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "une forêt brumeuse", format: "9:16" },
      deps2,
    );
    expect((deps2.generate.mock.calls[0][0] as GenerateImageInput).ratio).toBe("9:16");
  });

  it("propage l'AbortSignal au générateur", async () => {
    const deps = makeDeps();
    const controller = new AbortController();
    await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x", signal: controller.signal },
      deps,
    );
    expect((deps.generate.mock.calls[0][0] as GenerateImageInput).signal).toBe(controller.signal);
  });

  it("n'invente JAMAIS de dimensions : absentes ⇒ « unknown size »", async () => {
    const deps = makeDeps({
      generate: vi.fn(async () => produced({ width: undefined, height: undefined, seed: undefined })),
    });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x" },
      deps as any,
    );
    expect(out.ok).toBe(true);
    expect(out.text).toContain("Size: unknown size");
    expect(out.text).not.toContain("seed");
    expect(out.image?.width).toBeUndefined();
  });
});

describe("generer_image — refus de sélection : erreur + LISTE des workflows", () => {
  it("nom de workflow inconnu ⇒ refus explicite + liste, AUCUN appel au générateur", async () => {
    const deps = makeDeps();
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x", workflow: "Introuvable" },
      deps,
    );
    expect(out.ok).toBe(false);
    expect(deps.generate).not.toHaveBeenCalled();
    expect(out.text).toContain("IMAGES_WORKFLOW_EXPLICIT_NOT_FOUND");
    // La liste permet au modèle de corriger seul.
    expect(out.text).toContain("- Aquarelle (default)");
    expect(out.text).toContain("- Anime");
    expect(out.text).toContain("workflow");
  });

  it("aucune correspondance ET aucun défaut ⇒ `no-default` + liste (jamais un choix au hasard)", async () => {
    const deps = makeDeps({
      candidates: () => CANDIDATES.map((c) => ({ ...c, isDefault: false })),
    });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "zzz qqq" },
      deps,
    );
    expect(out.ok).toBe(false);
    expect(deps.generate).not.toHaveBeenCalled();
    expect(out.text).toContain("IMAGES_WORKFLOW_NO_DEFAULT");
    expect(out.text).toContain("- Aquarelle");
  });

  it("projet SANS workflow ⇒ `none`, sans liste vide", async () => {
    const deps = makeDeps({ candidates: () => [] });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x" },
      deps,
    );
    expect(out.ok).toBe(false);
    expect(out.text).toContain("IMAGES_WORKFLOW_NONE");
    expect(out.text).toContain("Settings → Images");
    expect(out.image).toBeUndefined();
  });

  it("un workflow choisi mais disparu avant génération ⇒ refus (jamais de génération à vide)", async () => {
    const deps = makeDeps({ workflow: () => null });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x", workflow: "Anime" },
      deps,
    );
    expect(out.ok).toBe(false);
    expect(deps.generate).not.toHaveBeenCalled();
  });
});

describe("generer_image — échec de génération : texte court, sans secret ni URL interne", () => {
  it("rend le code stable et MASQUE la clé d'API et l'URL du serveur", async () => {
    const secret = "comfy_secret_ABCDEF";
    const error = Object.assign(
      new Error(
        `ComfyUI server is unreachable at http://10.0.0.7:8188: connect ECONNREFUSED (key ${secret})`,
      ),
      { code: "IMAGES_COMFY_UNREACHABLE" },
    );
    const deps = makeDeps({
      generate: vi.fn(async () => {
        throw error;
      }),
      secrets: [secret],
    });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x" },
      deps as any,
    );
    expect(out.ok).toBe(false);
    expect(out.image).toBeUndefined();
    expect(out.text).toContain("IMAGES_COMFY_UNREACHABLE");
    expect(out.text).toContain("Image not generated");
    expect(out.text).not.toContain(secret);
    expect(out.text).not.toContain("http://10.0.0.7:8188");
    expect(out.text).not.toContain("at /"); // pas de pile d'appel
    expect(out.text).not.toMatch(/\n\s+at /);
  });

  it("une erreur sans code reste lisible (jamais « undefined »)", async () => {
    const deps = makeDeps({
      generate: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x" },
      deps as any,
    );
    expect(out.ok).toBe(false);
    expect(out.text).toBe("Image not generated: boom");
  });
});

// ── LOT 6 : attente légitime déclarée au détecteur de silence ───────────────

describe("generer_image — attente légitime (lot 6, détecteur de silence)", () => {
  it("déclare l'attente PENDANT la génération et la LIBÈRE après (succès)", async () => {
    resetStreamWaitRegistryForTests();
    let duringCall = "none";
    const deps = makeDeps({
      generate: vi.fn(async () => {
        duringCall = streamWaitState("proj-1");
        return produced();
      }),
    });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "un phare" },
      deps as any,
    );
    expect(out.ok).toBe(true);
    expect(duringCall).toBe("active");
    expect(streamWaitState("proj-1")).toBe("none");
    resetStreamWaitRegistryForTests();
  });

  it("LIBÈRE l'attente même quand la génération ÉCHOUE", async () => {
    resetStreamWaitRegistryForTests();
    let duringCall = "none";
    const deps = makeDeps({
      generate: vi.fn(async () => {
        duringCall = streamWaitState("proj-1");
        throw Object.assign(new Error("boom"), { code: "IMAGES_COMFY_UNREACHABLE" });
      }),
    });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "un phare" },
      deps as any,
    );
    expect(out.ok).toBe(false);
    expect(duringCall).toBe("active");
    expect(streamWaitState("proj-1")).toBe("none");
    resetStreamWaitRegistryForTests();
  });

  it("ne déclare RIEN quand la sélection refuse (aucun appel au générateur)", async () => {
    resetStreamWaitRegistryForTests();
    const deps = makeDeps({ candidates: () => [] });
    const out = await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "x" },
      deps as any,
    );
    expect(out.ok).toBe(false);
    expect(streamWaitState("proj-1")).toBe("none");
    resetStreamWaitRegistryForTests();
  });

  it("le PLAFOND vient de waitCeilingMs (config images) : expirée, l'attente ne protège plus", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T10:00:00.000Z"));
    resetStreamWaitRegistryForTests();
    let duringCall = "none";
    let afterCall = "none";
    const deps = makeDeps({
      waitCeilingMs: () => 300_000,
      generate: vi.fn(async () => {
        duringCall = streamWaitState("proj-1");
        vi.advanceTimersByTime(300_001); // la génération dépasse le plafond
        afterCall = streamWaitState("proj-1");
        return produced();
      }),
    });
    await runGenererImage(
      { projectId: "proj-1", projectRoot: "/tmp/proj", scene: "un phare" },
      deps as any,
    );
    expect(duringCall).toBe("active");
    expect(afterCall).toBe("expired");
    // L'appel suivant libère l'entrée (idempotent) : plus rien ne traîne.
    expect(streamWaitState("proj-1")).toBe("none");
    resetStreamWaitRegistryForTests();
    vi.useRealTimers();
  });
});

// ── consulter_workflow ──────────────────────────────────────────────────────

describe("consulter_workflow", () => {
  it("sans nom : la LISTE (nom + description), SANS les consignes", () => {
    const out = runConsulterWorkflow({ projectId: "proj-1" }, {
      candidates: () => CANDIDATES,
      summaries: () => SUMMARIES,
      workflow: (_p, id) => entryOf(id),
    });
    expect(out.ok).toBe(true);
    expect(out.text).toContain("- Aquarelle (default) — peinture douce à l'aquarelle");
    expect(out.text).toContain("- Anime — style manga japonais");
    // Les consignes ne partent PAS dans la liste (servies à la demande).
    expect(out.text).not.toContain("palette");
  });

  it("avec un nom : nom, description, CONSIGNES, format et « par défaut »", () => {
    const out = runConsulterWorkflow({ projectId: "proj-1", workflow: "Aquarelle" }, {
      candidates: () => CANDIDATES,
      summaries: () => SUMMARIES,
      workflow: (_p, id) => entryOf(id),
    });
    expect(out.ok).toBe(true);
    expect(out.text).toContain("Workflow: Aquarelle");
    expect(out.text).toContain("Description: peinture douce à l'aquarelle");
    expect(out.text).toContain("Default: yes");
    expect(out.text).toContain("Format: 16:9");
    expect(out.text).toContain("Écris une scène courte, mentionne la palette et l'éclairage.");
    expect(out.text).toContain('generer_image with workflow "Aquarelle"');
  });

  it("ne rend JAMAIS le GRAPHE ComfyUI", () => {
    const out = runConsulterWorkflow({ projectId: "proj-1", workflow: "Anime" }, {
      candidates: () => CANDIDATES,
      summaries: () => SUMMARIES,
      workflow: (_p, id) => entryOf(id),
    });
    expect(out.ok).toBe(true);
    expect(out.text).not.toContain("class_type");
    expect(out.text).not.toContain("SECRET_GRAPH_NODE");
    expect(out.text).not.toContain("PIWEB_OUTPUT");
  });

  it("workflow sans consignes ni ratio : le dit explicitement", () => {
    const out = runConsulterWorkflow({ projectId: "proj-1", workflow: "Anime" }, {
      candidates: () => CANDIDATES,
      summaries: () => SUMMARIES,
      workflow: (_p, id) => entryOf(id),
    });
    expect(out.text).toContain("Default: no");
    expect(out.text).toContain("Format: not fixed");
    expect(out.text).toContain("Instructions: none");
  });

  it("nom inconnu : refus + liste des workflows", () => {
    const out = runConsulterWorkflow({ projectId: "proj-1", workflow: "Inexistant" }, {
      candidates: () => CANDIDATES,
      summaries: () => SUMMARIES,
      workflow: (_p, id) => entryOf(id),
    });
    expect(out.ok).toBe(false);
    expect(out.text).toContain("IMAGES_WORKFLOW_EXPLICIT_NOT_FOUND");
    expect(out.text).toContain("- Aquarelle (default)");
  });

  it("projet sans workflow : message actionnable", () => {
    const out = runConsulterWorkflow({ projectId: "proj-1" }, { candidates: () => [] });
    expect(out.ok).toBe(true);
    expect(out.text).toContain("No image workflow");
  });

  it("une erreur du store rend un texte court (pas de pile)", () => {
    const out = runConsulterWorkflow({ projectId: "proj-1" }, {
      candidates: () => {
        throw Object.assign(new Error("disk exploded"), { code: "IMAGES_WORKFLOWS_STORAGE_CORRUPT" });
      },
    });
    expect(out.ok).toBe(false);
    expect(out.text).toContain("IMAGES_WORKFLOWS_STORAGE_CORRUPT");
    expect(out.text).toContain("disk exploded");
  });
});

// ── Aides pures ─────────────────────────────────────────────────────────────

describe("aides — durée lisible et masquage des secrets", () => {
  it("readableDuration : ms / s / min", () => {
    expect(readableDuration(500)).toBe("500 ms");
    expect(readableDuration(42_000)).toBe("42 s");
    expect(readableDuration(204_000)).toBe("3.4 min");
    expect(readableDuration(Number.NaN)).toBe("0 ms");
  });

  it("redactSensitive retire les secrets (≥ 4 car.) et les URL de serveur", () => {
    const out = redactSensitive(
      "failed at https://comfy.internal:8188/prompt with key sk-abcdef",
      ["sk-abcdef", "ab"],
    );
    expect(out).not.toContain("sk-abcdef");
    expect(out).not.toContain("comfy.internal");
    expect(out).toContain("[server]");
    expect(out).toContain("[hidden]");
  });
});
