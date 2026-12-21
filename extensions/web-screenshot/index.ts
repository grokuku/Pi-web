/**
 * web-screenshot Extension for Pi-Web
 *
 * Tool GLOBAL « web_screenshot » : capture un RENDU (mockup HTML inline, page locale
 * du projet, URL) afin que le LLM puisse le vérifier ou le montrer au user.
 * Ce n'est PAS un outil de lecture : pour lire du texte/documentation, le rôle
 * attendu est Libry (librarian_search puis librarian_archive).
 *
 * Le SDK Pi (pi-coding-agent) accepte du contenu image dans les tool results
 * (type "image" : { data: base64, mimeType }). On retourne donc le PNG encodé
 * en base64 directement dans le résultat — le LLM le voit sans étape
 * supplémentaire. Le PNG de /tmp n'est qu'un intermédiaire (encodage + upload
 * d'attachment) : il est SUPPRIMÉ après usage pour ne pas faire croître /tmp
 * sans limite sur une app en production.
 *
 * Détection du binaire Chromium :
 *   1. variable d'environnement CHROMIUM_PATH
 *   2. `which` sur chromium / chromium-browser / google-chrome / google-chrome-stable
 *   Si aucun → message d'erreur ACTIONNABLE (ajout au Dockerfile).
 *
 * Sources supportées :
 *   - html      : chaîne HTML inline → écrite dans /tmp puis chargée via file://
 *   - htmlPath  : chemin vers un fichier HTML local → file:// (PÉRIMÈTRE : projet
 *                 courant + sous-projets liés + /tmp du projet ; symlinks résolus)
 *   - url       : URL distante http(s) uniquement (file:// et autres schémas refusés)
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execSync, spawn } from "child_process";
import { randomUUID } from "crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import path from "path";
import { pathToFileURL } from "url";
// Périmètre disque : MÊMES fonctions que la barrière B (fs-guard.ts) — une seule
// règle, donc aucune divergence possible entre `read` et `web_screenshot`.
import { checkFsPath } from "../../backend/src/pi/fs-guard.js";
import { buildIsolationTarget, isolationRoots } from "../../backend/src/utils/isolation.js";

type JSONSchema = { type: string; [key: string]: unknown };

// ─── Config ──────────────────────────────────────────────
const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const DEFAULT_TIMEOUT_MS = 15000;
const VIRTUAL_TIME_BUDGET_MS = 5000;

// ─── Bornes des paramètres venant du LLM ────────────────
// Sans bornes, un `timeoutMs` à 10^9 immobilisait deux Chromium quasi
// indéfiniment et un `width` à 100 000 saturait la mémoire du conteneur.
const MAX_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_DIMENSION = 4096;
const MIN_DIMENSION = 1;

/** Entier borné ; toute valeur non numérique (undefined, NaN, chaîne) → défaut. */
function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// ─── Périmètre de capture (fermeture du trou d'isolation) ─────────────────
// Chromium tourne CÔTÉ HÔTE, hors bac à sable bwrap : sans contrôle, `htmlPath`
// lisait `/projects/<autre projet>/...` et `url: file:///...` n'importe quel
// fichier de la machine. Le périmètre appliqué est celui de la barrière B
// (backend/src/pi/fs-guard.ts) : cwd du projet courant + sous-projets liés +
// /tmp propre au projet, liens symboliques résolus (un symlink sortant est
// refusé). Les mêmes fonctions sont appelées — pas de 2e règle.

/** Schémas d'URL acceptés pour une capture distante (jamais `file:`, `data:`…). */
const ALLOWED_URL_PROTOCOLS = ["http:", "https:"];

/**
 * L'URL fournie est-elle une URL DISTANTE capturable ?
 * false pour tout schéma autre que http/https (`file://` en tête), et pour une
 * chaîne qui n'est pas une URL absolue (un chemin local doit passer par htmlPath).
 */
export function isAllowedScreenshotUrl(raw: string): boolean {
  try {
    return ALLOWED_URL_PROTOCOLS.includes(new URL(raw).protocol);
  } catch {
    return false;
  }
}

/**
 * Verdict de périmètre pour un `htmlPath` : même résolution RÉELLE que la
 * barrière B (donc `..` et liens symboliques inclus), racines calculées par
 * `buildIsolationTarget` + `isolationRoots`. Ne lève jamais.
 */
