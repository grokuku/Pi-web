/**
 * web-screenshot-perimeter.test.ts — PÉRIMÈTRE de l'outil `web_screenshot`.
 *
 * Trou d'isolation refermé ici : Chromium tourne CÔTÉ HÔTE, hors bac à sable
 * bwrap. `htmlPath` était passé tel quel à `file://path.resolve(...)` et `url`
 * était utilisé brut — un agent pouvait donc capturer
 * `/projects/<autre projet>/…` ou `file:///app/.data/…`, et « lire » ce qui
 * était rendu (canal de fuite inter-projets constaté : deux projets non liés
 * produisaient des captures identiques).
 *
 * Correctif verrouillé par ce fichier :
 *   - `htmlPath` : MÊME périmètre que la barrière B (backend/src/pi/fs-guard.ts
 *     → `checkFsPath`), calculé par les mêmes fonctions (`buildIsolationTarget`
 *     + `isolationRoots`) — donc une seule règle, pas de divergence ;
 *   - `url` : http(s) uniquement (`file:`, `data:`, `javascript:` refusés) ;
 *   - refus EXPLICITE (message texte), jamais silencieux ;
 *   - l'usage normal reste intact (HTML inline, http(s), htmlPath du projet).
 *
 * L'extension n'est pas importée statiquement (elle vit hors du rootDir du
 * backend) : on l'importe par chemin ABSOLU (même patron que
 * memory-service.test.ts), et on exécute ses fonctions réelles.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Verdict = { allowed: boolean; path: string };
let ext: {
  isAllowedScreenshotUrl: (raw: string) => boolean;
  checkScreenshotPath: (rawPath: string, cwd: string, projectId: string | null) => Verdict;
};
let source: string;

// Dossiers de test HORS de /tmp : `/tmp/…` est légitimement réécrit vers le
// /tmp propre du projet (c'est le bac à sable), ce qui masquerait le contrôle.
let root: string;
let projectA: string;
let projectB: string;

beforeAll(async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const extPath = path.resolve(here, "../../../extensions/web-screenshot/index.ts");
  ext = (await import(extPath)) as typeof ext;
  source = (await import("node:fs")).readFileSync(extPath, "utf8");

  root = mkdtempSync("/var/tmp/pi-web-shot-test-");
  projectA = path.join(root, "projetA");
  projectB = path.join(root, "projetB");
  mkdirSync(projectA, { recursive: true });
  mkdirSync(projectB, { recursive: true });
  writeFileSync(path.join(projectA, "page.html"), "<h1>A</h1>", "utf-8");
  writeFileSync(path.join(projectB, "secret.html"), "<h1>B</h1>", "utf-8");
  // Lien symbolique DANS le projet qui pointe DEHORS : doit être refusé.
  symlinkSync(path.join(projectB, "secret.html"), path.join(projectA, "lien-sortant.html"));
});

afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    /* nettoyage best-effort */
  }
});

describe("htmlPath — périmètre du projet courant (règle de la barrière B)", () => {
  it("un fichier DU projet est autorisé (chemin résolu)", () => {
    const verdict = ext.checkScreenshotPath("page.html", projectA, null);
    expect(verdict.allowed).toBe(true);
    expect(verdict.path).toBe(path.join(projectA, "page.html"));
  });

  it("un chemin absolu du projet est autorisé", () => {
    const verdict = ext.checkScreenshotPath(path.join(projectA, "page.html"), projectA, null);
    expect(verdict.allowed).toBe(true);
  });

  it("un fichier d'un AUTRE projet est refusé (relatif et absolu)", () => {
    expect(ext.checkScreenshotPath(path.join(projectB, "secret.html"), projectA, null).allowed).toBe(false);
    expect(ext.checkScreenshotPath("../projetB/secret.html", projectA, null).allowed).toBe(false);
  });

  it("un lien symbolique sortant est refusé (résolution réelle)", () => {
    const verdict = ext.checkScreenshotPath("lien-sortant.html", projectA, null);
    expect(verdict.allowed).toBe(false);
  });

  it("`/tmp/…` est réécrit vers le /tmp propre du projet (aligné sur bash)", () => {
    const verdict = ext.checkScreenshotPath("/tmp/rapport.html", projectA, null);
    expect(verdict.allowed).toBe(true);
    expect(verdict.path).toContain("/var/tmp/pi-web-iso/");
    expect(verdict.path.endsWith("rapport.html")).toBe(true);
  });

  it("cwd vide ⇒ périmètre réduit au dossier courant du process (aucune fuite)", () => {
    // Fail-closed : un fichier d'un autre projet reste refusé même sans cwd.
    expect(ext.checkScreenshotPath(path.join(projectB, "secret.html"), "", null).allowed).toBe(false);
  });
});

describe("url — http(s) uniquement", () => {
  it("accepte http et https", () => {
    expect(ext.isAllowedScreenshotUrl("https://example.com/page")).toBe(true);
    expect(ext.isAllowedScreenshotUrl("http://localhost:3000/index.html")).toBe(true);
  });

  it("refuse file://, data:, javascript:, ftp: et les chemins nus", () => {
    expect(ext.isAllowedScreenshotUrl(`file://${projectB}/secret.html`)).toBe(false);
    expect(ext.isAllowedScreenshotUrl("file:///etc/passwd")).toBe(false);
    expect(ext.isAllowedScreenshotUrl("data:text/html,<h1>x</h1>")).toBe(false);
    expect(ext.isAllowedScreenshotUrl("javascript:alert(1)")).toBe(false);
    expect(ext.isAllowedScreenshotUrl("ftp://example.com/x")).toBe(false);
    expect(ext.isAllowedScreenshotUrl(path.join(projectB, "secret.html"))).toBe(false);
    expect(ext.isAllowedScreenshotUrl("/etc/passwd")).toBe(false);
  });
});

describe("câblage de l'extension (aucun contournement)", () => {
  it("le garde-fou vient de fs-guard.ts (même règle que read/write)", () => {
    expect(source).toMatch(/import \{ checkFsPath \} from "\.\.\/\.\.\/backend\/src\/pi\/fs-guard\.js"/);
    expect(source).toMatch(/import \{ buildIsolationTarget, isolationRoots \} from "\.\.\/\.\.\/backend\/src\/utils\/isolation\.js"/);
    expect(source).toMatch(/roots: isolationRoots\(target\)/);
  });

  it("la branche htmlPath passe par checkScreenshotPath et refuse explicitement", () => {
    // L'ancien comportement (chemin brut, sans contrôle) ne doit pas revenir.
    expect(source).not.toMatch(/target = `file:\/\/\$\{path\.resolve\(params\.htmlPath\)\}`/);
    expect(source).toMatch(/else if \(params\.htmlPath\) \{[\s\S]{0,400}checkScreenshotPath\(params\.htmlPath, cwd, scopeProjectId\)/);
    expect(source).toMatch(/if \(!verdict\.allowed\) \{[\s\S]{0,900}web_screenshot: refused/);
  });

  it("la branche url refuse tout schéma non http(s)", () => {
    expect(source).not.toMatch(/else if \(params\.url\) \{\s*target = params\.url;/);
    expect(source).toMatch(/else if \(params\.url\) \{[\s\S]{0,400}isAllowedScreenshotUrl\(params\.url\)/);
  });

  it("HTML inline inchangé (fichier temporaire + file://)", () => {
    expect(source).toMatch(/tempHtmlPath = `\/tmp\/web-screenshot-\$\{Date\.now\(\)\}\.html`/);
    expect(source).toMatch(/target = `file:\/\/\$\{tempHtmlPath\}`/);
  });
});
