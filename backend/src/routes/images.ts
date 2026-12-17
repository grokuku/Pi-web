/**
 * routes/images.ts — Réglages du générateur d'images (serveur ComfyUI).
 *
 *   GET  /api/images/config  → configuration publique (clé MASQUÉE)
 *   PUT  /api/images/config  → enregistre (URL validée + anti-SSRF)
 *   POST /api/images/test    → teste la connexion au serveur (GET /system_stats)
 *
 * Workflows ComfyUI PAR PROJET (lot 3) :
 *   GET    /api/images/projects/:projectId/workflows
 *   POST   /api/images/projects/:projectId/workflows
 *   PUT    /api/images/projects/:projectId/workflows/:workflowId
 *   DELETE /api/images/projects/:projectId/workflows/:workflowId
 *
 * Injection dans le fil (lot 5) :
 *   POST   /api/images/projects/:projectId/inject-to-chat
 *          (miniature pointant sur le FICHIER du projet via /api/preview, sans copie)
 *
 * Toutes les routes vivent sous `apiAuth` (montage global de index.ts, comme
 * les autres routes /api/*) : elles n'ont pas d'auth propre. Les routes de
 * workflows vérifient EN PLUS que le projet existe (404 sinon).
 *
 * ⚠️ Délai de la sonde de connexion BORNÉ (15 s) : « Tester » répond toujours,
 * même si ComfyUI est éteint ou ne répond pas.
 * ⚠️ Aucun message d'erreur ne contient la clé.
 * ⚠️ La sonde `GET /system_stats` est locale à ce fichier pour l'instant : elle
 * sera reprise par le client ComfyUI complet (lot suivant).
 */

import { Router, type Request, type Response } from "express";
import { statSync } from "fs";
import path from "path";
import { getProject } from "../projects/manager.js";
import {
  listWorkflows,
  createWorkflow,
  updateWorkflow,
  deleteWorkflow,
  isSafeProjectId,
  ImagesWorkflowError,
  MAX_IMAGES_WORKFLOWS,
} from "../images/workflows.js";
import {
  getImagesConfig,
  setImagesConfig,
  toPublicImagesConfig,
  validateImagesUrl,
  validateImagesTimeoutMs,
  validateImagesOutputDir,
  trimBaseUrl,
  ImagesConfigError,
  type ImagesConfig,
} from "../images/config.js";
import { logger } from "../utils/logger.js";
import { resolveProjectFile } from "./preview.js";
import { previewUrlFor } from "../images/tool-core.js";

const router = Router();

/** Délai max d'une sonde de connexion (une réponse doit toujours arriver). */
export const PROBE_TIMEOUT_MS = 15_000;

export interface ComfyProbeResult {
  ok: boolean;
  durationMs: number;
  /** Version de ComfyUI et noms des devices (succès). */
  version?: string;
  devices?: string[];
  /** Cause RÉELLE de l'échec + code stable (doctrine docs/api-errors.md). */
  error?: string;
  code?: string;
}

/**
 * Sonde `GET /system_stats` du serveur ComfyUI. Ne lève jamais : renvoie
 * toujours un résultat `{ ok, durationMs, … }`.
 */