export function checkScreenshotPath(
  rawPath: string,
  cwd: string,
  projectId: string | null
): { allowed: boolean; path: string } {
  try {
    const target = buildIsolationTarget(projectId, cwd);
    const verdict = checkFsPath(rawPath, {
      cwd: target.cwd,
      roots: isolationRoots(target),
      tmpDir: target.tmpDir,
    });
    return { allowed: verdict.allowed, path: verdict.path };
  } catch {
    // Erreur interne : on refuse (fail-closed) — l'outil lit côté hôte.
    return { allowed: false, path: path.resolve(rawPath) };
  }
}

// ─── Pi-Web attachments ─────────────────────────────────
// Même répertoire que backend/src/routes/attachments.ts (ATTACHMENTS_DIR).
// On le hardcode ici (identique) car l'extension ne peut pas importer le module
// attachments sans créer un import circulaire. Le backend sert ensuite le fichier
// via GET /api/attachments/:id/file avec Content-Type image/png (inline).
const ATTACHMENTS_DIR = process.env.ATTACHMENTS_DIR || "/data/attachments";
const PI_WEB_URL = process.env.PI_WEB_URL || "http://localhost:3000";

/**
 * Résout l'UUID du projet Pi-Web à partir du cwd, via le pont GLOBAL
 * `__piWebResolveProjectIdByCwd__` publié par le backend (session.ts).
 *
 * POURQUOI CE PONT (BUG12) : l'extension tourne dans le MÊME process que le
 * backend (chargée par jiti), et le ctx d'un tool n'expose pas l'UUID du projet.
 * Dériver l'id du BASENAME du cwd (ancien comportement) rangeait les
 * screenshots sous un projet INEXISTANT (invisibles dans la galerie) ou sous le
 * mauvais projet en cas d'homonymie de dossiers.
 *
 * Retourne `null` si le pont est absent ou ne reconnaît pas le cwd — JAMAIS un
 * id inventé : l'appelant n'enregistre alors AUCUN attachement (un attachement
 * non enregistré vaut mieux qu'un attachement mal rangé).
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
 * Uploade un PNG comme attachment Pi-Web (même mécanique que /api/attachments/upload).
 * Écrit le fichier dans ATTACHMENTS_DIR/<uuid>/ et le meta.json associé.
 * Retourne l'id de l'attachment, ou null en cas d'échec (non bloquant).
 */
function uploadScreenshotAsAttachment(
  pngPath: string,
  projectId: string
): { id: string; url: string } | null {
  // Garde (BUG12) : jamais d'attachement rattaché à un projectId vide/inconnu.
  if (!projectId) {
    console.warn("[web-screenshot] Upload annulé : projectId vide (pont de résolution indisponible)");
    return null;
  }
  try {
    const id = randomUUID();
    const ts = Date.now();
    const name = `screenshot-${ts}.png`;
    const size = existsSync(pngPath) ? readFileSync(pngPath).length : 0;

    const dir = path.join(ATTACHMENTS_DIR, id);
    mkdirSync(dir, { recursive: true });
    copyFileSync(pngPath, path.join(dir, name));

    const meta = {
      id,
      name,
      originalName: name,
      mimeType: "image/png",
      size,
      category: "image",
      projectId,
      uploadedAt: new Date().toISOString(),
    };
    writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf-8");

    return { id, url: `${PI_WEB_URL}/api/attachments/${id}/file` };
  } catch (e: any) {
    console.error("[web-screenshot] Failed to upload attachment:", e?.message || e);
    return null;
  }
}

/**
 * Injecte le screenshot dans le FIL DU CHAT comme miniature cliquable.
 *
 * Appelle la route INTERNE du backend (localhost → apiAuth bypass, pas de
 * Bearer requis) POST /api/attachments/:id/inject-to-chat : elle ajoute à la
 * session Pi du projet un message custom portant `details.attachmentRefs =
 * [{ id, name, category: "image", size }]`. Le frontend (ChatView/UserBubble)
 * rend cette ref comme une miniature cliquable → viewer plein écran.
 *
 * - `cwd` (chemin exact du projet) est la clé de résolution fiable côté backend :
 *   le ctx de l'extension n'expose pas l'UUID du projet. `projectId` provient du
 *   pont `__piWebResolveProjectIdByCwd__` (BUG12) — c'est le VRAI UUID, jamais
 *   le basename du cwd (qui n'en est pas un).
 * - Échec silencieux : le tool retourne de toute façon l'image base64 au LLM.
 */
