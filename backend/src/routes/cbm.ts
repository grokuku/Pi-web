import { Router, type Request, type Response } from "express";
import { existsSync, readdirSync, statSync, readFileSync, realpathSync } from "fs";
import { execFile } from "child_process";
import { promisify } from "util";
import { join, extname, basename, relative, resolve } from "path";
import { isPathAllowed } from "../utils/path-security.js";

// Chemin du binaire : SOURCE DE VÉRITÉ UNIQUE dans backend/src/pi/cbm-bin.ts.
// Le binaire est EMBARQUÉ DANS L'IMAGE (/opt/cbm/bin, hors volume /app/.data) et
// surchargeable par CBM_BIN_PATH. Ne jamais recopier de littéral ici.
import { CBM_BIN_PATH as BIN_PATH } from "../pi/cbm-bin.js";
import { getLinkedSubprojectsByCwd, getProject } from "../projects/manager.js";
import {
  CbmReindexInProgressError,
  isLinkedCwd,
  reindexCbm,
  resolveCbmReindexTargets,
} from "../pi/cbm-reindex.js";

const router = Router();

// ⚠️ JAMAIS d'`execSync` dans ce module : tous les handlers sont sur le chemin
// d'une requête HTTP, et un `execSync` bloquerait la boucle d'événements du
// serveur entier (streaming WebSocket des sessions LLM compris) pendant toute
// la durée de la commande (jusqu'à 13 s ici).
const execFileAsync = promisify(execFile);

/**
 * Extrait « 0.11.0 » de la sortie de `--version` (« codebase-memory-mcp 0.11.0 »).
 */
