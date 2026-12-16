// ── Outillage i18n : DOUBLONS et ORPHELINES ─────────────────────────────────
// Deux défauts qu'aucun test ne détectait :
//
//  1. DOUBLON de clé dans un même objet : en JS un littéral écrase
//     SILENCIEUSEMENT la propriété précédente. Une clé écrite deux fois dans
//     `fr.ts` (ou `en.ts`) fait donc disparaître une des deux traductions sans
//     aucun signal. On analyse l'ARBRE (compilateur TypeScript) plutôt que le
//     texte : seules les clés SOEURS d'un même objet littéral comptent
//     (`chat.thinking` et `tools.read` ne sont pas en conflit).
//
//  2. CLÉ ORPHELINE : présente dans les dictionnaires, jamais référencée par
//     le code. On croise les clés de `fr.ts` (l'arbre fait foi : la parité
//     fr/en est verrouillée par `parity.test.ts`) avec les usages réels :
//       - chaînes littérales `t("section.cle")`, `getT()("section.cle")`,
//         mais aussi les clés rangées dans des tableaux/objets de constantes
//         (`labelKey: "theme.dark"`, `UNAVAILABLE_TOOL_LABEL_KEYS`, …) ;
//       - clés construites par TEMPLATE : `t(`activity.${fn}`)` ⇒ tous les
//         préfixes « `xxx.${ » trouvés dans le code rendent « utilisées » les
//         clés qui commencent par `xxx.` ;
//       - clés CONCATÉNÉES : `t('modelSwitch.' + mode)` ⇒ idem pour `xxx.`.
//     Les clés FR et EN ne sont pas comparées (parité verrouillée ailleurs).
//
// Les sources sont lues via `import.meta.glob` (Vite) : le frontend n'a pas
// @types/node, `node:fs` casserait `tsc -p tsconfig.json`.
//
// Limites assumées (documentées) : un usage purement dynamique qui NE passe pas
// par un template/une concaténation littérale (ex. clé calculée depuis une
// valeur serveur) serait signalé à tort — il faut alors l'ajouter à
// DYNAMIC_KEY_EXCEPTIONS ci-dessous avec sa justification. Aucune exception
// n'est nécessaire aujourd'hui.
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { fr } from "./fr";
import { en } from "./en";

/** Toutes les sources frontend (contenu texte), chemins relatifs à ce fichier. */
const RAW_SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/**
 * Clés dont l'usage est dynamique SANS template/concatenation détectable.
 * Format : clé complète → justification. Vide aujourd'hui (fichier de garde).
 */
const DYNAMIC_KEY_EXCEPTIONS: Record<string, string> = {};

/** Dictionnaire fr/en (jamais un « usage » : ses clés sont des littéraux). */
function isDictionary(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return /(^|\.\/|\/)i18n\/(fr|en)\.ts$/.test(p) || /^\.\/(fr|en)\.ts$/.test(p);
}

/** Un usage potentiel : fichier .ts/.tsx, hors tests, hors vendor, hors dicos. */
function isCandidateSource(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  if (p.includes("/vendor/")) return false;
  if (/\.test\.tsx?$/.test(p)) return false; // les propres tests citent des clés
  if (isDictionary(p)) return false; // dictionnaires : ils DÉFINISSENT les clés
  return true;
}

// ── Arbre des clés ─────────────────────────────────────────────────────────

function collectKeys(node: unknown, prefix = ""): string[] {
  if (node == null || typeof node !== "object" || Array.isArray(node)) {
    return prefix ? [prefix] : [];
  }
  const keys: string[] = [];
  for (const key of Object.keys(node as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const value = (node as Record<string, unknown>)[key];
    if (value != null && typeof value === "object" && !Array.isArray(value)) {
      keys.push(...collectKeys(value, path));
    } else {
      keys.push(path);
    }
  }
  return keys;
}

// ── 1. Doublons de clé (analyse AST d'un dictionnaire) ─────────────────────

function duplicateKeys(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];

  const propName = (prop: ts.ObjectLiteralElementLike): string | null => {
    const name = (prop as ts.PropertyAssignment).name;
    if (!name) return null;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
      return name.text;
    }
    return null; // propriété calculée / spread : hors périmètre
  };

  const visit = (node: ts.Node, path: string): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const seen = new Map<string, number>();
      for (const prop of node.properties) {
        const name = propName(prop);
        if (name == null) {
          visit(prop, path);
          continue;
        }
        const line = sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1;
        const previous = seen.get(name);
        const keyPath = path ? `${path}.${name}` : name;
        if (previous !== undefined) {
          found.push(`${keyPath} — déclarée lignes ${previous} et ${line}`);
        } else {
          seen.set(name, line);
        }
        visit(prop, keyPath);
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, path));
  };

  visit(sf, "");
  return found;
}