async function injectScreenshotToChat(
  attachmentId: string,
  cwd: string | undefined,
  projectId: string,
  caption: string
): Promise<void> {
  try {
    const res = await fetch(
      `${PI_WEB_URL}/api/attachments/${encodeURIComponent(attachmentId)}/inject-to-chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, cwd, caption }),
      }
    );
    if (!res.ok) {
      console.warn(`[web-screenshot] inject-to-chat failed: HTTP ${res.status}`);
      return;
    }
    const data = await res.json().catch(() => null);
    if (data?.injected === false) {
      console.warn("[web-screenshot] inject-to-chat: no active session for this project");
    } else {
      console.log(`[web-screenshot] Screenshot ${attachmentId} injected to chat`);
    }
  } catch (e: any) {
    // Non bloquant : la miniature dans le fil est un plus, pas une nécessité.
    console.warn("[web-screenshot] inject-to-chat error (ignored):", e?.message || e);
  }
}

// ─── Détection du binaire Chromium ──────────────────────
const CHROMIUM_CANDIDATES = [
  "chromium",
  "chromium-browser",
  "google-chrome",
  "google-chrome-stable",
];

/**
 * Retourne le chemin du binaire Chromium, ou null si introuvable.
 * Priorité : env CHROMIUM_PATH, puis `which` sur les candidats usuels.
 */
function detectChromium(): string | null {
  if (process.env.CHROMIUM_PATH) {
    return process.env.CHROMIUM_PATH;
  }
  for (const candidate of CHROMIUM_CANDIDATES) {
    try {
      const out = execSync(`which ${candidate}`, {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (out) return out;
    } catch {
      // candidat absent — on continue
    }
  }
  return null;
}

// ─── Exécution avec timeout + kill ──────────────────────
interface RunResult {
  code: number | null;
  signal: string | null;
}

/**
 * Lance une commande avec un timeout. Au dépassement, le process est tué
 * (SIGKILL) pour ne jamais laisser un Chromium orphelin.
 */
function runWithTimeout(cmd: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: "ignore" });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* déjà terminé */
      }
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, signal: null });
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

/**
 * Capture un screenshot Chromium headless.
 * Essai 1 : --headless=new ; en cas d'échec, essai 2 : --headless (ancien mode).
 * Retourne true si le PNG a bien été produit.
 */
async function captureScreenshot(
  bin: string,
  target: string,
  outPath: string,
  width: number,
  height: number,
  timeoutMs: number
): Promise<boolean> {
  const baseArgs = [
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
    `--window-size=${width},${height}`,
    `--screenshot=${outPath}`,
    `--virtual-time-budget=${VIRTUAL_TIME_BUDGET_MS}`,
    target,
  ];

  // Essai 1 : mode headless=new (recommandé)
  const r1 = await runWithTimeout(bin, ["--headless=new", ...baseArgs], timeoutMs);
  if (r1.code === 0 && existsSync(outPath)) return true;

  // Essai 2 : mode headless (ancien) — fallback si le nouveau mode échoue
  const r2 = await runWithTimeout(bin, ["--headless", ...baseArgs], timeoutMs);
  return r2.code === 0 && existsSync(outPath);
}

// ─── Schéma des paramètres ──────────────────────────────
const parameters = {
  type: "object",
  properties: {
    url: {
      type: "string",
      description:
        "URL distante à capturer pour vérifier un rendu (ex. https://example.com). http(s) uniquement : file:// et tout autre schéma sont refusés. Alternative à html/htmlPath.",
    },
    html: {
      type: "string",
      description:
        "Code HTML inline à rendre (mockup). Écrit dans /tmp puis chargé via file://.",
    },
    htmlPath: {
      type: "string",
      description:
        "Chemin vers un fichier HTML local à rendre (chargé via file://). Doit rester dans le périmètre du projet courant : son dossier, ses sous-projets liés ou son /tmp (sinon refus).",
    },
    width: {
      type: "number",
      description: "Largeur de la fenêtre (viewport). Défaut : 1440.",
    },
    height: {
      type: "number",
      description: "Hauteur de la fenêtre (viewport). Défaut : 900.",
    },
    timeoutMs: {
      type: "number",
      description: "Timeout d'exécution en millisecondes. Défaut : 15000.",
    },
  },
} satisfies JSONSchema;

// ─── Extension Entry Point ──────────────────────────────
export default function (pi: ExtensionAPI) {
  console.log("[web-screenshot] Extension loaded, registering web_screenshot tool...");

  // Tool GLOBAL : s'assurer qu'il est actif dans toutes les sessions.
  pi.on("session_start", () => {
    try {
      const active = pi.getActiveTools();
      if (!active.includes("web_screenshot")) {
        pi.setActiveTools([...active, "web_screenshot"]);
        console.log("[web-screenshot] Added web_screenshot to active tools");
      }
    } catch (e: any) {
      console.error("[web-screenshot] Failed to activate tool:", e.message);
    }
  });

  pi.registerTool({
    name: "web_screenshot",
    label: "Web Screenshot",
    description:
      "Capture un RENDU et le renvoie en image au LLM : un mockup HTML inline, une page " +
      "locale du projet, ou une URL — POUR VÉRIFIER CE RENDU (mise en page, CSS, élément " +
      "visuel) ou pour MONTRER la capture au user. Ce n'est PAS un moyen de LECTURE : " +
      "pour lire du texte ou une documentation, y compris une source distante, utilisez " +
      "Libry (librarian_search, puis librarian_archive) — lire par capture est lent, " +
      "coûteux et imprécis.",
    promptSnippet:
      "Screenshot a RENDER (HTML mockup, local page, URL) to verify or show it — never to read text (use Libry)",
    promptGuidelines: [
      "Utilisez web_screenshot pour VÉRIFIER un RENDU (mockup HTML, page locale du projet, URL pour constater un rendu) ou pour MONTRER une capture au user.",
      "Pour LIRE du texte ou une documentation : utilisez Libry (librarian_search, puis librarian_archive) — jamais web_screenshot, qui est lent, coûteux et imprécis pour du texte.",
      "Passez du HTML inline via le paramètre html, un fichier via htmlPath, ou une URL via url.",
      "htmlPath doit rester dans le périmètre du projet (son dossier, ses sous-projets liés, son /tmp) ; url n'accepte que http(s).",
      "Ajustez width/height pour contrôler la taille du viewport (défaut 1440x900).",
    ],
    parameters,
    async execute(
      _toolCallId: string,
      params: {
        url?: string;
        html?: string;
        htmlPath?: string;
        width?: number;
        height?: number;
        timeoutMs?: number;
      },
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: any
    ) {
      const width = clampInt(params.width, DEFAULT_WIDTH, MIN_DIMENSION, MAX_DIMENSION);
      const height = clampInt(params.height, DEFAULT_HEIGHT, MIN_DIMENSION, MAX_DIMENSION);
      const timeoutMs = clampInt(params.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);

      // 1) Détection du binaire — message d'erreur ACTIONNABLE si absent.
      const bin = detectChromium();
      if (!bin) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                "Chromium not found — add to Dockerfile: apt-get install -y chromium",
            },
          ],
          details: {},
        };
      }

      // 2) Déterminer la cible (url / html / htmlPath).
      let target: string;
      // Déclarés hors du `try` pour que le `finally` puisse TOUJOURS nettoyer.
      let tempHtmlPath: string | null = null;
      let outPath = ""; // chemin du PNG temporaire (nettoyé dans le `finally`)
      // cwd du projet courant : sert au périmètre de capture ET au rattachement.
      const cwd = typeof ctx?.cwd === "string" ? ctx.cwd : "";
      try {
        if (params.html) {
          tempHtmlPath = `/tmp/web-screenshot-${Date.now()}.html`;
          writeFileSync(tempHtmlPath, params.html, "utf-8");
          target = `file://${tempHtmlPath}`;
        } else if (params.htmlPath) {
          // REFUS EXPLICITE si le fichier sort du périmètre du projet courant.
          const scopeProjectId = resolveProjectIdFromCwd(cwd);
          const verdict = checkScreenshotPath(params.htmlPath, cwd, scopeProjectId);
          if (!verdict.allowed) {
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    `web_screenshot: refused — htmlPath "${params.htmlPath}" is outside this project's disk sandbox. ` +
                    `Only the project directory, its linked sub-projects and its own /tmp can be captured ` +
                    `(a symlink pointing outside is refused too). Nothing was rendered. ` +
                    "Use html for inline markup, or a relative path inside the project.",
                },
              ],
              details: {},
            };
          }
          target = pathToFileURL(verdict.path).href;
        } else if (params.url) {
          // REFUS EXPLICITE de tout ce qui n'est pas http(s) (`file://` en tête).
          if (!isAllowedScreenshotUrl(params.url)) {
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    `web_screenshot: refused — url "${params.url}" is not an http(s) URL. ` +
                    `Only http:// and https:// pages can be captured; file://, data: and other schemes are blocked. ` +
                    `For a local page of this project use htmlPath, for inline markup use html.`,
                },
              ],
              details: {},
            };
          }
          target = params.url;
        } else {
          return {
            content: [
              {
                type: "text" as const,
                text:
                  "web_screenshot : fournir au moins un des paramètres url, html ou htmlPath.",
              },
            ],
            details: {},
          };
        }

        // 3) Capture du screenshot.
        outPath = `/tmp/web-screenshot-${Date.now()}-${randomUUID()}.png`;
        const ok = await captureScreenshot(bin, target, outPath, width, height, timeoutMs);
        if (!ok || !existsSync(outPath)) {
          return {
            content: [
              {
                type: "text" as const,
                text: `web_screenshot : échec de la capture (binaire=${bin}, cible=${target}).`,
              },
            ],
            details: {},
          };
        }

        // 4) Lire le PNG, encoder en base64, retourner en image.
        const buffer = readFileSync(outPath);
        const base64 = buffer.toString("base64");
        const size = buffer.length;

        // 4bis) Uploader le PNG comme attachment Pi-Web pour que l'UTILISATEUR
        // puisse le voir dans son browser (URL cliquable) sans commande docker.
        // BUG12 : le projectId est l'UUID résolu par le pont backend — si la
        // résolution échoue, on n'enregistre RIEN (pas d'id inventé) et on le dit.
        const projectId = resolveProjectIdFromCwd(cwd);
        if (!projectId) {
          console.warn(
            `[web-screenshot] Attachment NON enregistré : projectId introuvable pour cwd="${cwd}" (pont __piWebResolveProjectIdByCwd__ absent ou sans correspondance)`
          );
        }
        const attachment = projectId ? uploadScreenshotAsAttachment(outPath, projectId) : null;

        // 4ter) Injecter la miniature dans le fil du chat (route interne,
        // échec silencieux — le LLM a déjà l'image base64 dans le tool result).
        if (attachment && projectId) {
          const targetDesc = params.url || tempHtmlPath || params.htmlPath || "inline html";
          await injectScreenshotToChat(
            attachment.id,
            cwd,
            projectId,
            `📸 Web screenshot ${width}×${height} — ${targetDesc}`
          );
        }

        const text = attachment
          ? `Screenshot ${width}x${height} (${size} bytes) — fichier temporaire: ${outPath} (supprimé après envoi)\n` +
            `Attachment: ${attachment.id}\n` +
            `Ouvrir dans le navigateur: ${attachment.url}`
          : `Screenshot ${width}x${height} (${size} bytes) — fichier temporaire: ${outPath} (supprimé après envoi) (attachment non enregistré : projectId du projet introuvable pour ce cwd — l'image reste dans le tool result)`;

        return {
          content: [
            { type: "text" as const, text },
            { type: "image" as const, data: base64, mimeType: "image/png" },
          ],
          details: {},
        };
      } catch (e: any) {
        return {
          content: [
            {
              type: "text" as const,
              text: `web_screenshot : erreur — ${e?.message || String(e)}`,
            },
          ],
          details: {},
        };
      } finally {
        // 5) Nettoyage : HTML temporaire ET PNG de /tmp (déjà encodé en base64
        // et uploadé ci-dessus). Sans cela, /tmp croissait à chaque capture.
        if (tempHtmlPath) {
          try {
            unlinkSync(tempHtmlPath);
          } catch {
            /* déjà supprimé */
          }
        }
        if (outPath) {
          try {
            unlinkSync(outPath);
          } catch {
            /* déjà supprimé (échec de capture) */
          }
        }
      }
    },
  });
}
