/**
 * image-generation Extension for Pi-Web (LOT 5)
 *
 * 2 tools GLOBAUX exposés au modèle :
 *   - `generer_image`      : génère une image via ComfyUI, l'écrit DANS le projet
 *                            (`<projet>/<outputDir>/<slug>-<AAAAMMJJ-HHMMSS>.png`,
 *                            versionnée git) et l'affiche dans le fil ;
 *   - `consulter_workflow` : explique un workflow (nom, description, CONSIGNES,
 *                            format, « par défaut ») — l'outil « gratuit » qui
 *                            apprend au modèle comment écrire la scène.
 *
 * ⚠️ L'extension n'est qu'un ADAPTATEUR : toute la logique (sélection du
 * workflow avec refus + liste, appel du générateur, texte rendu au modèle,
 * masquage des secrets) vit dans `backend/src/images/tool-core.ts` (pur,
 * testé). Ici : résolution du projet depuis le cwd, et injection de la
 * miniature dans le fil.
 *
 * ⚠️ AFFICHAGE DANS LE FIL — décision utilisateur : la miniature pointe
 * DIRECTEMENT sur le FICHIER du projet via la route d'aperçu
 * (previewUrlFor → route preview du projet), SANS copie en pièce jointe. On appelle la
 * route interne `POST /api/images/projects/:projectId/inject-to-chat` (même
 * mécanique que l'extension web-screenshot → `customType "screenshot"` +
 * `details.attachmentRefs`, rendu par ChatView comme message système à gauche).
 * Échec silencieux : le PNG existe déjà dans le projet et le texte du résultat
 * d'outil reste exact.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getImagesConfig } from "../../backend/src/images/config.js";
import {
  CONSULT_WORKFLOW_TOOL_NAME,
  GENERATE_IMAGE_TOOL_NAME,
  runConsulterWorkflow,
  runGenererImage,
  type ToolOutcome,
} from "../../backend/src/images/tool-core.js";

type JSONSchema = { type: string; [key: string]: unknown };

// Le backend sert l'API en local : même convention que l'extension web-screenshot.
const PI_WEB_URL = process.env.PI_WEB_URL || "http://localhost:3000";

/** Secrets à masquer dans le texte rendu au modèle (la clé ComfyUI). */
function currentSecrets(): string[] {
  try {
    const apiKey = getImagesConfig().apiKey;
    return typeof apiKey === "string" && apiKey.trim() !== "" ? [apiKey] : [];
  } catch {
    return [];
  }
}

/**
 * Résout l'UUID du projet Pi-Web à partir du cwd via le pont GLOBAL publié par
 * le backend (`__piWebResolveProjectIdByCwd__`, session.ts). Le ctx d'un tool
 * n'expose pas l'UUID du projet : sans ce pont, on ne devine RIEN (jamais de
 * basename de dossier comme identifiant).
 */
