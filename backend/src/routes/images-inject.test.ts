/**
 * images-inject.test.ts — l'image GÉNÉRÉE s'affiche dans le fil depuis le
 * FICHIER du projet (lot 5).
 *
 * Ce que ce test verrouille (bout en bout, sans réseau) :
 *   1. `POST /api/images/projects/:projectId/inject-to-chat` renvoie une URL
 *      d'aperçu (`/api/preview/<projet>/<chemin>`) et transmet au fil une ref
 *      d'image portant CETTE url — aucune copie en pièce jointe ;
 *   2. cette URL est RÉELLEMENT servie par la route d'aperçu (200, image/png,
 *      octets identiques au fichier écrit par le générateur) ;
 *   3. les refus sont explicites : projet inconnu (404), fichier absent (404),
 *      chemin hors du projet / absolu (400), fichier non-image (400) — texte
 *      anglais + `code` stable.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import fs from "fs";
import path from "path";

const { state, injectMock } = vi.hoisted(() => ({
  state: { cwd: "" },
  injectMock: vi.fn(async () => true),
}));

vi.mock("../projects/manager.js", () => ({
  getProject: (id: string) =>
    id === "projA" ? { id, name: "Projet A", cwd: state.cwd } : undefined,
}));
vi.mock("../pi/session.js", () => ({ injectAttachmentToChat: injectMock }));
vi.mock("../utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import previewRouter from "./preview.js";
import imagesRouter from "./images.js";
import { createAllowedRootMirror } from "../utils/allowed-root-mirror.test-util.js";

const mirror = createAllowedRootMirror("images-inject-");
const TEST_ROOT = mirror.projects;
const PROJ = path.join(TEST_ROOT, "projA");
const PNG_PATH = "assets/images/aquarelle-20261216-231500.png";
// En-tête PNG minimal + octets factices : la route d'aperçu sert le fichier tel quel.
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

beforeEach(() => {
  mirror.install();
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.join(PROJ, "assets", "images"), { recursive: true });
  state.cwd = PROJ;
  injectMock.mockReset();
  injectMock.mockResolvedValue(true);
});

afterEach(() => {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  mirror.uninstall();
});

afterAll(() => {
  mirror.dispose();
});

/** Mini serveur Express : préfixe /api comme en production (index.ts). */
async function withServer<T>(fn: (base: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use("/api", previewRouter);
  app.use("/api/images", imagesRouter);
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function post(base: string, url: string, body: unknown) {
  return fetch(`${base}${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/images/projects/:projectId/inject-to-chat", () => {
  it("injecte une ref d'image dont l'URL pointe sur le FICHIER du projet (route d'aperçu)", async () => {
    fs.writeFileSync(path.join(PROJ, PNG_PATH), PNG_BYTES);
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/projA/inject-to-chat", {
        path: PNG_PATH,
        caption: "🖼️ Image générée — Aquarelle 1024x768",
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.success).toBe(true);
      expect(body.injected).toBe(true);
      expect(body.url).toBe(`/api/preview/projA/${PNG_PATH}`);

      expect(injectMock).toHaveBeenCalledTimes(1);
      const [projectId, refs, caption] = injectMock.mock.calls[0] as any[];
      expect(projectId).toBe("projA");
      expect(refs).toHaveLength(1);
      expect(refs[0]).toMatchObject({
        id: PNG_PATH,
        name: "aquarelle-20261216-231500.png",
        category: "image",
        size: PNG_BYTES.byteLength,
        // L'URL est celle de la route d'aperçu, JAMAIS une pièce jointe.
        url: `/api/preview/projA/${PNG_PATH}`,
      });
      expect(String(refs[0].url)).not.toContain("/api/attachments");
      expect(caption).toContain("Aquarelle");
    });
  });

  it("la route d'aperçu sert RÉELLEMENT l'image (200, image/png, octets identiques)", async () => {
    fs.writeFileSync(path.join(PROJ, PNG_PATH), PNG_BYTES);
    await withServer(async (base) => {
      const injected = await post(base, "/api/images/projects/projA/inject-to-chat", { path: PNG_PATH });
      const { url } = (await injected.json()) as any;

      const image = await fetch(`${base}${url}`);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type") ?? "").toContain("image/png");
      const bytes = Buffer.from(await image.arrayBuffer());
      expect(bytes.equals(PNG_BYTES)).toBe(true);
    });
  });

  it("sans caption : une légende par défaut portant le nom du fichier", async () => {
    fs.writeFileSync(path.join(PROJ, PNG_PATH), PNG_BYTES);
    await withServer(async (base) => {
      await post(base, "/api/images/projects/projA/inject-to-chat", { path: PNG_PATH });
      const [, , caption] = injectMock.mock.calls[0] as any[];
      expect(caption).toContain("aquarelle-20261216-231500.png");
    });
  });

  it("session inactive (injected:false) : 200 quand même — le fichier existe déjà dans le projet", async () => {
    fs.writeFileSync(path.join(PROJ, PNG_PATH), PNG_BYTES);
    injectMock.mockResolvedValue(false);
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/projA/inject-to-chat", { path: PNG_PATH });
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).injected).toBe(false);
    });
  });

  it("projet inconnu ⇒ 404 IMAGES_PROJECT_NOT_FOUND", async () => {
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/inconnu/inject-to-chat", { path: PNG_PATH });
      expect(res.status).toBe(404);
      expect(((await res.json()) as any).code).toBe("IMAGES_PROJECT_NOT_FOUND");
      expect(injectMock).not.toHaveBeenCalled();
    });
  });

  it("fichier absent ⇒ 404 IMAGES_INJECT_FILE_NOT_FOUND", async () => {
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/projA/inject-to-chat", {
        path: "assets/images/absent.png",
      });
      expect(res.status).toBe(404);
      expect(((await res.json()) as any).code).toBe("IMAGES_INJECT_FILE_NOT_FOUND");
      expect(injectMock).not.toHaveBeenCalled();
    });
  });

  it("chemin qui sort du projet ⇒ 400 IMAGES_INJECT_PATH_INVALID", async () => {
    fs.writeFileSync(path.join(TEST_ROOT, "secret.png"), PNG_BYTES);
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/projA/inject-to-chat", {
        path: "../secret.png",
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).code).toBe("IMAGES_INJECT_PATH_INVALID");
      expect(injectMock).not.toHaveBeenCalled();
    });
  });

  it("chemin absolu ⇒ 400 IMAGES_INJECT_PATH_INVALID", async () => {
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/projA/inject-to-chat", {
        path: path.join(PROJ, PNG_PATH),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).code).toBe("IMAGES_INJECT_PATH_INVALID");
    });
  });

  it("fichier non-image ⇒ 400 IMAGES_INJECT_NOT_IMAGE", async () => {
    fs.writeFileSync(path.join(PROJ, "notes.txt"), "bonjour");
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/projA/inject-to-chat", { path: "notes.txt" });
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).code).toBe("IMAGES_INJECT_NOT_IMAGE");
      expect(injectMock).not.toHaveBeenCalled();
    });
  });

  it("chemin manquant ⇒ 400 IMAGES_INJECT_PATH_INVALID", async () => {
    await withServer(async (base) => {
      const res = await post(base, "/api/images/projects/projA/inject-to-chat", {});
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).code).toBe("IMAGES_INJECT_PATH_INVALID");
    });
  });
});
