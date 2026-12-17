/**
 * Tests de la couche HTTP du serveur ComfyUI (backend/src/images/comfy-client.ts).
 *
 * Un FAUX SERVEUR HTTP local et éphémère (aucun réseau sortant, aucun ComfyUI
 * réel) sert les quatre routes du protocole : `POST /prompt`,
 * `GET /history/{id}`, `GET /queue`, `GET /view`.
 *
 * Couvert : succès complet, HTTP 500, HTTP 400 avec `node_errors`, délai
 * dépassé, réponse qui n'est pas une image, serveur éteint, garde anti-SSRF,
 * clé envoyée en `Authorization: Bearer` (et JAMAIS dans une erreur), plafond
 * d'octets, annulation, et le message ANGLAIS + `code` de chaque erreur.
 */

import { describe, expect, it, afterEach } from "vitest";
import {
  ComfyHttpClient,
  ImagesComfyError,
  describeNodeErrors,
  findImageRefForNode,
  parseHistoryEntry,
  promptIdsOfQueue,
  resolveComfyConnection,
  serverErrorMessage,
  type ComfyConnection,
} from "./comfy-client.js";
import { fakePng, startFakeComfy, type FakeComfy } from "./fake-comfy.test-util.js";

const started: FakeComfy[] = [];
afterEach(async () => {
  while (started.length > 0) await started.pop()?.close();
});

async function fake(): Promise<FakeComfy> {
  const server = await startFakeComfy();
  started.push(server);
  return server;
}

function configFor(
  url: string,
  opts: { apiKey?: string; timeoutMs?: number } = {},
): { url: string; apiKey: string; timeoutMs: number; outputDir: string } {
  return {
    url,
    apiKey: opts.apiKey ?? "",
    timeoutMs: opts.timeoutMs ?? 900_000,
    outputDir: "assets/images",
  };
}

async function connectionFor(
  url: string,
  opts: { apiKey?: string; timeoutMs?: number } = {},
): Promise<ComfyConnection> {
  return resolveComfyConnection(configFor(url, opts));
}