// ── 2. Clés orphelines (croisement dictionnaire × usages réels) ────────────

/** Chaîne littérale en pointés : "chat.thinking", 'git.sessionExpired'. */
const LITERAL_KEY_RE = /(['"])([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)\1/g;
/** Début de clé construite par template : `activity.${fn}` → préfixe "activity.". */
const TEMPLATE_PREFIX_RE = /`([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\.\$\{/g;
/** Préfixe concaténé : `t('modelSwitch.' + mode)` → préfixe "modelSwitch.". */
const CONCAT_PREFIX_RE = /(['"])([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\.\1\s*\+/g;

function orphanKeys(
  keys: string[],
  sources: Record<string, string>,
): { orphans: string[]; dynamicPrefixes: string[] } {
  const literalUses = new Set<string>();
  const prefixes = new Set<string>();

  for (const text of Object.values(sources)) {
    for (const m of text.matchAll(LITERAL_KEY_RE)) literalUses.add(m[2]);
    for (const m of text.matchAll(TEMPLATE_PREFIX_RE)) prefixes.add(`${m[1]}.`);
    for (const m of text.matchAll(CONCAT_PREFIX_RE)) prefixes.add(`${m[2]}.`);
  }

  // Ne garder que les préfixes qui correspondent vraiment à des clés existantes
  // (évite qu'un `${...}` anodin du code neutralise le test).
  const dynamicPrefixes = [...prefixes].filter((p) => keys.some((k) => k.startsWith(p)));

  const orphans = keys.filter(
    (key) =>
      !literalUses.has(key) &&
      !dynamicPrefixes.some((p) => key.startsWith(p)) &&
      !(key in DYNAMIC_KEY_EXCEPTIONS),
  );
  return { orphans, dynamicPrefixes };
}

/** Sources réellement scannées (une seule lecture, réutilisée par les tests). */
const CANDIDATE_SOURCES: Record<string, string> = Object.fromEntries(
  Object.entries(RAW_SOURCES).filter(([path]) => isCandidateSource(path)),
);

describe("i18n — doublons de clé dans un même objet", () => {
  it("fr.ts n'écrase aucune clé (aucun doublon)", () => {
    expect(duplicateKeys("fr.ts", RAW_SOURCES["./fr.ts"])).toEqual([]);
  });

  it("en.ts n'écrase aucune clé (aucun doublon)", () => {
    expect(duplicateKeys("en.ts", RAW_SOURCES["./en.ts"])).toEqual([]);
  });
});

describe("i18n — aucune clé orpheline", () => {
  it("toutes les clés de fr.ts sont référencées par le code", () => {
    const keys = collectKeys(fr);
    const { orphans, dynamicPrefixes } = orphanKeys(keys, CANDIDATE_SOURCES);

    // Garde-fou : le scan a bien lu les sources et trouvé les usages dynamiques
    // par template et par concaténation (sinon « aucune orpheline » ne
    // prouverait rien).
    expect(Object.keys(CANDIDATE_SOURCES).length).toBeGreaterThan(50);
    // Les dictionnaires sont EXCLUS du scan : sinon leurs propres littéraux
    // rendraient toutes les clés « utilisées » et le test serait vide.
    expect(Object.keys(CANDIDATE_SOURCES).filter((p) => isDictionary(p))).toEqual([]);
    expect(dynamicPrefixes).toContain("activity.");
    expect(dynamicPrefixes).toContain("modelSwitch.");

    expect(
      orphans,
      `clés orphelines (à supprimer de fr.ts/en.ts, ou à documenter dans DYNAMIC_KEY_EXCEPTIONS) :\n` +
        orphans.map((k) => `  - ${k}`).join("\n"),
    ).toEqual([]);
  });

  it("les mêmes clés sont orphelines des deux côtés (fr ≡ en)", () => {
    const frKeys = new Set(collectKeys(fr));
    const enOrphans = orphanKeys(collectKeys(en), CANDIDATE_SOURCES).orphans.filter((k) =>
      frKeys.has(k),
    );
    expect(enOrphans).toEqual([]);
  });
});