export async function probeComfyServer(config: ImagesConfig): Promise<ComfyProbeResult> {
  const base = trimBaseUrl(config.url);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  let upstream: { ok: boolean; status: number; json: () => Promise<any> };
  try {
    upstream = (await fetch(`${base}/system_stats`, {
      method: "GET",
      headers: {
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      signal: controller.signal,
    })) as unknown as { ok: boolean; status: number; json: () => Promise<any> };
  } catch (e: any) {
    const durationMs = Date.now() - startedAt;
    if (e?.name === "AbortError") {
      return {
        ok: false,
        durationMs,
        error: `ComfyUI did not answer within ${PROBE_TIMEOUT_MS / 1000}s.`,
        code: "IMAGES_TEST_TIMEOUT",
      };
    }
    return {
      ok: false,
      durationMs,
      error: `ComfyUI unreachable at ${base} (${e?.message ?? "network error"}).`,
      code: "IMAGES_TEST_UNREACHABLE",
    };
  } finally {
    clearTimeout(timer);
  }

  const durationMs = Date.now() - startedAt;
  if (!upstream.ok) {
    return {
      ok: false,
      durationMs,
      error: `ComfyUI answered HTTP ${upstream.status} on /system_stats.`,
      code: "IMAGES_TEST_HTTP_ERROR",
    };
  }

  let payload: any;
  try {
    payload = await upstream.json();
  } catch {
    return {
      ok: false,
      durationMs,
      error: "ComfyUI answered /system_stats with an unreadable body (JSON expected).",
      code: "IMAGES_TEST_BAD_RESPONSE",
    };
  }

  const version =
    payload && typeof payload.system?.comfyui_version === "string"
      ? payload.system.comfyui_version
      : undefined;
  const devices = Array.isArray(payload?.devices)
    ? payload.devices
        .map((d: any) => (typeof d?.name === "string" ? d.name : ""))
        .filter((n: string) => n.length > 0)
    : [];

  return { ok: true, durationMs, ...(version ? { version } : {}), devices };
}

// ── GET /api/images/config — configuration publique (clé masquée) ──

router.get("/config", (_req: Request, res: Response) => {
  try {
    res.json(toPublicImagesConfig(getImagesConfig()));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ── PUT /api/images/config — enregistre (URL validée + anti-SSRF) ──

router.put("/config", async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const next: Partial<ImagesConfig> = {};

    // URL : si fournie (non vide), elle est validée (http/https + anti-SSRF :
    // privé/loopback autorisés, lien-local bloqué) avant toute écriture.
    if (typeof body.url === "string" && body.url.trim() !== "") {
      next.url = await validateImagesUrl(body.url);
    } else if (body.url !== undefined && typeof body.url !== "string") {
      return res.status(400).json({
        error: "Invalid ComfyUI URL.",
        code: "IMAGES_URL_INVALID",
      });
    }

    // Délai max : entier borné (ms). Absent → conservé.
    if (body.timeoutMs !== undefined && body.timeoutMs !== null && body.timeoutMs !== "") {
      next.timeoutMs = validateImagesTimeoutMs(body.timeoutMs);
    }

    // Sous-dossier de sortie : relatif au projet, sans `..`. Absent → conservé.
    if (typeof body.outputDir === "string" && body.outputDir.trim() !== "") {
      next.outputDir = validateImagesOutputDir(body.outputDir);
    } else if (body.outputDir !== undefined && body.outputDir !== null && typeof body.outputDir !== "string") {
      throw new ImagesConfigError(
        "outputDir must be a non-empty relative folder path.",
        "IMAGES_OUTPUT_DIR_INVALID",
      );
    }

    // Clé : vide/absente → la clé existante est conservée (keep-if-absent).
    if (typeof body.apiKey === "string" && body.apiKey.trim() !== "") {
      next.apiKey = body.apiKey.trim();
    }

    const saved = setImagesConfig(next);
    res.json(toPublicImagesConfig(saved));
  } catch (e: any) {
    if (e instanceof ImagesConfigError) {
      return res.status(400).json({ error: e.message, code: e.code });
    }
    logger.warn("images-config", "échec d'enregistrement de la config images", { error: e?.message });
    res.status(500).json({ error: e?.message ?? "Failed to save image settings." });
  }
});

// ── POST /api/images/test — teste la connexion au serveur ComfyUI ──

router.post("/test", async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = getImagesConfig();

    // URL à tester : celle saisie (non enregistrée) si fournie, sinon la config.
    let url = current.url;
    if (typeof body.url === "string" && body.url.trim() !== "") {
      url = await validateImagesUrl(body.url);
    }
    if (!url) {
      return res.status(400).json({
        error: "ComfyUI URL is not configured.",
        code: "IMAGES_URL_REQUIRED",
      });
    }
    // La clé saisie (non enregistrée) prime, sinon la clé enregistrée.
    const apiKey =
      typeof body.apiKey === "string" && body.apiKey.trim() !== ""
        ? body.apiKey.trim()
        : current.apiKey;

    const result = await probeComfyServer({ ...current, url, apiKey });
    res.json(result);
  } catch (e: any) {
    if (e instanceof ImagesConfigError) {
      return res.status(400).json({ error: e.message, code: e.code });
    }
    logger.warn("images-config", "échec du test de connexion ComfyUI", { error: e?.message });
    res.status(500).json({ error: e?.message ?? "Connection test failed." });
  }
});

