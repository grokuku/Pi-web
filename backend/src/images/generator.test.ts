/**
 * Tests du générateur d'images (backend/src/images/generator.ts).
 *
 * Faux serveur ComfyUI local et éphémère (aucun réseau sortant) + dossier de
 * projet TEMPORAIRE (aucune écriture dans un vrai projet).
 *
 * Couvert : substitution des étiquettes `PIWEB_*` (toutes, optionnelles
 * absentes, seed aléatoire, dimensions par défaut, nœud manquant), le pipeline
 * complet (fichier écrit au bon endroit, nom nettoyé, chemin RELATIF au projet,
 * dimensions réelles, durée, seed), les collisions de nom, l'écriture dans un
 * dossier inexistant, le refus de sortir du projet (lexical ET lien symbolique),
 * et chaque erreur avec son `code` et un texte ANGLAIS.
 */

import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_IMAGE_HEIGHT,
  DEFAULT_IMAGE_WIDTH,
  ImagesGeneratorError,
  MAX_IMAGE_SLUG_CHARS,
  applyWorkflowValues,
  generateImage,
  imageFileSlug,
  imageFileTimestamp,
  normalizeGeneratePrompt,
  pngDimensions,
  resolveImageSize,
  saveImageIntoProject,
  type GeneratedImage,
} from "./generator.js";
import { ComfyHttpClient, ImagesComfyError } from "./comfy-client.js";
import type { ImagesWorkflowEntry, WorkflowLabels } from "./workflows.js";
import { fakePng, startFakeComfy, type FakeComfy } from "./fake-comfy.test-util.js";

const servers: FakeComfy[] = [];
const roots: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

async function fake(): Promise<FakeComfy> {
  const server = await startFakeComfy();
  servers.push(server);
  return server;
}

function tempProject(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "piweb-images-"));
  roots.push(dir);
  return dir;
}

/** Texte anglais : aucun caractère accentué (doctrine docs/api-errors.md). */
function expectEnglish(message: string): void {
  expect(message).toMatch(/^[\x20-\x7E]+$/);
}

async function expectErrorCode(promise: Promise<unknown>, code: string): Promise<Error> {
  let caught: unknown;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  expect(caught, "une erreur était attendue").toBeInstanceOf(Error);
  const error = caught as Error & { code?: string };
  expect(error.code).toBe(code);
  expectEnglish(error.message);
  return error;
}

// ── Fixtures ────────────────────────────────────────────────────────────────

const ALL_LABELS: WorkflowLabels = {
  PIWEB_PROMPT: { nodeId: "1", classType: "CLIPTextEncode", field: "text" },
  PIWEB_NEGATIVE: { nodeId: "2", classType: "CLIPTextEncode", field: "text" },
  PIWEB_WIDTH: { nodeId: "3", classType: "EmptyLatentImage", field: "width" },
  PIWEB_HEIGHT: { nodeId: "4", classType: "EmptyLatentImage", field: "height" },
  PIWEB_SEED: { nodeId: "5", classType: "KSampler", field: "seed" },
  PIWEB_MODEL: { nodeId: "6", classType: "CheckpointLoaderSimple", field: "ckpt_name" },
  PIWEB_OUTPUT: { nodeId: "9", classType: "SaveImage" },
};

function graphFixture(): Record<string, unknown> {
  return {
    "1": { class_type: "CLIPTextEncode", inputs: { text: "OLD PROMPT" }, _meta: { title: "PIWEB_PROMPT" } },
    "2": { class_type: "CLIPTextEncode", inputs: { text: "OLD NEG" }, _meta: { title: "PIWEB_NEGATIVE" } },
    "3": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 }, _meta: { title: "PIWEB_WIDTH" } },
    "4": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512 }, _meta: { title: "PIWEB_HEIGHT" } },
    "5": { class_type: "KSampler", inputs: { seed: 1, steps: 20 }, _meta: { title: "PIWEB_SEED" } },
    "6": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sdxl.safetensors" }, _meta: { title: "PIWEB_MODEL" } },
    "9": { class_type: "SaveImage", inputs: { filename_prefix: "PIWEB" }, _meta: { title: "PIWEB_OUTPUT" } },
  };
}

