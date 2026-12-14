#!/usr/bin/env node
/**
 * Pi-Web — garde-fou CI : les briques holaf-lib vendorisées n'ont pas dérivé.
 *
 * Le CLI holaf (qui copie les briques depuis /projects/holaf-lib) n'existe PAS
 * sur GitHub ; ce script — Node pur, HORS RÉSEAU — est l'invariant du dépôt.
 * Exécuté en CI (`npm run check:vendor` depuis frontend/), il vérifie :
 *
 *   1. chaque brique épinglée existe et son SHA-256 correspond au pin de
 *      src/vendor/holaf/holaf-checksums.json (copie modifiée à la main,
 *      tronquée, édition accidentelle : échec) ;
 *   2. les versions de src/vendor/holaf/holaf-manifest.json (écrit à chaque
 *      install) correspondent aux versions épinglées ;
 *   3. aucune brique du manifeste n'est laissée hors des pins, et aucun .js
 *      inconnu ne traîne dans le dossier vendor ;
 *   4. chaque brique pinnée possède ses déclarations .d.ts à côté du .js
 *      (convention Pi-Web : les briques sont bundlées par Vite, pas servies en
 *      statique) ;
 *   5. ces déclarations sont celles qu'un humain a VALIDÉES : holaf-types.json
 *      porte, par brique, l'empreinte du .d.ts et la version de brique dont il
 *      reflète les types. Un .d.ts absent, édité sans réenregistrer son
 *      empreinte, ou resté à une version antérieure à la brique → échec ;
 *   6. la brique `charts` s'importe réellement en ESM et expose l'API attendue
 *      (5 constructeurs + getCss + version alignée sur le manifeste).
 *
 * CE QUI N'EST PAS VÉRIFIÉ : la CORRESPONDANCE des types avec le JS. Les .d.ts
 * sont écrits à la main (aucun tsc sur du JS non typé) : le pin détecte une
 * DÉSYNCHRONISATION de version/empreinte, jamais une déclaration fausse pour
 * une version donnée.
 *
 * QUAND LE CHECK SIGNALE UNE DÉSYNCHRONISATION : relire le .d.ts de la brique
 * concernée face à son `.js` (nouvelle API ? renommages ?), le corriger, puis
 * `node scripts/generate-holaf-checksums.mjs --accept-types` (fige la version
 * courante + l'empreinte) et relancer ce check.
 *
 * NB — pas de contrôle CSS : Pi-Web n'extrait AUCUN CSS de brique. Les .js sont
 * importés par des modules ES bundlés par Vite et chaque brique injecte son
 * propre `<style>` partagé au premier rendu ; il n'existe donc pas de fichier
 * .css dupliqué susceptible de dériver (contrairement à Switchy, statique).
 *
 * Sortie : une ligne ✓ par contrôle ; ✗ + code de sortie 1 à la moindre dérive.
 */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  CHECKSUMS_FILE,
  MANIFEST_FILE,
  PINNED_BRICKS,
  TYPES_PIN_FILE,
  VENDOR_DIR,
  brickFile,
  importBrick,
  sha256,
  typesFile,
} from "./holaf-vendor-lib.mjs";

const done = [];
const errors = [];
const ok = (message) => done.push(`  ✓ ${message}`);
const fail = (message) => errors.push(`  ✗ ${message}`);

/** Message d'erreur lisible, quelle que soit la valeur jetée. */
const reason = (error) => (error instanceof Error ? error.message : String(error));

async function readJson(file, label) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    fail(`${label} illisible (${file}) : ${reason(error)}`);
    return null;
  }
}

/** API minimale attendue de la brique charts (sonde de démarrage ESM). */
const CHARTS_METHODS = ["barsStacked", "stackedArea", "lines", "hbars", "pie", "getCss"];

const checksums = await readJson(CHECKSUMS_FILE, "holaf-checksums.json");
const manifest = await readJson(MANIFEST_FILE, "holaf-manifest.json");
const typesPin = await readJson(TYPES_PIN_FILE, "holaf-types.json");
if (typesPin !== null && (typesPin.bricks === null || typeof typesPin.bricks !== "object")) {
  fail("holaf-types.json : champ « bricks » absent ou invalide.");
}

