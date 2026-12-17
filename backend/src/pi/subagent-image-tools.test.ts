/**
 * subagent-image-tools.test.ts — `generer_image` / `consulter_workflow` : OÙ ils
 * sont enregistrés et QUI les voit (LOT 5, décision utilisateur 7).
 *
 * DÉCISION : les 2 outils de génération d'images sont des tools d'EXTENSION
 * (`extensions/image-generation/index.ts`). Ils doivent être disponibles pour
 *   - la session PRINCIPALE (mode code) : `toolsForMode` prend TOUS les tools
 *     d'extension du registre — donc rien à câbler, vérifié ici ;
 *   - le rôle `execute` de l'orchestrateur (barrière (a) : liste du rôle).
 * Ils ne doivent PAS être dans :
 *   - `HARNESS_TOOL_WHITELIST` (l'orchestrateur ne génère pas, il DÉLÈGUE) ;
 *   - les rôles `planning`, `review`, `integrate` (décision utilisateur 7).
 *
 * L'extension n'est pas importable depuis le backend (dépendance SDK, cf.
 * subagent-preview-tools.test.ts) : son câblage est verrouillé par une lecture
 * STATIQUE de sa source ; la LOGIQUE, elle, est testée dans
 * `images/tool-core.test.ts` (module pur importé ici).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { HARNESS_TOOL_WHITELIST, activeToolsForMode, toolsForMode } from "./tool-whitelist.js";
import {
  CONSULT_WORKFLOW_TOOL_NAME,
  GENERATE_IMAGE_TOOL_NAME,
} from "../images/tool-core.js";

const ORCHESTRATOR_SOURCE = readFileSync(
  fileURLToPath(new URL("../../../extensions/harness-orchestrator/index.ts", import.meta.url)),
  "utf8",
);
const EXTENSION_SOURCE = readFileSync(
  fileURLToPath(new URL("../../../extensions/image-generation/index.ts", import.meta.url)),
  "utf8",
);

const IMAGE_TOOL_NAMES = [GENERATE_IMAGE_TOOL_NAME, CONSULT_WORKFLOW_TOOL_NAME];
const ROLES: string[] = ["planning", "execute", "review", "integrate"];

/** Extrait les littéraux d'un tableau `const NAME: string[] = [ ... ];`. */
function readStringArrayConstant(name: string): string[] {
  const start = ORCHESTRATOR_SOURCE.indexOf(`const ${name}: string[] = [`);
  if (start < 0) return [];
  const end = ORCHESTRATOR_SOURCE.indexOf("];", start);
  return [...ORCHESTRATOR_SOURCE.slice(start, end).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const SPREADS: Record<string, string[]> = {
  IMAGE_TOOLS: readStringArrayConstant("IMAGE_TOOLS"),
  LIBRARY_TOOLS: readStringArrayConstant("LIBRARY_TOOLS"),
  CBM_TOOLS: readStringArrayConstant("CBM_TOOLS"),
  EXPLORATION_TOOLS: readStringArrayConstant("EXPLORATION_TOOLS"),
  PREVIEW_TOOLS: readStringArrayConstant("PREVIEW_TOOLS"),
};

/** Bloc source d'un rôle (`name: "<role>"` → rôle suivant). */
function roleSource(role: string): string {
  const start = ORCHESTRATOR_SOURCE.indexOf(`name: "${role}"`);
  if (start < 0) throw new Error(`Rôle ${role} introuvable dans l'extension`);
  const nextIndexes = ROLES.map((r) => ORCHESTRATOR_SOURCE.indexOf(`name: "${r}"`)).filter(
    (index) => index > start,
  );
  const end = nextIndexes.length > 0 ? Math.min(...nextIndexes) : ORCHESTRATOR_SOURCE.length;
  return ORCHESTRATOR_SOURCE.slice(start, end);
}

/** Liste `tools: [...]` d'un rôle, spreads développés. */
function roleTools(role: string): string[] {
  const match = roleSource(role).match(/tools: \[([\s\S]*?)\],/);
  if (!match) throw new Error(`Liste tools introuvable pour le rôle ${role}`);
  const tools: string[] = [];
  for (const part of match[1].split(",")) {
    const token = part.trim();
    if (!token) continue;
    const spread = token.match(/^\.\.\.([A-Z_]+)$/);
    if (spread) {
      tools.push(...(SPREADS[spread[1]] ?? []));
      continue;
    }
    tools.push(token.replace(/^"|"$/g, ""));
  }
  return tools;
}

// ── L'extension enregistre bien les 2 tools ────────────────────────────────

describe("extension image-generation — les 2 tools sont enregistrés", () => {
  it("registerTool pour generer_image ET consulter_workflow (noms du module partagé)", () => {
    expect(EXTENSION_SOURCE).toContain("pi.registerTool({");
    // Les noms viennent du module backend partagé (source unique, pas de littéral divergent).
    expect(EXTENSION_SOURCE).toContain("name: GENERATE_IMAGE_TOOL_NAME");
    expect(EXTENSION_SOURCE).toContain("name: CONSULT_WORKFLOW_TOOL_NAME");
    expect(EXTENSION_SOURCE).toContain(
      'import {\n  CONSULT_WORKFLOW_TOOL_NAME,\n  GENERATE_IMAGE_TOOL_NAME,',
    );
  });

  it("les paramètres exposés sont scene + format + workflow (generer_image) et workflow (consulter)", () => {
    expect(EXTENSION_SOURCE).toMatch(/const generateParameters[\s\S]*?scene:[\s\S]*?format:[\s\S]*?workflow:/);
    expect(EXTENSION_SOURCE).toMatch(/const consultParameters[\s\S]*?workflow:/);
  });

  it("l'image est affichée depuis le FICHIER du projet : route d'injection + URL d'aperçu", () => {
    // Route interne d'injection (même mécanique que web_screenshot).
    expect(EXTENSION_SOURCE).toContain("/api/images/projects/");
    expect(EXTENSION_SOURCE).toContain("/inject-to-chat");
    // AUCUNE copie en pièce jointe : l'extension ne touche pas aux attachments.
    expect(EXTENSION_SOURCE).not.toContain("/api/attachments");
    // L'URL d'aperçu vient du module partagé (previewUrlFor), pas d'une chaîne locale.
    expect(EXTENSION_SOURCE).not.toMatch(/["'`]\/api\/preview\//);
    // Le chemin du fichier produit est transmis à l'injection.
    expect(EXTENSION_SOURCE).toMatch(/injectImageToChat\([\s\S]*?img\.path/);
  });

  it("le projet est résolu par le pont backend (cwd → projectId), jamais par le nom du dossier", () => {
    expect(EXTENSION_SOURCE).toContain("__piWebResolveProjectIdByCwd__");
    expect(EXTENSION_SOURCE).not.toMatch(/path\.basename\(\s*cwd/);
  });
});

// ── Barrière (a) : liste d'outils des rôles ─────────────────────────────────

describe("barrière (a) — rôles de l'orchestrateur", () => {
  it("le rôle execute reçoit les 2 tools d'images", () => {
    const tools = roleTools("execute");
    for (const name of IMAGE_TOOL_NAMES) {
      expect(tools, `execute doit avoir ${name}`).toContain(name);
    }
  });

  for (const role of ["planning", "review", "integrate"]) {
    it(`le rôle ${role} ne reçoit PAS les tools d'images (décision utilisateur 7)`, () => {
      const tools = roleTools(role);
      for (const name of IMAGE_TOOL_NAMES) {
        expect(tools, `${role} ne génère pas d'image : ${name} hors périmètre`).not.toContain(name);
      }
    });
  }

  it("la constante IMAGE_TOOLS déclare exactement les 2 noms", () => {
    expect(SPREADS.IMAGE_TOOLS).toEqual(IMAGE_TOOL_NAMES);
  });
});

// ── Orchestrateur : la liste blanche reste SANS ces tools ────────────────────

describe("HARNESS_TOOL_WHITELIST — l'orchestrateur ne génère pas, il délègue", () => {
  it("les tools d'images n'y figurent PAS", () => {
    for (const name of IMAGE_TOOL_NAMES) {
      expect(HARNESS_TOOL_WHITELIST as readonly string[]).not.toContain(name);
    }
  });

  it("un mode harness n'active donc jamais generer_image", () => {
    const fakeSession = {
      getAllTools: () => [
        { name: "read" },
        { name: GENERATE_IMAGE_TOOL_NAME },
        { name: CONSULT_WORKFLOW_TOOL_NAME },
      ],
    };
    const harness = activeToolsForMode(fakeSession, "harness");
    for (const name of IMAGE_TOOL_NAMES) {
      expect(harness).not.toContain(name);
    }
  });
});

// ── Rôle principal (mode code) : tools d'extension ⇒ vu automatiquement ──────

describe("rôle principal — les 2 tools sont actifs sans câblage supplémentaire", () => {
  it("toolsForMode (mode code) inclut les tools d'extension du registre", () => {
    const fakeSession = {
      getAllTools: () => [
        { name: "read" },
        { name: "bash" },
        { name: GENERATE_IMAGE_TOOL_NAME },
        { name: CONSULT_WORKFLOW_TOOL_NAME },
      ],
    };
    const code = activeToolsForMode(fakeSession, "code");
    for (const name of IMAGE_TOOL_NAMES) {
      expect(code, `le rôle principal doit voir ${name}`).toContain(name);
    }
    // Et le mode code garde aussi les tools de base.
    expect(code).toContain("read");
  });

  it("aucun nom n'est exclu par HARNESS_EXCLUDE", () => {
    const fakeSession = {
      getAllTools: () => [
        { name: GENERATE_IMAGE_TOOL_NAME },
        { name: CONSULT_WORKFLOW_TOOL_NAME },
      ],
    };
    const merged = toolsForMode(fakeSession, []);
    for (const name of IMAGE_TOOL_NAMES) {
      expect(merged).toContain(name);
    }
  });
});