function workflowFixture(overrides: Partial<ImagesWorkflowEntry> = {}): ImagesWorkflowEntry {
  return {
    id: "wf_abc123",
    name: "Logo nuit",
    description: "Logo plat sur fond sombre",
    instructions: "",
    isDefault: true,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    bytes: 100,
    nodes: 7,
    found: Object.keys(ALL_LABELS) as ImagesWorkflowEntry["found"],
    missing: [],
    workflow: graphFixture(),
    labels: ALL_LABELS,
    ...overrides,
  };
}

function configFor(
  url: string,
  overrides: Partial<{ apiKey: string; timeoutMs: number; outputDir: string }> = {},
): { url: string; apiKey: string; timeoutMs: number; outputDir: string } {
  return {
    url,
    apiKey: overrides.apiKey ?? "",
    timeoutMs: overrides.timeoutMs ?? 900_000,
    outputDir: overrides.outputDir ?? "assets/images",
  };
}

const FIXED_TIME = new Date(2026, 11, 16, 21, 30, 5).getTime(); // 20261216-213005 (heure locale)
const FIXED_STAMP = imageFileTimestamp(FIXED_TIME);

function historyEntry(promptId = "prompt-1", nodeId = "9"): Record<string, unknown> {
  return {
    [promptId]: {
      outputs: {
        [nodeId]: { images: [{ filename: "out.png", subfolder: "", type: "output" }] },
      },
      status: { status_str: "success" },
    },
  };
}

/** Extrait le graphe réellement envoyé à `POST /prompt`. */
function submittedGraph(server: FakeComfy): Record<string, any> {
  const submit = server.requests.find((r) => r.method === "POST" && r.url === "/prompt");
  expect(submit, "POST /prompt attendu").toBeDefined();
  return JSON.parse(submit?.body ?? "{}").prompt as Record<string, any>;
}

// ── Substitution des étiquettes ─────────────────────────────────────────────

