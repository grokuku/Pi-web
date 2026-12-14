#!/usr/bin/env node
/**
 * Pi-Web — régénère les pins de `frontend/src/vendor/holaf/`.
 *
 *   node scripts/generate-holaf-checksums.mjs
 *       → réécrit holaf-checksums.json (SHA-256 des `.js`) ;
 *         laisse holaf-types.json INTACT et signale les désynchronisations.
 *
 *   node scripts/generate-holaf-checksums.mjs --accept-types
 *       → réécrit les deux, en figeant pour chaque `.d.ts` la version de brique
 *         courante : à n'exécuter qu'APRÈS avoir relu les déclarations.
 *
 * À LANCER APRÈS tout `holaf install` / `holaf upgrade` d'une brique, puis
 * `node scripts/check-holaf-vendor.mjs` (doit passer).
 *
 * Les .js vendorisés sont des copies VERBATIM : ce fichier d'empreintes est le
 * pin qui permet à la CI de détecter toute édition accidentelle. Les `.d.ts`,
 * eux, sont écrits à la main : `--accept-types` est le geste par lequel on
 * déclare « ces types décrivent bien la version N de la brique ».
 *
 * Node pur, aucun réseau : tout est lu depuis src/vendor/holaf/.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CHECKSUMS_FILE,
  MANIFEST_FILE,
  PINNED_BRICKS,
  TYPES_PIN_FILE,
  VENDOR_DIR,
  brickFile,
  sha256,
  typesFile,
} from "./holaf-vendor-lib.mjs";

const acceptTypes = process.argv.includes("--accept-types");

const manifest = JSON.parse(await readFile(MANIFEST_FILE, "utf8"));

/** Lit un JSON optionnel : `null` s'il est absent ou illisible. */
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

const previousTypes = await readJson(TYPES_PIN_FILE);

const bricks = {};
const types = {};
const problems = [];
const warnings = [];

for (const brick of PINNED_BRICKS) {
  // ── Pin du .js (copie verbatim) ────────────────────────────────────────────
  const version = manifest[brick];
  if (typeof version !== "string" || !version) {
    problems.push(`« ${brick} » absent de ${MANIFEST_FILE} (installer la brique).`);
    continue;
  }
  const file = brickFile(brick);
  let text;
  try {
    text = await readFile(join(VENDOR_DIR, file), "utf8");
  } catch {
    problems.push(`« ${file} » introuvable (installer la brique).`);
    continue;
  }
  bricks[brick] = { file, version, sha256: sha256(text) };
  console.log(`  ${brick} ${version} — ${file} sha256 ${bricks[brick].sha256.slice(0, 12)}…`);

  // ── Pin des déclarations TypeScript (.d.ts écrit à la main) ────────────────
  const dtsFile = typesFile(brick);
  let dts;
  try {
    dts = await readFile(join(VENDOR_DIR, dtsFile), "utf8");
  } catch {
    problems.push(
      `${dtsFile} manquante : chaque brique vendorisée doit être déclarée (aucune brique sans types).`,
    );
    continue;
  }
  const dtsSha = sha256(dts);
  if (acceptTypes) {
    types[brick] = { file: dtsFile, version, sha256: dtsSha };
    console.log(`  ${brick} — ${dtsFile} types acceptés pour la version ${version}.`);
    continue;
  }

  const previous = previousTypes?.bricks?.[brick];
  if (!previous || typeof previous !== "object") {
    warnings.push(
      `${dtsFile} n'a aucune empreinte de types : relire les déclarations puis relancer avec --accept-types.`,
    );
    continue;
  }
  types[brick] = previous;
  if (previous.version !== version) {
    warnings.push(
      `${dtsFile} date de la version ${previous.version}, la brique est en ${version} : vérifier les types puis relancer avec --accept-types.`,
    );
  } else if (previous.sha256 !== dtsSha) {
    warnings.push(
      `${dtsFile} a été modifié depuis son empreinte de types : relancer avec --accept-types pour la figer.`,
    );
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  console.error("ÉCHEC — empreintes NON régénérées.");
  process.exit(1);
}

const payload = {
  $comment:
    "GÉNÉRÉ par frontend/scripts/generate-holaf-checksums.mjs — empreintes pinnées des briques holaf-lib vendorisées (ne pas éditer à la main).",
  bricks,
};

await writeFile(CHECKSUMS_FILE, JSON.stringify(payload, null, 2) + "\n", "utf8");
console.log(`OK — ${Object.keys(bricks).length} briques épinglées dans ${CHECKSUMS_FILE}.`);

if (acceptTypes) {
  const typesPayload = {
    $comment:
      "GÉNÉRÉ par frontend/scripts/generate-holaf-checksums.mjs --accept-types — déclarations .d.ts maison : version de brique dont elles reflètent les types + empreinte du .d.ts. Régénérer UNIQUEMENT après relecture des types (ne pas éditer à la main).",
    bricks: types,
  };
  await writeFile(TYPES_PIN_FILE, JSON.stringify(typesPayload, null, 2) + "\n", "utf8");
  console.log(`OK — ${Object.keys(types).length} déclarations figées dans ${TYPES_PIN_FILE}.`);
  process.exit(0);
}

if (warnings.length > 0) {
  console.warn(`ATTENTION — ${warnings.length} désynchronisation(s) de types :`);
  for (const warning of warnings) console.warn(`  ⚠ ${warning}`);
  console.warn(
    `Le check (scripts/check-holaf-vendor.mjs) ÉCHOUERA tant que ${"holaf-types.json"} n'est pas à jour.`,
  );
} else {
  console.log(
    `${TYPES_PIN_FILE} inchangé — ${Object.keys(types).length} déclarations déjà alignées sur leur version.`,
  );
}