/** Texte anglais : aucun caractère accentué (doctrine docs/api-errors.md). */
function expectEnglish(message: string): void {
  expect(message).toMatch(/^[\x20-\x7E]+$/);
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<ImagesComfyError> {
  let caught: unknown;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  expect(caught, "une erreur était attendue").toBeInstanceOf(ImagesComfyError);
  const error = caught as ImagesComfyError;
  expect(error.code).toBe(code);
  expectEnglish(error.message);
  return error;
}

// ── resolveComfyConnection (anti-SSRF) ──────────────────────────────────────

describe("resolveComfyConnection — garde anti-SSRF", () => {
  it("refuse une configuration sans URL (IMAGES_COMFY_NOT_CONFIGURED)", async () => {
    await expectCode(resolveComfyConnection(configFor("   ")), "IMAGES_COMFY_NOT_CONFIGURED");
  });

  it("refuse une URL inexploitable (IMAGES_COMFY_URL_INVALID)", async () => {
    await expectCode(resolveComfyConnection(configFor("not a url")), "IMAGES_COMFY_URL_INVALID");
    await expectCode(resolveComfyConnection(configFor("ftp://127.0.0.1:8188")), "IMAGES_COMFY_URL_INVALID");
  });

  it("refuse une adresse lien-local (169.254.169.254) — IMAGES_COMFY_URL_BLOCKED", async () => {
    const error = await expectCode(
      resolveComfyConnection(configFor("http://169.254.169.254:8188")),
      "IMAGES_COMFY_URL_BLOCKED",
    );
    expect(error.message).toContain("link-local");
  });

  it("accepte une adresse loopback et normalise l'URL (sans slash final)", async () => {
    const connection = await connectionFor("http://127.0.0.1:8188/", { timeoutMs: 12_345 });
    expect(connection.baseUrl).toBe("http://127.0.0.1:8188");
    expect(connection.generationTimeoutMs).toBe(12_345);
  });

  it("conserve la clé dans la connexion (elle ne fuit jamais dans un message)", async () => {
    const connection = await connectionFor("http://127.0.0.1:8188", { apiKey: "sk-secret-123456" });
    expect(connection.apiKey).toBe("sk-secret-123456");
  });
});

// ── Protocole : succès complet ──────────────────────────────────────────────

describe("protocole ComfyUI — succès complet", () => {
  it("POST /prompt → GET /history/{id} → GET /view, sans clé si aucune n'est configurée", async () => {
    const server = await fake();
    server.historyResponses = [{ status: 200, body: {} }];
    server.viewResponse = { status: 200, body: fakePng(64, 32), contentType: "image/png" };

    const connection = await connectionFor(server.url);
    const client = new ComfyHttpClient();
    const graph = { "1": { class_type: "CLIPTextEncode", inputs: { text: "hi" } } };

    const promptId = await client.submitPrompt(connection, graph);
    expect(promptId).toBe("prompt-1");

    const pending = await client.getHistory(connection, promptId);
    expect(pending).toBeNull();

    server.historyResponses = [{ status: 200, body: { "prompt-1": { outputs: {}, status: { status_str: "success" } } } }];
    const entry = await client.getHistory(connection, promptId);
    expect(parseHistoryEntry(entry).statusStr).toBe("success");

    const queue = await client.getQueue(connection);
    expect(queue.running).toEqual(["prompt-1"]);

    const image = await client.getImageView(connection, {
      nodeId: "9",
      filename: "out.png",
      subfolder: "",
      type: "output",
    });
    expect(image.mimeType).toBe("image/png");
    expect(image.bytes.byteLength).toBe(28);
    expect(image.nodeId).toBe("9");

    // Corps du POST /prompt : le graphe sous `prompt` + un client_id Pi-Web.
    const submit = server.requests.find((r) => r.url === "/prompt");
    expect(submit).toBeDefined();
    const parsed = JSON.parse(submit?.body ?? "{}");
    expect(parsed.prompt).toEqual(graph);
    expect(parsed.client_id).toBe("pi-web");
    // Aucune clé configurée ⇒ AUCUN en-tête Authorization.
    expect(submit?.headers.authorization).toBeUndefined();

    // /view : nom de fichier, sous-dossier et type passés en paramètres.
    const view = server.requests.find((r) => r.url.startsWith("/view"));
    expect(view?.url).toContain("filename=out.png");
    expect(view?.url).toContain("type=output");
  });

  it("envoie la clé en Authorization: Bearer — sur les quatre routes, jamais dans une erreur", async () => {
    const server = await fake();
    server.historyResponses = [
      { status: 200, body: { "prompt-1": { outputs: { "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } } } } },
    ];
    const connection = await connectionFor(server.url, { apiKey: "sk-supersecret" });
    const client = new ComfyHttpClient();

    await client.submitPrompt(connection, { "1": { class_type: "X", inputs: {} } });
    await client.getHistory(connection, "prompt-1");
    await client.getQueue(connection);
    await client.getImageView(connection, { nodeId: "9", filename: "a.png", subfolder: "", type: "output" });

    for (const request of server.requests) {
      expect(request.headers.authorization, request.url).toBe("Bearer sk-supersecret");
    }

    // Une erreur serveur (HTTP 500) ne recopie JAMAIS la clé.
    server.submitResponse = { status: 500, body: '{"error":"boom"}' };
    const error = await expectCode(
      client.submitPrompt(connection, { "1": { class_type: "X", inputs: {} } }),
      "IMAGES_COMFY_HTTP_ERROR",
    );
    expect(error.message).not.toContain("sk-supersecret");
  });
});

// ── Échecs ──────────────────────────────────────────────────────────────────

describe("protocole ComfyUI — échecs explicites (code + texte anglais)", () => {
  it("HTTP 500 sur /prompt → IMAGES_COMFY_HTTP_ERROR (statut conservé)", async () => {
    const server = await fake();
    server.submitResponse = { status: 500, body: '{"error":"internal boom"}' };
    const connection = await connectionFor(server.url);
    const error = await expectCode(
      new ComfyHttpClient().submitPrompt(connection, { "1": { class_type: "X", inputs: {} } }),
      "IMAGES_COMFY_HTTP_ERROR",
    );
    expect(error.status).toBe(500);
    expect(error.message).toContain("HTTP 500");
    expect(error.message).toContain("internal boom");
  });

  it("HTTP 400 avec node_errors → IMAGES_COMFY_PROMPT_REJECTED (nœuds nommés)", async () => {
    const server = await fake();
    server.submitResponse = {
      status: 400,
      body: JSON.stringify({
        error: { type: "prompt_outputs_failed_validation", message: "Invalid prompt" },
        node_errors: { "4": { class_type: "KSampler", errors: [] } },
      }),
    };
    const connection = await connectionFor(server.url);
    const error = await expectCode(
      new ComfyHttpClient().submitPrompt(connection, { "1": { class_type: "X", inputs: {} } }),
      "IMAGES_COMFY_PROMPT_REJECTED",
    );
    expect(error.message).toContain("rejected the workflow");
    expect(error.message).toContain("4 (KSampler)");
  });

  it("serveur éteint (port fermé) → IMAGES_COMFY_UNREACHABLE", async () => {
    const server = await fake();
    const url = server.url;
    await server.close();
    started.pop();
    const connection = await connectionFor(url);
    const error = await expectCode(
      new ComfyHttpClient().submitPrompt(connection, { "1": { class_type: "X", inputs: {} } }),
      "IMAGES_COMFY_UNREACHABLE",
    );
    expect(error.message).toContain("unreachable");
  });

  it("délai dépassé sur une requête → IMAGES_COMFY_TIMEOUT", async () => {
    const server = await fake();
    server.submitDelayMs = 400;
    const connection = await connectionFor(server.url);
    const client = new ComfyHttpClient({ requestTimeoutMs: 80 });
    const error = await expectCode(
      client.submitPrompt(connection, { "1": { class_type: "X", inputs: {} } }),
      "IMAGES_COMFY_TIMEOUT",
    );
    expect(error.message).toContain("did not answer");
  });

  it("GET /view qui renvoie du HTML → IMAGES_COMFY_NOT_IMAGE", async () => {
    const server = await fake();
    server.viewResponse = { status: 200, body: "<html>pas une image</html>", contentType: "text/html" };
    const connection = await connectionFor(server.url);
    const error = await expectCode(
      new ComfyHttpClient().getImageView(connection, {
        nodeId: "9",
        filename: "a.png",
        subfolder: "",
        type: "output",
      }),
      "IMAGES_COMFY_NOT_IMAGE",
    );
    expect(error.message).toContain("text/html");
  });

  it("GET /view vide → IMAGES_COMFY_NOT_IMAGE", async () => {
    const server = await fake();
    server.viewResponse = { status: 200, body: Buffer.alloc(0), contentType: "image/png" };
    const connection = await connectionFor(server.url);
    await expectCode(
      new ComfyHttpClient().getImageView(connection, {
        nodeId: "9",
        filename: "a.png",
        subfolder: "",
        type: "output",
      }),
      "IMAGES_COMFY_NOT_IMAGE",
    );
  });

  it("image au-delà du plafond d'octets → IMAGES_COMFY_IMAGE_TOO_LARGE", async () => {
    const server = await fake();
    server.viewResponse = { status: 200, body: fakePng(8, 4), contentType: "image/png" };
    const connection = await connectionFor(server.url);
    const client = new ComfyHttpClient({ maxImageBytes: 10 });
    const error = await expectCode(
      client.getImageView(connection, { nodeId: "9", filename: "a.png", subfolder: "", type: "output" }),
      "IMAGES_COMFY_IMAGE_TOO_LARGE",
    );
    expect(error.message).toContain("maximum 10");
  });

  it("prompt_id absent de la réponse de /prompt → IMAGES_COMFY_BAD_RESPONSE", async () => {
    const server = await fake();
    server.submitResponse = { status: 200, body: JSON.stringify({ number: 3 }) };
    const connection = await connectionFor(server.url);
    await expectCode(
      new ComfyHttpClient().submitPrompt(connection, { "1": { class_type: "X", inputs: {} } }),
      "IMAGES_COMFY_BAD_RESPONSE",
    );
  });

  it("historique non-objet → IMAGES_COMFY_BAD_RESPONSE", async () => {
    const server = await fake();
    server.historyResponses = [{ status: 200, body: ["nope"] }];
    const connection = await connectionFor(server.url);
    await expectCode(new ComfyHttpClient().getHistory(connection, "prompt-1"), "IMAGES_COMFY_BAD_RESPONSE");
  });

  it("signal déjà annulé → IMAGES_COMFY_CANCELLED", async () => {
    const server = await fake();
    const connection = await connectionFor(server.url);
    const controller = new AbortController();
    controller.abort();
    await expectCode(
      new ComfyHttpClient().submitPrompt(connection, { "1": { class_type: "X", inputs: {} } }, controller.signal),
      "IMAGES_COMFY_CANCELLED",
    );
  });
});

// ── Aides pures du protocole ────────────────────────────────────────────────

describe("lecture du protocole (formes défensives)", () => {
  it("promptIdsOfQueue lit les DEUX formes connues et ignore le reste", () => {
    expect(promptIdsOfQueue([[0, "p1", {}, {}, []], { prompt_id: "p2" }, "p3", { other: 1 }, 42])).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
    expect(promptIdsOfQueue("pas une liste")).toEqual([]);
  });

  it("findImageRefForNode ne lit QUE le nœud demandé, et préfère `output` à `temp`", () => {
    const outputs = {
      "3": { images: [{ filename: "autre.png", subfolder: "", type: "output" }] },
      "9": {
        images: [
          { filename: "apercu.png", subfolder: "sub", type: "temp" },
          { filename: "final.png", subfolder: "", type: "output" },
        ],
      },
    };
    const ref = findImageRefForNode(outputs, "9");
    expect(ref).toEqual({ nodeId: "9", filename: "final.png", subfolder: "", type: "output" });
    // Nœud qui n'a rien produit : AUCUN repli sur un autre nœud.
    expect(findImageRefForNode(outputs, "4")).toBeNull();
  });

  it("parseHistoryEntry lit status_str et les messages de statut", () => {
    const parsed = parseHistoryEntry({
      outputs: { "9": { images: [] } },
      status: { status_str: "error", messages: [["execution_error", { node_id: "3" }]] },
    });
    expect(parsed.statusStr).toBe("error");
    expect(parsed.statusMessages[0]).toContain("execution_error");
    expect(parseHistoryEntry(null).outputs).toEqual({});
  });

  it("serverErrorMessage / describeNodeErrors extraient le détail utile", () => {
    expect(serverErrorMessage('{"error":"boom"}')).toBe("boom");
    expect(serverErrorMessage('{"error":{"type":"t","message":"m"}}')).toBe("t - m");
    expect(serverErrorMessage("texte brut")).toBe("texte brut");
    expect(serverErrorMessage("")).toBeUndefined();
    expect(describeNodeErrors({ node_errors: { "4": { class_type: "KSampler" } } })).toEqual(["4 (KSampler)"]);
    expect(describeNodeErrors({})).toEqual([]);
  });
});