describe("applyWorkflowValues — substitution des étiquettes", () => {
  it("écrit TOUTES les étiquettes dans le champ d'accueil de leur nœud, sans muter l'original", () => {
    const original = graphFixture();
    const snapshot = JSON.stringify(original);
    const { workflow, injected } = applyWorkflowValues(original, ALL_LABELS, {
      prompt: "un renard",
      negative: "flou",
      width: 1024,
      height: 768,
      seed: 42,
      model: "flux.safetensors",
    });

    const written = workflow as Record<string, any>;
    expect(written["1"].inputs.text).toBe("un renard");
    expect(written["2"].inputs.text).toBe("flou");
    expect(written["3"].inputs.width).toBe(1024);
    // Le nœud « hauteur » garde SA valeur de largeur : seul le champ visé est écrit.
    expect(written["4"].inputs.height).toBe(768);
    expect(written["4"].inputs.width).toBe(512);
    expect(written["5"].inputs.seed).toBe(42);
    expect(written["6"].inputs.ckpt_name).toBe("flux.safetensors");
    expect(injected.map((item) => item.label)).toEqual([
      "PIWEB_PROMPT",
      "PIWEB_NEGATIVE",
      "PIWEB_WIDTH",
      "PIWEB_HEIGHT",
      "PIWEB_SEED",
      "PIWEB_MODEL",
    ]);
    expect(injected[0]).toEqual({ label: "PIWEB_PROMPT", nodeId: "1", field: "text", value: "un renard" });
    // Le graphe d'origine est INTACT (copie).
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it("les étiquettes optionnelles ABSENTES n'écrivent rien (valeur ignorée)", () => {
    const labels: WorkflowLabels = {
      PIWEB_PROMPT: { nodeId: "1", classType: "CLIPTextEncode", field: "text" },
      PIWEB_OUTPUT: { nodeId: "9", classType: "SaveImage" },
    };
    const { workflow, injected } = applyWorkflowValues(graphFixture(), labels, {
      prompt: "un renard",
      negative: "flou",
      width: 1024,
      height: 768,
      seed: 42,
      model: "flux.safetensors",
    });
    const written = workflow as Record<string, any>;
    expect(injected.map((item) => item.label)).toEqual(["PIWEB_PROMPT"]);
    expect(written["1"].inputs.text).toBe("un renard");
    expect(written["2"].inputs.text).toBe("OLD NEG");
    expect(written["3"].inputs.width).toBe(512);
    expect(written["5"].inputs.seed).toBe(1);
    expect(written["6"].inputs.ckpt_name).toBe("sdxl.safetensors");
  });

  it("un nœud absent du graphe est un REFUS explicite (IMAGES_WORKFLOW_NODE_MISSING)", () => {
    const labels: WorkflowLabels = {
      PIWEB_PROMPT: { nodeId: "404", classType: "CLIPTextEncode", field: "text" },
      PIWEB_OUTPUT: { nodeId: "9", classType: "SaveImage" },
    };
    let caught: unknown;
    try {
      applyWorkflowValues(graphFixture(), labels, { prompt: "x" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImagesGeneratorError);
    expect((caught as ImagesGeneratorError).code).toBe("IMAGES_WORKFLOW_NODE_MISSING");
    expect((caught as ImagesGeneratorError).message).toContain("PIWEB_PROMPT");
    expectEnglish((caught as ImagesGeneratorError).message);
  });

  it("une étiquette qui ne désigne aucun champ à écrire est refusée", () => {
    const labels: WorkflowLabels = { PIWEB_PROMPT: { nodeId: "1", classType: "CLIPTextEncode" } };
    expect(() => applyWorkflowValues(graphFixture(), labels, { prompt: "x" })).toThrow(
      ImagesGeneratorError,
    );
  });
});

// ── Paramètres ──────────────────────────────────────────────────────────────

describe("paramètres — dimensions, ratio, prompt, nom de fichier", () => {
  it("dimensions par défaut : 1024×1024", () => {
    expect(resolveImageSize({})).toEqual({ width: DEFAULT_IMAGE_WIDTH, height: DEFAULT_IMAGE_HEIGHT });
    expect(DEFAULT_IMAGE_WIDTH).toBe(1024);
    expect(DEFAULT_IMAGE_HEIGHT).toBe(1024);
  });

  it("dimensions fournies et bornées", () => {
    expect(resolveImageSize({ width: 768, height: 512 })).toEqual({ width: 768, height: 512 });
    expect(() => resolveImageSize({ width: 10 })).toThrow(ImagesGeneratorError);
    expect(() => resolveImageSize({ width: 999_999 })).toThrow(ImagesGeneratorError);
    expect(() => resolveImageSize({ height: 12.5 })).toThrow(ImagesGeneratorError);
  });

  it("un ratio demandé prime sur le couple, à budget de pixels constant (16:9 → 1360×768)", () => {
    expect(resolveImageSize({ ratio: "16:9" })).toEqual({ width: 1360, height: 768 });
    expect(resolveImageSize({ ratio: "9:16" })).toEqual({ width: 768, height: 1360 });
    expect(resolveImageSize({ ratio: "1:1" })).toEqual({ width: 1024, height: 1024 });
  });

  it("un ratio illisible est REFUSÉ (jamais un carré silencieux)", () => {
    expect(() => resolveImageSize({ ratio: "paysage" })).toThrow(ImagesGeneratorError);
    expect(() => resolveImageSize({ ratio: "1:0" })).toThrow(ImagesGeneratorError);
    expect(() => resolveImageSize({ ratio: "1:1000" })).toThrow(ImagesGeneratorError);
    try {
      resolveImageSize({ ratio: "paysage" });
    } catch (e) {
      expect((e as ImagesGeneratorError).code).toBe("IMAGES_RATIO_INVALID");
      expectEnglish((e as ImagesGeneratorError).message);
    }
  });

  it("prompt vide ou trop long : refus explicite", () => {
    try {
      normalizeGeneratePrompt("   ");
    } catch (e) {
      expect((e as ImagesGeneratorError).code).toBe("IMAGES_PROMPT_REQUIRED");
      expectEnglish((e as ImagesGeneratorError).message);
    }
    try {
      normalizeGeneratePrompt("x".repeat(4_001));
    } catch (e) {
      expect((e as ImagesGeneratorError).code).toBe("IMAGES_PROMPT_TOO_LONG");
      expectEnglish((e as ImagesGeneratorError).message);
    }
    expect(normalizeGeneratePrompt("  un chat  ")).toBe("un chat");
  });

  it("nom de fichier : nettoyé, borné, jamais de traversée", () => {
    expect(imageFileSlug("Logo — Aplat / Nuit 42!")).toBe("logo-aplat-nuit-42");
    expect(imageFileSlug("../../etc/passwd")).toBe("etc-passwd");
    expect(imageFileSlug("???")).toBe("image");
    expect(imageFileSlug("")).toBe("image");
    const long = imageFileSlug("a".repeat(200));
    expect(long.length).toBeLessThanOrEqual(MAX_IMAGE_SLUG_CHARS);
    expect(long).toBe("a".repeat(MAX_IMAGE_SLUG_CHARS));
    expect(imageFileSlug("Été à Noël")).toBe("ete-a-noel");
    expect(imageFileTimestamp(FIXED_TIME)).toBe("20261216-213005");
  });

  it("pngDimensions lit l'en-tête IHDR, et refuse tout le reste", () => {
    expect(pngDimensions(fakePng(64, 32))).toEqual({ width: 64, height: 32 });
    expect(pngDimensions(Buffer.from("pas un png"))).toBeUndefined();
  });
});

// ── Écriture dans le projet ─────────────────────────────────────────────────

describe("saveImageIntoProject — écriture DANS le projet", () => {
  it("crée le dossier manquant et rend un chemin RELATIF au projet", () => {
    const root = tempProject();
    const bytes = fakePng(64, 32);
    const saved = saveImageIntoProject(root, "assets/images", "logo-20261216-213005", bytes);

    expect(saved.relativePath).toBe("assets/images/logo-20261216-213005.png");
    expect(path.isAbsolute(saved.relativePath)).toBe(false);
    expect(saved.relativePath.includes("..")).toBe(false);
    expect(path.join(root, saved.relativePath)).toBe(saved.absolutePath);
    expect(readFileSync(saved.absolutePath).equals(bytes)).toBe(true);
  });

  it("évite les collisions de nom (suffixe -2, -3…) sans jamais écraser", () => {
    const root = tempProject();
    const first = saveImageIntoProject(root, "assets/images", "meme-nom", fakePng(8, 4));
    const second = saveImageIntoProject(root, "assets/images", "meme-nom", fakePng(8, 4));
    const third = saveImageIntoProject(root, "assets/images", "meme-nom", fakePng(8, 4));
    expect(first.relativePath).toBe("assets/images/meme-nom.png");
    expect(second.relativePath).toBe("assets/images/meme-nom-2.png");
    expect(third.relativePath).toBe("assets/images/meme-nom-3.png");
  });

  it("refuse un dossier de sortie qui sort du projet (.., absolu)", async () => {
    const root = tempProject();
    await expectErrorCode(
      Promise.resolve().then(() => saveImageIntoProject(root, "../ailleurs", "x", fakePng())),
      "IMAGES_OUTPUT_DIR_INVALID",
    );
    await expectErrorCode(
      Promise.resolve().then(() => saveImageIntoProject(root, "/tmp/ailleurs", "x", fakePng())),
      "IMAGES_OUTPUT_DIR_INVALID",
    );
  });

  it("refuse un dossier de sortie qui pointe HORS du projet par un lien symbolique", async () => {
    const root = tempProject();
    const outside = tempProject();
    mkdirSync(path.join(root, "assets"), { recursive: true });
    symlinkSync(outside, path.join(root, "assets", "images"));
    await expectErrorCode(
      Promise.resolve().then(() => saveImageIntoProject(root, "assets/images", "x", fakePng())),
      "IMAGES_IMAGE_PATH_ESCAPE",
    );
    // Rien n'a été écrit côté hors-projet.
    expect(existsSync(path.join(outside, "x.png"))).toBe(false);
  });

  it("refuse une racine de projet inexistante", async () => {
    await expectErrorCode(
      Promise.resolve().then(() =>
        saveImageIntoProject(path.join(tmpdir(), "piweb-images-absent-xyz"), "assets/images", "x", fakePng()),
      ),
      "IMAGES_PROJECT_ROOT_INVALID",
    );
  });
});

// ── Pipeline complet ────────────────────────────────────────────────────────

describe("generateImage — pipeline complet", () => {
  it("substitue, soumet, suit, télécharge et écrit le PNG dans le projet", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: {} }, { status: 200, body: historyEntry() }];
    server.viewResponse = { status: 200, body: fakePng(64, 32), contentType: "image/png" };

    const phases: string[] = [];
    const result = await generateImage(
      {
        projectId: "p1",
        projectRoot: root,
        workflow: workflowFixture(),
        prompt: "  un renard dans la neige  ",
        negativePrompt: "flou",
        seed: 42,
        model: "flux.safetensors",
        onProgress: (progress) => phases.push(progress.phase),
      },
      {
        config: () => configFor(server.url),
        now: () => FIXED_TIME,
        pollIntervalMs: 10,
      },
    );

    // Le graphe envoyé porte les VALEURS substituées.
    const graph = submittedGraph(server);
    expect(graph["1"].inputs.text).toBe("un renard dans la neige");
    expect(graph["2"].inputs.text).toBe("flou");
    expect(graph["3"].inputs.width).toBe(1024);
    expect(graph["4"].inputs.height).toBe(1024);
    expect(graph["5"].inputs.seed).toBe(42);
    expect(graph["6"].inputs.ckpt_name).toBe("flux.safetensors");

    // Le fichier est écrit dans le projet, au bon nom, et le chemin est RELATIF.
    expect(result.path).toBe(`assets/images/logo-nuit-${FIXED_STAMP}.png`);
    expect(path.isAbsolute(result.path)).toBe(false);
    const onDisk = path.join(root, result.path);
    expect(readFileSync(onDisk).equals(fakePng(64, 32))).toBe(true);

    expect(result).toMatchObject({
      width: 64,
      height: 32,
      bytes: 28,
      mimeType: "image/png",
      workflowId: "wf_abc123",
      workflowName: "Logo nuit",
      durationMs: 0,
      promptId: "prompt-1",
      seed: 42,
      labels: ["PIWEB_PROMPT", "PIWEB_NEGATIVE", "PIWEB_WIDTH", "PIWEB_HEIGHT", "PIWEB_SEED", "PIWEB_MODEL"],
    });
    expect(phases).toContain("submitting");
    expect(phases).toContain("waiting");
    expect(phases).toContain("downloading");
    expect(phases).toContain("saving");
  });

  it("seed ALÉATOIRE quand aucune n'est fournie (injectée dans PIWEB_SEED)", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: historyEntry() }];

    const result = await generateImage(
      { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
      {
        config: () => configFor(server.url),
        now: () => FIXED_TIME,
        pollIntervalMs: 10,
        seed: () => 987_654_321,
      },
    );
    expect(submittedGraph(server)["5"].inputs.seed).toBe(987_654_321);
    expect(result.seed).toBe(987_654_321);
  });

  it("dimensions par défaut 1024×1024 quand rien n'est fourni ; un ratio les remplace", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: historyEntry() }];
    await generateImage(
      { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
      { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
    );
    let graph = submittedGraph(server);
    expect(graph["3"].inputs.width).toBe(1024);
    expect(graph["4"].inputs.height).toBe(1024);

    server.requests.length = 0;
    await generateImage(
      { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard", ratio: "16:9" },
      { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
    );
    graph = submittedGraph(server);
    expect(graph["3"].inputs.width).toBe(1360);
    expect(graph["4"].inputs.height).toBe(768);
  });

  it("sans étiquette PIWEB_SEED, la graine n'est pas écrite ni annoncée", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: historyEntry() }];
    const labels: WorkflowLabels = {
      PIWEB_PROMPT: ALL_LABELS.PIWEB_PROMPT,
      PIWEB_OUTPUT: ALL_LABELS.PIWEB_OUTPUT,
    };
    const result = await generateImage(
      {
        projectId: "p1",
        projectRoot: root,
        workflow: workflowFixture({ labels }),
        prompt: "un renard",
      },
      {
        config: () => configFor(server.url),
        now: () => FIXED_TIME,
        pollIntervalMs: 10,
        seed: () => 777,
      },
    );
    expect(submittedGraph(server)["5"].inputs.seed).toBe(1);
    expect(result.seed).toBeUndefined();
    expect(result.labels).toEqual(["PIWEB_PROMPT"]);
  });

  it("deux générations au même instant n'écrasent pas : suffixe -2", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: historyEntry() }];
    const run = (): Promise<GeneratedImage> =>
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
      );
    const first = await run();
    const second = await run();
    expect(first.path).toBe(`assets/images/logo-nuit-${FIXED_STAMP}.png`);
    expect(second.path).toBe(`assets/images/logo-nuit-${FIXED_STAMP}-2.png`);
  });

  it("un dossier de sortie personnalisé est respecté", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: historyEntry() }];
    const result = await generateImage(
      { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
      {
        config: () => configFor(server.url, { outputDir: "media/gen" }),
        now: () => FIXED_TIME,
        pollIntervalMs: 10,
      },
    );
    expect(result.path).toBe(`media/gen/logo-nuit-${FIXED_STAMP}.png`);
    expect(existsSync(path.join(root, result.path))).toBe(true);
  });

  it("envoie la clé configurée en Authorization: Bearer sur toutes les requêtes", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: historyEntry() }];
    await generateImage(
      { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
      {
        config: () => configFor(server.url, { apiKey: "sk-cle-cle" }),
        now: () => FIXED_TIME,
        pollIntervalMs: 10,
      },
    );
    expect(server.requests.length).toBeGreaterThanOrEqual(3);
    for (const request of server.requests) {
      expect(request.headers.authorization, request.url).toBe("Bearer sk-cle-cle");
    }
  });
});