function resolveProjectIdFromCwd(cwd: string): string | null {
  if (!cwd) return null;
  try {
    const bridge = (globalThis as any).__piWebResolveProjectIdByCwd__;
    if (typeof bridge !== "function") return null;
    const pid = bridge(cwd);
    return typeof pid === "string" && pid ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Injecte la miniature dans le fil du projet (route interne, échec silencieux).
 * La ref porte `url` (previewUrlFor) : le frontend affiche
 * le FICHIER du projet (aucune copie).
 */
async function injectImageToChat(
  projectId: string,
  imagePath: string,
  caption: string,
): Promise<void> {
  try {
    const res = await fetch(
      `${PI_WEB_URL}/api/images/projects/${encodeURIComponent(projectId)}/inject-to-chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: imagePath, caption }),
      },
    );
    if (!res.ok) {
      console.warn(`[image-generation] inject-to-chat failed: HTTP ${res.status}`);
      return;
    }
    const data = await res.json().catch(() => null);
    if (data?.injected === false) {
      console.warn("[image-generation] inject-to-chat: no active session for this project");
    }
  } catch (e: any) {
    // Non bloquant : l'image est de toute façon enregistrée dans le projet.
    console.warn("[image-generation] inject-to-chat error (ignored):", e?.message || e);
  }
}

// ─── Schémas des paramètres (tels que le modèle les voit) ────────────────

const generateParameters = {
  type: "object",
  properties: {
    scene: {
      type: "string",
      description:
        "La scène à peindre : description précise et autosuffisante de ce que l'image doit montrer " +
        "(sujet, cadrage, décor, lumière, ambiance). C'est le prompt envoyé au générateur. " +
        "Consulte d'abord consulter_workflow pour savoir comment écrire une scène pour ce workflow.",
    },
    format: {
      type: "string",
      description:
        "Format de l'image sous la forme « largeur:hauteur » (ex. '16:9', '9:16', '4:3', '1:1'). " +
        "Absent → format du workflow s'il en déclare un, sinon carré 1024x1024.",
    },
    workflow: {
      type: "string",
      description:
        "Nom (ou identifiant) EXPLICITE d'un workflow du projet. Absent → sélection automatique " +
        "(mots-clés de la scène, puis workflow par défaut). Un nom inconnu est refusé avec la " +
        "liste des workflows disponibles — aucune sélection au hasard.",
    },
  },
  required: ["scene"],
} satisfies JSONSchema;

const consultParameters = {
  type: "object",
  properties: {
    workflow: {
      type: "string",
      description:
        "Nom (ou identifiant) du workflow à expliquer. Absent → la liste des workflows du projet " +
        "(nom + description).",
    },
  },
} satisfies JSONSchema;

// ─── Extension Entry Point ───────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
  console.log(
    `[image-generation] Extension loaded, registering ${GENERATE_IMAGE_TOOL_NAME} and ${CONSULT_WORKFLOW_TOOL_NAME}...`,
  );

  // ── generer_image ──
  pi.registerTool({
    name: GENERATE_IMAGE_TOOL_NAME,
    label: "Générer une image",
    description:
      "Génère une image à partir d'une SCÈNE (texte) avec un workflow ComfyUI du PROJET. " +
      "L'image est enregistrée dans le projet (dossier des images, versionnée git, jamais copiée) " +
      "et s'affiche directement dans le fil de discussion pour l'utilisateur. Le résultat rend le " +
      "chemin du fichier, ses dimensions réelles, le workflow utilisé, la durée et la graine. " +
      "Le workflow est choisi automatiquement (nom explicite → mots-clés de la scène → workflow par " +
      "défaut) ; s'il n'y a pas de workflow applicable, l'outil refuse et donne la liste des " +
      "workflows disponibles. Avant de générer, appelle consulter_workflow pour connaître les " +
      "consignes de rédaction de la scène du workflow visé. Ce n'est pas un outil de dessin : " +
      "aucun tracé, aucune retouche — la scène est un texte.",
    promptSnippet:
      "Generate an image from a text scene with a project ComfyUI workflow; the image is saved in the project and shown in the chat thread",
    promptGuidelines: [
      "Use generer_image when the user asks for an image, an illustration, a picture or a visual. The image is written into the project and displayed to the user in the chat thread.",
      "Before writing the scene, call consulter_workflow to read the workflow instructions (how to phrase the scene for that workflow). It costs nothing and avoids a bad image.",
      "The scene is the prompt: describe subject, framing, setting, light and mood in one precise, self-sufficient text.",
      "Leave `workflow` empty for automatic selection (keywords then project default); pass a workflow NAME only when the user asked for that style or when the tool listed the available workflows.",
      "If the tool refuses ([IMAGES_WORKFLOW_...]) it lists the available workflows: pick one of those names and retry — never invent a workflow name.",
    ],
    parameters: generateParameters,
    async execute(
      _toolCallId: string,
      params: { scene?: string; format?: string; workflow?: string },
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: any,
    ) {
      const cwd = typeof ctx?.cwd === "string" ? ctx.cwd : "";
      const projectId = resolveProjectIdFromCwd(cwd);
      if (!projectId) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                "Image not generated: the current project could not be identified. " +
                "Ask the user to open the project's chat and try again.",
            },
          ],
          details: {},
        };
      }
      if (typeof params?.scene !== "string" || params.scene.trim() === "") {
        return {
          content: [
            {
              type: "text" as const,
              text: "Image not generated: the `scene` parameter is required (text describing the image to produce).",
            },
          ],
          details: {},
        };
      }

      let outcome: ToolOutcome;
      try {
        outcome = await runGenererImage(
          {
            projectId,
            projectRoot: cwd,
            scene: params.scene,
            ...(typeof params.format === "string" && params.format.trim() !== ""
              ? { format: params.format }
              : {}),
            ...(typeof params.workflow === "string" && params.workflow.trim() !== ""
              ? { workflow: params.workflow }
              : {}),
            ...(signal ? { signal } : {}),
          },
          { secrets: currentSecrets() },
        );
      } catch (e: any) {
        // La logique ne lève pas : filet ultime (jamais de pile vers le modèle).
        outcome = {
          ok: false,
          text: `Image not generated: ${String(e?.message || e).slice(0, 200)}`,
        };
      }

      if (outcome.ok && outcome.image) {
        const img = outcome.image;
        const dims = img.width && img.height ? ` ${img.width}x${img.height}` : "";
        await injectImageToChat(
          projectId,
          img.path,
          `🖼️ Image générée — ${img.workflowName}${dims} · ${img.path}`,
        );
      }

      return {
        content: [{ type: "text" as const, text: outcome.text }],
        details: outcome.image
          ? { imagePath: outcome.image.path, imageUrl: outcome.image.url, workflowName: outcome.image.workflowName }
          : {},
      };
    },
  });

  // ── consulter_workflow ──
  pi.registerTool({
    name: CONSULT_WORKFLOW_TOOL_NAME,
    label: "Consulter un workflow d'image",
    description:
      "Explique les workflows d'image du PROJET. Sans paramètre : la liste des workflows " +
      "disponibles (nom + description, sans les consignes). Avec un nom : le détail du workflow — " +
      "nom, description, CONSIGNES de rédaction de la scène, format/ratio et statut « par défaut ». " +
      "Outil gratuit (aucune génération, aucun appel réseau) : à appeler AVANT generer_image pour " +
      "écrire la scène correctement. Le graphe ComfyUI n'est jamais rendu.",
    promptSnippet:
      "Explain a project image workflow (name, description, scene instructions, format, default) — free, call before generer_image",
    promptGuidelines: [
      "Call consulter_workflow before generer_image whenever you do not know how a workflow expects its scene to be written, or when the user asks which image styles are available.",
      "With no `workflow`: returns the list of available workflows (name + description).",
      "With `workflow` set: returns the workflow instructions, format ratio and default status. Follow the instructions when writing the `scene` of generer_image.",
      "This tool never generates anything and costs no generation time.",
    ],
    parameters: consultParameters,
    async execute(
      _toolCallId: string,
      params: { workflow?: string },
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: any,
    ) {
      const cwd = typeof ctx?.cwd === "string" ? ctx.cwd : "";
      const projectId = resolveProjectIdFromCwd(cwd);
      if (!projectId) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                "Workflow details unavailable: the current project could not be identified. " +
                "Ask the user to open the project's chat and try again.",
            },
          ],
          details: {},
        };
      }

      const outcome = runConsulterWorkflow(
        {
          projectId,
          ...(typeof params?.workflow === "string" && params.workflow.trim() !== ""
            ? { workflow: params.workflow }
            : {}),
        },
        { secrets: currentSecrets() },
      );

      return {
        content: [{ type: "text" as const, text: outcome.text }],
        details: {},
      };
    },
  });
}