// ── Workflows ComfyUI PAR PROJET ──────────────────────────────────────────

/**
 * Garde commune : identifiant de projet sûr + projet RÉELLEMENT existant.
 * Répond elle-même (400 `IMAGES_PROJECT_INVALID` / 404 `IMAGES_PROJECT_NOT_FOUND`)
 * et renvoie `null` dans ce cas.
 */
function requireProjectId(req: Request, res: Response): string | null {
  const raw = (req.params as Record<string, unknown> | undefined)?.projectId;
  const projectId = typeof raw === "string" ? raw : "";
  if (!isSafeProjectId(projectId)) {
    res.status(400).json({ error: "Invalid project id.", code: "IMAGES_PROJECT_INVALID" });
    return null;
  }
  if (!getProject(projectId)) {
    res.status(404).json({ error: "Project not found.", code: "IMAGES_PROJECT_NOT_FOUND" });
    return null;
  }
  return projectId;
}

/** Traduit une erreur de workflow en réponse HTTP (texte anglais + `code`). */
function sendWorkflowError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof ImagesWorkflowError) {
    res.status(error.httpStatus).json({
      error: error.message,
      code: error.code,
      // Les étiquettes trouvées / manquantes aident l'interface à guider l'utilisateur.
      ...(error.missing.length > 0 ? { missing: error.missing } : {}),
      ...(error.found.length > 0 ? { found: error.found } : {}),
    });
    return;
  }
  logger.warn("images-workflows", fallback, { error: (error as any)?.message });
  res.status(500).json({ error: (error as any)?.message ?? fallback });
}

// ── GET /api/images/projects/:projectId/workflows — liste (résumés, sans graphe) ──

router.get("/projects/:projectId/workflows", (req: Request, res: Response) => {
  const projectId = requireProjectId(req, res);
  if (!projectId) return;
  try {
    res.json({ workflows: listWorkflows(projectId), limit: MAX_IMAGES_WORKFLOWS });
  } catch (e: any) {
    sendWorkflowError(res, e, "Failed to read the project workflows.");
  }
});

// ── POST /api/images/projects/:projectId/workflows — créer ──

router.post("/projects/:projectId/workflows", (req: Request, res: Response) => {
  const projectId = requireProjectId(req, res);
  if (!projectId) return;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const summary = createWorkflow(projectId, {
      name: body.name,
      description: body.description,
      instructions: body.instructions,
      isDefault: body.isDefault,
      ratio: body.ratio,
      workflow: body.workflow,
    });
    res.status(201).json(summary);
  } catch (e: any) {
    sendWorkflowError(res, e, "Failed to create the workflow.");
  }
});

// ── PUT /api/images/projects/:projectId/workflows/:workflowId — modifier ──