if (checksums !== null && manifest !== null) {
  const pinned = checksums.bricks;
  const presentFiles = new Set(await readdir(VENDOR_DIR));
  const unpinnedFiles = new Set(
    [...presentFiles].filter((name) => name.endsWith(".js")),
  );

  if (pinned === null || typeof pinned !== "object" || Array.isArray(pinned)) {
    fail("holaf-checksums.json : champ « bricks » absent ou invalide.");
  } else {
    // 1. Briques attendues par Pi-Web : toutes épinglées.
    for (const brick of PINNED_BRICKS) {
      if (!Object.prototype.hasOwnProperty.call(pinned, brick)) {
        fail(`brique « ${brick} » absente des empreintes pinnées.`);
      }
    }

    // 2. Empreintes + versions du manifeste, brique par brique.
    for (const [brick, pin] of Object.entries(pinned)) {
      if (pin === null || typeof pin !== "object") {
        fail(`pin « ${brick} » invalide.`);
        continue;
      }
      const file = typeof pin.file === "string" && pin.file ? pin.file : brickFile(brick);
      let text;
      try {
        text = await readFile(join(VENDOR_DIR, file), "utf8");
      } catch {
        fail(`${file} introuvable (brique « ${brick} »).`);
        continue;
      }
      unpinnedFiles.delete(file);

      const digest = sha256(text);
      if (digest !== pin.sha256) {
        fail(
          `${file} a dérivé : sha256 ${digest.slice(0, 12)}… ≠ pin ${String(pin.sha256).slice(0, 12)}… (régénérer via scripts/generate-holaf-checksums.mjs).`,
        );
      } else {
        ok(`${brick} ${pin.version} — ${file} conforme (sha256 ${digest.slice(0, 12)}…).`);
      }

      const manifestVersion = manifest[brick];
      if (manifestVersion === undefined) {
        fail(`brique « ${brick} » épinglée mais absente de holaf-manifest.json.`);
      } else if (manifestVersion !== pin.version) {
        fail(
          `${brick} : holaf-manifest.json dit ${manifestVersion}, l'empreinte pinne ${pin.version} (mettre les deux à jour).`,
        );
      }

      // 4. Déclarations TypeScript présentes (convention Pi-Web).
      if (!presentFiles.has(typesFile(brick))) {
        fail(`${typesFile(brick)} manquante (déclarations de la brique « ${brick} »).`);
        continue;
      }

      // 5. … et toujours celles validées pour CETTE version de la brique.
      const dtsFile = typesFile(brick);
      let dtsText;
      try {
        dtsText = await readFile(join(VENDOR_DIR, dtsFile), "utf8");
      } catch (error) {
        fail(`${dtsFile} illisible : ${reason(error)}`);
        continue;
      }
      const pinnedTypes = typesPin?.bricks;
      if (pinnedTypes === null || typeof pinnedTypes !== "object" || Array.isArray(pinnedTypes)) {
        fail("holaf-types.json : champ « bricks » absent ou invalide.");
        continue;
      }
      const typesEntry = pinnedTypes[brick];
      if (typesEntry === null || typeof typesEntry !== "object") {
        fail(
          `${dtsFile} n'a aucune empreinte de types dans holaf-types.json (relire les déclarations puis lancer scripts/generate-holaf-checksums.mjs --accept-types).`,
        );
        continue;
      }
      if (typesEntry.version !== pin.version) {
        fail(
          `${brick} : le .d.ts (${dtsFile}) date de la version ${String(typesEntry.version)}, la brique est en ${pin.version} — VÉRIFIER LES TYPES (API/renommages) puis relancer scripts/generate-holaf-checksums.mjs --accept-types.`,
        );
      } else if (typesEntry.sha256 !== sha256(dtsText)) {
        fail(
          `${dtsFile} a été modifié sans réenregistrer son empreinte de types (relancer scripts/generate-holaf-checksums.mjs --accept-types après relecture).`,
        );
      } else {
        ok(`${brick} — ${dtsFile} aligné sur la version ${pin.version} (sha256 ${sha256(dtsText).slice(0, 12)}…).`);
      }
    }

    for (const brick of Object.keys(typesPin?.bricks ?? {})) {
      if (pinned !== null && !Object.prototype.hasOwnProperty.call(pinned, brick)) {
        fail(
          `holaf-types.json : entrée « ${brick} » sans brique épinglée correspondante (entrée morte à retirer).`,
        );
      }
    }

    // 3. Aucun .js non épinglé dans le dossier vendor.
    for (const stray of unpinnedFiles) {
      fail(`${stray} : fichier .js non épinglé (le supprimer ou régénérer les empreintes).`);
    }
    for (const brick of Object.keys(manifest)) {
      if (pinned !== null && !Object.prototype.hasOwnProperty.call(pinned, brick)) {
        fail(
          `brique « ${brick} » du manifeste absente des empreintes pinnées (régénérer via scripts/generate-holaf-checksums.mjs).`,
        );
      }
    }
  }
}

// 5. La brique charts s'importe vraiment et expose l'API documentée.
if (manifest !== null && typeof manifest.charts === "string") {
  try {
    const namespace = await importBrick("charts");
    const api = namespace.HolafCharts;
    if (!api || typeof api !== "object") {
      throw new Error("l'export HolafCharts est absent du module");
    }
    for (const method of CHARTS_METHODS) {
      if (typeof api[method] !== "function") {
        throw new Error(`HolafCharts.${method}() manquant`);
      }
    }
    if (api.version !== manifest.charts) {
      throw new Error(`HolafCharts.version = ${String(api.version)}, manifeste = ${manifest.charts}`);
    }
    ok(`charts — import ESM OK, ${CHARTS_METHODS.length} méthodes + version ${api.version}.`);
  } catch (error) {
    fail(`charts non importable/utilisable : ${reason(error)}`);
  }
}

console.log("Garde-fou vendor holaf — frontend/src/vendor/holaf/");
for (const line of done) console.log(line);

if (errors.length > 0) {
  console.error(`ÉCHEC — ${errors.length} problème(s) :`);
  for (const line of errors) console.error(line);
  process.exit(1);
}
const pinnedCount = checksums && checksums.bricks ? Object.keys(checksums.bricks).length : 0;
const typesCount = typesPin && typesPin.bricks ? Object.keys(typesPin.bricks).length : 0;
console.log(
  `OK — ${pinnedCount} briques épinglées conformes, manifeste aligné, ${typesCount} déclarations .d.ts alignées sur leur version, brique charts importable.`,
);