function parseVersion(output: string): string | null {
  const m = output.trim().match(/v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
  return m ? m[1] : null;
}

/**
 * Version du binaire installé (null s'il est absent ou illisible).
 *
 * IMPORTANT : on interroge `--version` (≈25 ms, sortie « codebase-memory-mcp
 * 0.11.0 ») et NON `version`. Cette dernière sous-commande, sur 0.11.0, lance
 * une activation de daemon : elle prend ~7 s et n'écrit RIEN sur stdout → avec
 * l'ancien timeout de 5 s, `getCbmVersion()` renvoyait toujours null et
 * `/api/cbm/status` annonçait `installed:false` même binaire installé et
 * serveur actif sur 9749 (le modal « Graphe 3D » affichait « Serveur non
 * démarré » pour tous les projets).
 */
async function getCbmVersion(): Promise<string | null> {
  if (!existsSync(BIN_PATH)) return null;
  try {
    // `execFile` (sans shell) : même timeout, sans bloquer la boucle
    // d'événements. Le chemin n'a plus besoin d'être quoté (aucun shell).
    const { stdout } = await execFileAsync(BIN_PATH, ["--version"], {
      timeout: 10_000,
      encoding: "utf-8",
    });
    return parseVersion(String(stdout));
  } catch {
    return null;
  }
}

/**
 * Check if the CBM HTTP server is running on port 9749.
 *
 * Ping asynchrone (fetch local) plutôt que `curl` via `execSync` : l'ancien
 * code bloquait le serveur jusqu'à 3 s. Les sémantiques sont conservées :
 * 200 (racine servie) et 404 (serveur vivant sans route racine) = vivant,
 * 1 s de plafond comme l'ancien `curl --max-time 1`.
 */
async function isServerRunning(): Promise<boolean> {
  try {
    const res = await fetch("http://127.0.0.1:9749/", { signal: AbortSignal.timeout(1_000) });
    // Libère la socket (on ne consomme pas le corps).
    await res.body?.cancel().catch(() => undefined);
    return res.status === 200 || res.status === 404; // 404 = serveur vivant, pas de route racine
  } catch {
    return false;
  }
}

// GET /api/cbm/status — version installée + état du serveur
router.get("/status", async (_req: Request, res: Response) => {
  try {
    // `installed` ne dépend QUE de la présence du binaire : une lecture de
    // version ratée ne doit JAMAIS faire passer un binaire installé pour
    // absent (l'UI en déduisait « Serveur non démarré » alors que 9749
    // répondait). `running` est évalué indépendamment.
    const installed = existsSync(BIN_PATH);
    // Les deux sondes sont indépendantes : on les lance de front (asynchrone).
    const [version, running] = installed
      ? await Promise.all([getCbmVersion(), isServerRunning()])
      : [null, false];

    // IndexedProjects (jauge) : rafraîchir le registre CBM du process AVANT de
    // lire les stats. Best-effort et no-op si déjà rafraîchi récemment : sans
    // ce pont, le compteur restait à 0 entre deux appels cbm_* (le registre
    // root_path → nom n'était alimenté qu'à la première résolution).
    // Plafonné à 3 s : un serveur CBM lent ne doit pas bloquer /api/cbm/status.
    try {
      const refreshRegistry = (globalThis as any).__cbmRefreshProjectRegistry;
      if (typeof refreshRegistry === "function") {
        await Promise.race([
          Promise.resolve(refreshRegistry()).catch(() => undefined),
          new Promise<void>((resolve) => {
            setTimeout(resolve, 3_000).unref();
          }),
        ]);
      }
    } catch {
      /* observabilité best-effort : ne bloque jamais la route */
    }

    // Compteurs cumulés persistés : flush throttlé (écriture best-effort dans
    // .data/cbm-stats.json) puis lecture de la vue FRAÎCHE. L'absence
    // d'extension (démarrage, tests) → cumulative: null.
    try {
      const flush = (globalThis as any).__cbmFlushStats;
      if (typeof flush === "function") flush();
    } catch {
      /* ignore */
    }
    let cumulative: unknown = null;
    try {
      const view = (globalThis as any).__cbmCumulativeView;
      if (typeof view === "function") cumulative = view();
    } catch {
      /* ignore */
    }

    res.json({
      installed,
      version,
      running,
      binaryPath: installed ? BIN_PATH : null,
      // Usage stats from the extension (tracked per CBM tool call). `since` et
      // `indexedProjects` ne concernent que la session courante.
      usage: (globalThis as any).__cbmUsageStats || null,
      // Échecs CBM (par tool + par motif) — observabilité de l'adoption de CBM.
      failures: (globalThis as any).__cbmFailureStats || null,
      // Vue CUMULÉE persistée (.data/cbm-stats.json) : survit aux redémarrages,
      // permettant de suivre l'adoption de CBM dans le temps. Exclut la jauge
      // `indexedProjects` et l'anneau `recent` (non cumulables).
      cumulative,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/cbm/reindex — (ré)indexation CBM À LA DEMANDE du projet courant.
//
// Bouton « Mettre à jour CBM » du GitPanel. Le `projectId` est OBLIGATOIRE
// (jamais deviné : 400 sinon). En mode LIÉ (storage === "linked" ou marqueur
// `.pi-web-linked` dans le cwd), on indexe CHAQUE sous-projet à sa racine
// réelle (CBM ne suit pas les symlinks) ; sinon le projet seul.
//
// Synchrone côté HTTP (le bouton montre « en cours… » puis le compte-rendu) :
// une seule indexation à la fois dans le process → 409 sinon.
// Contrat d'erreur : texte ANGLAIS + `code` (docs/api-errors.md).
router.post("/reindex", async (req: Request, res: Response) => {
  const projectId = typeof req.body?.projectId === "string" ? req.body.projectId.trim() : "";
  if (!projectId) {
    return res.status(400).json({ error: "projectId is required", code: "CBM_PROJECT_ID_REQUIRED" });
  }
  const project = getProject(projectId);
  if (!project) {
    return res.status(404).json({ error: "Project not found", code: "CBM_PROJECT_NOT_FOUND" });
  }
  if (!existsSync(BIN_PATH)) {
    return res.status(503).json({
      error: `codebase-memory-mcp binary not found at ${BIN_PATH}`,
      code: "CBM_BINARY_NOT_FOUND",
    });
  }
  try {
    const linked = project.storage === "linked" || isLinkedCwd(project.cwd);
    const subs = linked ? getLinkedSubprojectsByCwd(project.cwd) : [];
    const targets = resolveCbmReindexTargets(project, linked, subs);
    if (targets.length === 0) {
      // Workspace lié sans sous-projet résolu (liens cassés / non déclarés) :
      // indexer le dossier de symlinks produirait un graphe VIDE.
      return res.status(400).json({
        error: linked
          ? "Linked project has no resolvable sub-project to index"
          : "Project has no directory to index",
        code: linked ? "CBM_LINKED_NO_SUBPROJECTS" : "CBM_PROJECT_CWD_MISSING",
      });
    }
    const report = await reindexCbm(project.id, targets, linked);
    if (!report.ok) {
      // Compte-rendu COMPLET joint (par cible) : le premier échec donne le texte.
      const firstFailure = report.targets.find((t) => !t.ok);
      return res.status(502).json({
        error: `CBM indexing failed: ${firstFailure?.error || "unknown error"}`,
        code: "CBM_REINDEX_FAILED",
        report,
      });
    }
    res.json(report);
  } catch (e: any) {
    if (e instanceof CbmReindexInProgressError) {
      return res.status(409).json({
        error: "A CBM reindex is already running",
        code: "CBM_REINDEX_IN_PROGRESS",
      });
    }
    res.status(500).json({ error: e.message });
  }
});

// ── Excluded directories (same as the HTML page) ────────────
const EXCLUDED_DIRS = new Set([
  ".git", ".svn", "node_modules", "bower_components", "vendor", "packages",
  "__pycache__", ".pytest_cache", ".ruff_cache", ".tox", "venv", ".venv",
  "env", ".env", "virtualenv", "dist", "build", "out", "target", ".turbo",
  ".next", ".nuxt", ".svelte-kit", ".cache", "coverage", ".idea", ".vscode",
  ".vs", ".gradle", "Pods", "bin", "obj", "Debug", "Release",
]);

const BINARY_EXTS = new Set([
  "png","jpg","jpeg","gif","webp","bmp","ico","mp3","wav","ogg","flac",
  "mp4","avi","mov","webm","mkv","pdf","doc","docx","xls","xlsx",
  "zip","tar","gz","bz2","xz","rar","7z","tgz","zst","deb","rpm","dmg",
  "iso","jar","war","ear","apk","exe","dll","so","dylib","o","a","lib",
  "pyc","pyo","class","wasm","woff","woff2","ttf","otf","eot",
  "ico","svg","eot","ttf","otf","woff","woff2",
]);

const ASSET_EXTS = new Set([
  "png","jpg","jpeg","gif","webp","bmp","ico","tiff","avif","svg",
  "mp3","wav","ogg","flac","aac","m4a","opus","mid","midi",
  "mp4","avi","mov","webm","mkv","flv","wmv","m4v","3gp",
  "woff","woff2","ttf","otf","eot",
  "pdf","doc","docx","xls","xlsx","ppt","pptx","odt","ods","odp","epub",
]);

const CONFIG_NAMES = new Set([
  "package.json", "tsconfig.json", "dockerfile", "makefile", "gnumakefile",
  ".gitignore", ".editorconfig", ".env", "docker-compose.yml", "vite.config.ts",
  "tailwind.config.js", "postcss.config.js", ".prettierrc", ".eslintrc",
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "gemfile", "rakefile",
  "procfile", "cmakelists.txt",
]);

const LANG_MAP: Record<string, string> = {
  ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript",
  mjs: "JavaScript", cjs: "JavaScript", py: "Python", pyw: "Python",
  rb: "Ruby", rs: "Rust", go: "Go", java: "Java", kt: "Kotlin",
  c: "C", h: "C", cpp: "C++", cc: "C++", hpp: "C++", cs: "C#",
  swift: "Swift", php: "PHP", html: "HTML", htm: "HTML",
  css: "CSS", scss: "SCSS", sass: "Sass", less: "Less",
  vue: "Vue", svelte: "Svelte", json: "JSON", yaml: "YAML", yml: "YAML",
  toml: "TOML", xml: "XML", md: "Markdown", mdx: "Markdown",
  sql: "SQL", sh: "Shell", bash: "Shell", zsh: "Shell",
  ps1: "PowerShell", lua: "Lua", r: "R", scala: "Scala",
  dart: "Dart", zig: "Zig", nim: "Nim",
  ex: "Elixir", exs: "Elixir", erl: "Erlang", hs: "Haskell",
  clj: "Clojure", cljs: "Clojure", elm: "Elm",
  tf: "Terraform", gradle: "Gradle", proto: "Protobuf",
  graphql: "GraphQL", gql: "GraphQL",
  ini: "INI", cfg: "INI", conf: "INI",
  lock: "Lockfile", log: "Log", gitignore: "Git",
};

function detectLang(name: string): string {
  const ext = extname(name).toLowerCase().slice(1);
  if (LANG_MAP[ext]) return LANG_MAP[ext];
  const lower = name.toLowerCase();
  if (lower === "dockerfile") return "Dockerfile";
  if (lower === "makefile") return "Makefile";
  if (lower.startsWith(".env")) return "Env";
  return "Unknown";
}

function isCodeFile(name: string): boolean {
  const ext = extname(name).toLowerCase().slice(1);
  if (!ext) return false;
  if (BINARY_EXTS.has(ext)) return false;
  const lang = detectLang(name);
  return lang !== "Unknown" || false;
}

function walkDir(dirPath: string, basePath: string): any[] {
  const results: any[] = [];
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dirPath, entry.name);
      const relPath = relative(basePath, fullPath);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        results.push(...walkDir(fullPath, basePath));
      } else if (entry.isFile()) {
        try {
          const stats = statSync(fullPath);
          const isAsset = ASSET_EXTS.has(extname(entry.name).toLowerCase().slice(1));
          const isConfig = CONFIG_NAMES.has(entry.name.toLowerCase()) ||
            entry.name.toLowerCase().startsWith(".git") ||
            entry.name.toLowerCase().endsWith(".lock");
          const isCode = !isAsset && !isConfig && isCodeFile(entry.name);
          let lines = 0, blankLines = 0;
          if (isCode && stats.size < 2 * 1024 * 1024) {
            try {
              const content = readFileSync(fullPath, "utf-8");
              const allLines = content.split("\n");
              lines = allLines.length;
              blankLines = allLines.filter(l => l.trim() === "").length;
            } catch {}
          }
          results.push({
            path: relPath,
            name: entry.name,
            extension: extname(entry.name).toLowerCase().slice(1) || "—",
            lang: detectLang(entry.name),
            lines,
            blankLines,
            codeLines: lines - blankLines,
            size: stats.size,
            category: isAsset ? "asset" : isConfig ? "config" : isCode ? "code" : "other",
          });
        } catch {}
      }
    }
  } catch {}
  return results;
}

// POST /api/cbm/code-stats — scan a project directory and return code stats
router.post("/code-stats", (req: Request, res: Response) => {
  try {
    const { path: projectPath } = req.body as { path?: string };
    if (!projectPath) return res.status(400).json({ error: "path is required" });

    // Sécurité : ne scanner que des chemins explicitement autorisés.
    // isPathAllowed résout les liens symboliques avant de comparer aux racines.
    const resolved = resolve(projectPath);
    if (!isPathAllowed(resolved)) {
      return res.status(403).json({ error: "Access denied" });
    }
    if (!existsSync(resolved)) return res.status(404).json({ error: "Path not found" });

    // Parcourir le chemin réel (et non le chemin lexical) pour éviter qu'un
    // symlink racine ne soit suivi vers un emplacement hors racine autorisée.
    const realRoot = realpathSync(resolved);
    const start = Date.now();
    const files = walkDir(realRoot, realRoot);

    // Group by language (code only)
    const langStats: Record<string, { files: number; lines: number; blank: number; codeLines: number }> = {};
    files.filter(f => f.category === "code").forEach(f => {
      if (!langStats[f.lang]) langStats[f.lang] = { files: 0, lines: 0, blank: 0, codeLines: 0 };
      langStats[f.lang].files++;
      langStats[f.lang].lines += f.lines;
      langStats[f.lang].blank += f.blankLines;
      langStats[f.lang].codeLines += f.codeLines;
    });

    const codeFiles = files.filter(f => f.category === "code");
    const assetFiles = files.filter(f => f.category === "asset");
    const configFiles = files.filter(f => f.category === "config");

    res.json({
      totalCodeFiles: codeFiles.length,
      totalLines: codeFiles.reduce((s, f) => s + f.lines, 0),
      totalCodeLines: codeFiles.reduce((s, f) => s + f.codeLines, 0),
      totalBlank: codeFiles.reduce((s, f) => s + f.blankLines, 0),
      totalSize: files.reduce((s, f) => s + f.size, 0),
      langStats: Object.entries(langStats)
        .sort(([, a], [, b]) => b.lines - a.lines)
        .map(([lang, stats]) => ({ lang, ...stats })),
      topFiles: codeFiles
        .sort((a, b) => b.lines - a.lines)
        .slice(0, 15)
        .map(f => ({ path: f.path, name: f.name, lang: f.lang, lines: f.lines, size: f.size })),
      files: files.map(f => ({
        path: f.path, name: f.name, extension: f.extension,
        lang: f.lang, lines: f.lines, size: f.size, category: f.category,
      })),
      excludedDirs: [...EXCLUDED_DIRS],
      scanTimeMs: Date.now() - start,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;