router.put("/projects/:projectId/workflows/:workflowId", (req: Request, res: Response) => {
  const projectId = requireProjectId(req, res);
  if (!projectId) return;
  try {
    const workflowId = String((req.params as Record<string, unknown>).workflowId ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Patch PARTIEL : seuls les champs présents dans le corps sont modifiés
    // (le graphe n'est remplacé que si `workflow` est fourni).
    const patch: Record<string, unknown> = {};
    for (const key of ["name", "description", "instructions", "isDefault", "ratio", "workflow"]) {
      if (Object.prototype.hasOwnProperty.call(body, key)) patch[key] = body[key];
    }
    res.json(updateWorkflow(projectId, workflowId, patch));
  } catch (e: any) {
    sendWorkflowError(res, e, "Failed to update the workflow.");
  }
});

// ── DELETE /api/images/projects/:projectId/workflows/:workflowId — supprimer ──

router.delete("/projects/:projectId/workflows/:workflowId", (req: Request, res: Response) => {
  const projectId = requireProjectId(req, res);
  if (!projectId) return;
  try {
    const workflowId = String((req.params as Record<string, unknown>).workflowId ?? "");
    deleteWorkflow(projectId, workflowId);
    res.json({ success: true });
  } catch (e: any) {
    sendWorkflowError(res, e, "Failed to delete the workflow.");
  }
});

// ── POST /api/images/projects/:projectId/inject-to-chat — afficher une image du projet dans le fil ──
//
// ROUTE INTERNE (localhost, appelée par l'extension `image-generation` juste
// après une génération) : ajoute au fil du projet un message d'AFFICHAGE SEUL
// dont la miniature pointe DIRECTEMENT sur le fichier du projet via la route
// d'aperçu `/api/preview/:projectId/*path` — AUCUNE copie en pièce jointe
// (décision utilisateur).
//
// Body: { path: string (relatif au projet), caption?: string }
// Réponse: { success, injected, url } — `injected:false` si aucune session
// active (l'extension dégrade sans erreur : le PNG existe déjà dans le projet).
//
// ⚠️ Le chemin est confiné au dépôt du projet (`resolveProjectFile`, même garde
// que la route d'aperçu) et le fichier doit être une IMAGE : un chemin hors du
// projet, un fichier absent ou un non-image sont refusés (texte anglais + code).
router.post("/projects/:projectId/inject-to-chat", async (req: Request, res: Response) => {
  const projectId = requireProjectId(req, res);
  if (!projectId) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawPath = typeof body.path === "string" ? body.path.trim() : "";
  // Chemin RELATIF uniquement (un chemin absolu contournerait la racine du projet).
  const relPath = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (relPath === "" || path.isAbsolute(relPath)) {
    return res.status(400).json({
      error: "A project-relative image path is required.",
      code: "IMAGES_INJECT_PATH_INVALID",
    });
  }

  const file = resolveProjectFile(projectId, relPath);
  if (!file.ok) {
    if (file.status === 404) {
      return res.status(404).json({
        error: "Image file not found in the project.",
        code: "IMAGES_INJECT_FILE_NOT_FOUND",
      });
    }
    return res.status(400).json({
      error: "The image path is outside the project or is not a file.",
      code: "IMAGES_INJECT_PATH_INVALID",
    });
  }
  if (!file.mime.startsWith("image/")) {
    return res.status(400).json({
      error: "Only image files can be displayed in the chat thread.",
      code: "IMAGES_INJECT_NOT_IMAGE",
    });
  }

  let size = 0;
  try {
    size = statSync(file.absPath).size;
  } catch {
    size = 0;
  }

  const url = previewUrlFor(projectId, relPath);
  const caption =
    typeof body.caption === "string" && body.caption.trim() !== ""
      ? body.caption.trim().slice(0, 300)
      : `🖼️ ${path.basename(file.absPath)}`;

  // Import dynamique : session.ts importe déjà ce module (type de config), un
  // import statique inverse créerait une dépendance circulaire (même patron
  // que la route /api/attachments/:id/inject-to-chat).
  const { injectAttachmentToChat } = await import("../pi/session.js");
  const injected = await injectAttachmentToChat(
    projectId,
    [{ id: relPath, name: path.basename(file.absPath), category: "image", size, url }],
    caption,
  );

  res.json({ success: true, injected, url });
});

export default router;
