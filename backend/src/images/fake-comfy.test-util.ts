/**
 * fake-comfy.test-util.ts — Faux serveur ComfyUI ÉPHÉMÈRE pour les tests.
 *
 * Un vrai serveur HTTP local (`node:http`, port dynamique sur 127.0.0.1) :
 * aucun réseau sortant, aucun ComfyUI réel. Les réponses de chaque route sont
 * pilotées par le test (`submitResponse`, `historyResponses`, `queueResponse`,
 * `viewResponse`), et toutes les requêtes reçues sont enregistrées (`requests`)
 * pour vérifier le protocole (corps, en-têtes, chemin).
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeComfyRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface FakeHttpResponse {
  status: number;
  /** Corps déjà sérialisé (chaîne ou octets). */
  body: Buffer | string;
  contentType?: string;
}

export interface FakeComfy {
  /** URL de base (`http://127.0.0.1:<port>`). */
  url: string;
  /** Toutes les requêtes reçues, dans l'ordre. */
  requests: FakeComfyRequest[];
  /** Identifiant renvoyé par `POST /prompt` (défaut `prompt-1`). */
  promptId: string;
  /** Réponse de `POST /prompt` (défaut 200 `{ prompt_id }`). */
  submitResponse?: FakeHttpResponse;
  /** Délai avant de répondre à `POST /prompt` (ms) — test de délai dépassé. */
  submitDelayMs: number;
  /** Séquence de réponses de `GET /history/{id}` (la dernière est répétée). */
  historyResponses: Array<{ status: number; body: unknown }>;
  /** Réponse de `GET /queue` (défaut : le prompt est EN COURS). */
  queueResponse?: FakeHttpResponse;
  /** Réponse de `GET /view` (défaut : un PNG 8×4 valide). */
  viewResponse?: FakeHttpResponse;
  /** Ferme le serveur et libère le port. */
  close: () => Promise<void>;
}

/** PNG minimal (signature + IHDR) : assez pour lire width/height. */
export function fakePng(width = 8, height = 4): Buffer {
  const bytes = Buffer.alloc(28);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", () => resolve(""));
  });
}

function send(res: ServerResponse, response: FakeHttpResponse, fallbackType: string): void {
  const body = typeof response.body === "string" ? Buffer.from(response.body, "utf-8") : response.body;
  res.writeHead(response.status, {
    "content-type": response.contentType ?? fallbackType,
    "content-length": String(body.byteLength),
  });
  res.end(body);
}

/** Démarre un faux ComfyUI sur un port libre de 127.0.0.1. */
export async function startFakeComfy(): Promise<FakeComfy> {
  const fake: FakeComfy = {
    url: "",
    requests: [],
    promptId: "prompt-1",
    submitDelayMs: 0,
    historyResponses: [],
    close: async () => {},
  };
  let historyCall = 0;

  const server: Server = createServer(async (req, res) => {
    const url = req.url ?? "";
    const body = await readBody(req);
    const entry: FakeComfyRequest = {
      method: req.method ?? "GET",
      url,
      headers: req.headers,
      body,
    };
    fake.requests.push(entry);

    if (entry.method === "POST" && url === "/prompt") {
      if (fake.submitDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, fake.submitDelayMs));
      }
      send(
        res,
        fake.submitResponse ?? {
          status: 200,
          body: JSON.stringify({ prompt_id: fake.promptId, number: 1, node_errors: {} }),
        },
        "application/json",
      );
      return;
    }
    if (entry.method === "GET" && url.startsWith("/history/")) {
      const index = Math.min(historyCall, Math.max(0, fake.historyResponses.length - 1));
      historyCall += 1;
      const response = fake.historyResponses[index] ?? { status: 200, body: {} };
      send(res, { status: response.status, body: JSON.stringify(response.body) }, "application/json");
      return;
    }
    if (entry.method === "GET" && url === "/queue") {
      send(
        res,
        fake.queueResponse ?? {
          status: 200,
          body: JSON.stringify({
            queue_running: [[0, fake.promptId, {}, {}, []]],
            queue_pending: [],
          }),
        },
        "application/json",
      );
      return;
    }
    if (entry.method === "GET" && url.startsWith("/view")) {
      send(
        res,
        fake.viewResponse ?? { status: 200, body: fakePng(), contentType: "image/png" },
        "image/png",
      );
      return;
    }
    send(res, { status: 404, body: JSON.stringify({ error: "not found" }) }, "application/json");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  fake.url = `http://127.0.0.1:${address.port}`;
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  return fake;
}