// ── Échecs du pipeline ──────────────────────────────────────────────────────

describe("generateImage — échecs explicites (code + texte anglais)", () => {
  it("graphe refusé par ComfyUI (HTTP 400) → IMAGES_COMFY_PROMPT_REJECTED", async () => {
    const server = await fake();
    const root = tempProject();
    server.submitResponse = {
      status: 400,
      body: JSON.stringify({ error: "invalid", node_errors: { "5": { class_type: "KSampler" } } }),
    };
    const error = await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_COMFY_PROMPT_REJECTED",
    );
    expect(error).toBeInstanceOf(ImagesComfyError);
    expect(error.message).toContain("5 (KSampler)");
    expect(existsSync(path.join(root, "assets"))).toBe(false);
  });

  it("exécution en erreur côté ComfyUI → IMAGES_COMFY_EXECUTION_FAILED", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [
      {
        status: 200,
        body: {
          "prompt-1": {
            outputs: {},
            status: { status_str: "error", messages: [["execution_error", { node_id: "5" }]] },
          },
        },
      },
    ];
    await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_COMFY_EXECUTION_FAILED",
    );
  });

  it("le nœud PIWEB_OUTPUT n'a produit aucune image → IMAGES_COMFY_NO_IMAGE (aucun repli)", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [
      {
        status: 200,
        body: {
          "prompt-1": {
            // Un AUTRE nœud a produit une image : elle n'est PAS prise.
            outputs: { "3": { images: [{ filename: "autre.png", subfolder: "", type: "output" }] } },
            status: { status_str: "success" },
          },
        },
      },
    ];
    const error = await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_COMFY_NO_IMAGE",
    );
    expect(error.message).toContain("PIWEB_OUTPUT");
    expect(server.requests.some((r) => r.url.startsWith("/view"))).toBe(false);
  });

  it("le travail disparaît de la file sans résultat → IMAGES_COMFY_JOB_LOST", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: {} }];
    server.queueResponse = {
      status: 200,
      body: JSON.stringify({ queue_running: [], queue_pending: [] }),
    };
    const error = await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(server.url), pollIntervalMs: 10, jobGraceMs: 30 },
      ),
      "IMAGES_COMFY_JOB_LOST",
    );
    expect(error.message).toContain("DISAPPEARED");
  });

  it("plafond de génération (config.timeoutMs) → IMAGES_COMFY_GENERATION_TIMEOUT", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: {} }];
    // Le plafond de la connexion vient de `config.timeoutMs` (plancher 1 s).
    await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(server.url, { timeoutMs: 1_000 }), pollIntervalMs: 20 },
      ),
      "IMAGES_COMFY_GENERATION_TIMEOUT",
    );
  });

  it("GET /queue inexploitable → repli sur /history seul, la génération aboutit", async () => {
    const server = await fake();
    const root = tempProject();
    server.queueResponse = { status: 500, body: '{"error":"nope"}' };
    server.historyResponses = [
      { status: 200, body: {} },
      { status: 200, body: {} },
      { status: 200, body: historyEntry() },
    ];
    const result = await generateImage(
      { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
      { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
    );
    expect(result.path).toBe(`assets/images/logo-nuit-${FIXED_STAMP}.png`);
    // /queue n'est demandé qu'UNE fois (puis abandonné).
    expect(server.requests.filter((r) => r.url === "/queue").length).toBe(1);
  });

  it("serveur éteint → IMAGES_COMFY_UNREACHABLE, aucun fichier écrit", async () => {
    const server = await fake();
    const url = server.url;
    await server.close();
    servers.pop();
    const root = tempProject();
    await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(url), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_COMFY_UNREACHABLE",
    );
    expect(existsSync(path.join(root, "assets"))).toBe(false);
  });

  it("réponse du nœud de sortie non-image → IMAGES_COMFY_NOT_IMAGE", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: historyEntry() }];
    server.viewResponse = { status: 200, body: "<html/>", contentType: "text/html" };
    await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_COMFY_NOT_IMAGE",
    );
  });

  it("workflow sans étiquette PIWEB_OUTPUT → IMAGES_WORKFLOW_LABEL_MISSING", async () => {
    const root = tempProject();
    const labels: WorkflowLabels = { PIWEB_PROMPT: ALL_LABELS.PIWEB_PROMPT };
    await expectErrorCode(
      generateImage(
        {
          projectId: "p1",
          projectRoot: root,
          workflow: workflowFixture({ labels }),
          prompt: "un renard",
        },
        { config: () => configFor("http://127.0.0.1:9"), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_WORKFLOW_LABEL_MISSING",
    );
  });

  it("URL bloquée par la garde anti-SSRF → IMAGES_COMFY_URL_BLOCKED (aucun appel)", async () => {
    const root = tempProject();
    await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        { config: () => configFor("http://169.254.169.254:8188"), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_COMFY_URL_BLOCKED",
    );
  });

  it("prompt vide → IMAGES_PROMPT_REQUIRED avant tout appel réseau", async () => {
    const root = tempProject();
    const server = await fake();
    await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "   " },
        { config: () => configFor(server.url), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_PROMPT_REQUIRED",
    );
    expect(server.requests.length).toBe(0);
  });

  it("seed invalide → IMAGES_SEED_INVALID", async () => {
    const root = tempProject();
    await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard", seed: -3 },
        { config: () => configFor("http://127.0.0.1:9"), now: () => FIXED_TIME, pollIntervalMs: 10 },
      ),
      "IMAGES_SEED_INVALID",
    );
  });

  it("échecs passagers de surveillance : l'erreur réelle remonte après 3 échecs CONSÉCUTIFS", async () => {
    const server = await fake();
    const root = tempProject();
    server.historyResponses = [{ status: 200, body: {} }];
    let historyCalls = 0;
    const failingClient = new ComfyHttpClient({
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/history/")) {
          historyCalls += 1;
          const error = new Error("connect ECONNREFUSED") as Error & { code?: string };
          error.code = "ECONNREFUSED";
          throw error;
        }
        return fetch(input, init);
      },
    });
    const error = await expectErrorCode(
      generateImage(
        { projectId: "p1", projectRoot: root, workflow: workflowFixture(), prompt: "un renard" },
        {
          client: failingClient,
          config: () => configFor(server.url),
          pollIntervalMs: 10,
        },
      ),
      "IMAGES_COMFY_UNREACHABLE",
    );
    expect(error).toBeInstanceOf(ImagesComfyError);
    expect(historyCalls).toBe(3);
  });
});
