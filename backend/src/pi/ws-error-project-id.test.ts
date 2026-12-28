/**
 * ③ étanchéité (correctif 2026-12-28) : le frontend EXIGE un `projectId` sur
 * les trames WS `error` ET `pi_command_result` (absent ou étranger ⇒
 * `console.warn` + trame ignorée). Une erreur émise sans `projectId` par le
 * backend est donc SILENCIEUSE pour l'utilisateur.
 *
 * Ces tests verrouillent la contrepartie backend : CHAQUE émission `error` /
 * `pi_command_result` de `backend/src/index.ts` porte le projectId à portée
 * (celui du message, de la requête ou de la session — JAMAIS deviné : ni un
 * `ws.projectId` collant, ni un abonnement du socket).
 *
 * Exemptions, et elles seules :
 *   - les refus `PROJECT_ID_REQUIRED` (requireProjectId / getValidatedProject) :
 *     émis précisément quand le message ne portait AUCUN projectId ;
 *   - la branche « pas de projectId » du catch global (`ws.on("message")`), qui
 *     n'a de projectId que si le message analysé en portait un (JSON invalide
 *     ⇒ aucun projet joignable).
 *
 * Analyse statique de la source (même approche que project-id-no-fallback).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SOURCE = readFileSync(fileURLToPath(new URL("../index.ts", import.meta.url)), "utf8");

/** Longueur max de la fenêtre : une trame JSON est inline dans la source. */
const WINDOW = 400;

interface Site {
  line: number;
  window: string;
}

/**
 * La trame porte-t-elle une CLÉ `projectId` ? Un simple `includes("projectId")`
 * ne suffit pas : le texte « projectId is required » des refus contient le mot.
 */
function hasProjectIdKey(window: string): boolean {
  return /projectId\s*[:,}]/.test(window);
}

/**
 * Occurrences d'un motif, chacune avec la fenêtre de source qui la suit —
 * fenêtre coupée à la trame suivante (`type: "`) pour qu'un site fautif ne
 * puisse pas se « cacher » derrière le projectId de son voisin.
 */
function sitesOf(needle: string): Site[] {
  const sites: Site[] = [];
  let from = 0;
  for (;;) {
    const idx = SOURCE.indexOf(needle, from);
    if (idx === -1) break;
    from = idx + needle.length;
    const next = SOURCE.indexOf('type: "', from);
    const end = Math.min(idx + WINDOW, next === -1 ? SOURCE.length : next);
    sites.push({
      line: SOURCE.slice(0, idx).split("\n").length,
      window: SOURCE.slice(idx, end),
    });
  }
  return sites;
}

describe("trames WS `error` — projectId obligatoire (sauf refus PROJECT_ID_REQUIRED)", () => {
  const sites = sitesOf('type: "error"');

  it("l'inventaire n'est pas vide (le scan trouve bien les émissions)", () => {
    expect(sites.length).toBeGreaterThanOrEqual(15);
  });

  it("aucune trame error sans projectId hors exemptions explicites", () => {
    const sansProjectId = sites.filter((s) => !hasProjectIdKey(s.window));
    const refus = sansProjectId.filter((s) => s.window.includes('code: "PROJECT_ID_REQUIRED"'));
    const catchGlobal = sansProjectId.filter((s) => s.window.includes("errorMessage"));
    const fautives = sansProjectId.filter((s) => !refus.includes(s) && !catchGlobal.includes(s));
    expect(
      fautives.map((s) => `index.ts:${s.line}`),
      "trame `error` émise sans projectId ⇒ ignorée en silence par le frontend",
    ).toEqual([]);
    // Exactement les deux helpers de garde (requireProjectId / getValidatedProject).
    expect(refus.length, refus.map((s) => `index.ts:${s.line}`).join(", ")).toBe(2);
    // Exactement la branche « pas de projectId » du catch global (l'autre
    // branche du ternaire, elle, porte `projectId: msgProjectId`).
    expect(catchGlobal.length, catchGlobal.map((s) => `index.ts:${s.line}`).join(", ")).toBe(1);
  });

  it("le catch global joint le projectId DU MESSAGE analysé (jamais celui du socket)", () => {
    const catchSites = sites.filter((s) => s.window.includes("errorMessage"));
    expect(catchSites.length).toBe(2);
    // Le projectId remonté vient du message analysé dans le try.
    expect(SOURCE).toContain(
      'msgProjectId = typeof msg?.projectId === "string" && msg.projectId ? msg.projectId : null;',
    );
    // ... et il est bien joint à la trame quand il existe.
    expect(SOURCE).toContain("? { type: \"error\", projectId: msgProjectId, error: errorMessage }");
  });
});

describe("trame WS `pi_command_result` — projectId obligatoire", () => {
  it("chaque pi_command_result porte projectId (le frontend l'exige)", () => {
    const sites = sitesOf('type: "pi_command_result"');
    expect(sites.length).toBeGreaterThanOrEqual(1);
    for (const s of sites) {
      expect(hasProjectIdKey(s.window), `index.ts:${s.line}`).toBe(true);
    }
  });
});
