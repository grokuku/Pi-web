/**
 * Pi-Web — socle commun des scripts « vendor holaf » (Node pur, HORS RÉSEAU).
 *
 * Pi-Web ne vendorise PAS comme Switchy : les briques vivent dans
 * `frontend/src/vendor/holaf/` et sont importées en modules ES par le code
 * applicatif, puis BUNDLÉES par Vite. Il n'y a donc ni `public/vendor`, ni CSS
 * extrait en fichier : chaque brique injecte elle-même son `<style>` partagé
 * (comportement par défaut de HolafToast/HolafCharts), ce qui évite toute
 * duplication CSS. Le présent garde-fou ne pinne donc que les `.js` VERBATIM
 * (et vérifie que chaque brique possède bien ses déclarations `.d.ts`).
 *
 * DETTE `.d.ts` : les déclarations sont écrites À LA MAIN (pas de génération
 * depuis du JS non typé), donc rien ne garantit mécaniquement qu'elles décrivent
 * encore la brique. D'où un SECOND pin, `holaf-types.json` : version de brique
 * dont le `.d.ts` reflète les types + empreinte du `.d.ts`. Une mise à jour de
 * brique change la version du manifeste sans toucher ce pin → le check échoue
 * en réclamant une relecture des types (au lieu de casser le typage en silence).
 *
 * Les briques sont copiées VERBATIM depuis /projects/holaf-lib ; le CLI holaf
 * n'existe pas sur GitHub. Ce dossier constitue l'invariant côté dépôt :
 *
 *   - generate-holaf-checksums.mjs : après un install/upgrade, fige les
 *     empreintes SHA-256 des .js vendorisés dans holaf-checksums.json ; avec
 *     `--accept-types`, fige aussi holaf-types.json (après relecture) ;
 *   - check-holaf-vendor.mjs : VÉRIFIE le tout (CI) — toute dérive entre les
 *     fichiers committés et les empreintes pinnées échoue (code 1), y compris
 *     un `.d.ts` manquant ou désynchronisé de la version de la brique.
 *
 * Aucun accès réseau : tout est lu depuis frontend/src/vendor/holaf/.
 */
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

/** Dossier des briques vendorisées (résolu depuis ce fichier, jamais du cwd). */
export const VENDOR_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "vendor",
  "holaf",
);

/** Manifeste local (brique → version installée), édité à chaque install. */
export const MANIFEST_FILE = join(VENDOR_DIR, "holaf-manifest.json");

/** Empreintes pinnées (générées par scripts/generate-holaf-checksums.mjs). */
export const CHECKSUMS_FILE = join(VENDOR_DIR, "holaf-checksums.json");

/**
 * Pin des DÉCLARATIONS TypeScript maison (`.d.ts`), volontairement SÉPARÉ des
 * empreintes de `.js` : il enregistre la version de brique dont chaque `.d.ts`
 * reflète les types, plus son empreinte. Régénéré par
 * `generate-holaf-checksums.mjs --accept-types`, APRÈS relecture des types —
 * jamais automatiquement, sinon plus rien ne détecterait la désynchronisation.
 */
export const TYPES_PIN_FILE = join(VENDOR_DIR, "holaf-types.json");

/** Briques holaf-lib consommées par Pi-Web (le manifeste local les suit). */
export const PINNED_BRICKS = ["viewport", "toast", "icons", "tokens", "charts", "toolchip", "imagegen", "lightbox"];

/**
 * Clés de brique dont le fichier source ne suit PAS `holaf-<brique>.js`.
 * La famille chat de holaf-lib est rangée dans `js/chat/` : `scripts/holaf
 * install` copie le BASENAME à plat, d'où `holaf-chat-toolchip.js` pour la
 * brique `toolchip` (même règle pour les futures briques `chat*`).
 */
const BRICK_BASENAMES = { toolchip: "holaf-chat-toolchip" };

/** Convention du vendoring Pi-Web : fichier = holaf-<brique>.js (+ .d.ts). */
export function brickFile(brick) {
  return `${BRICK_BASENAMES[brick] ?? `holaf-${brick}`}.js`;
}

/** Déclarations TypeScript de la brique (convention Pi-Web : à côté du .js). */
export function typesFile(brick) {
  return `${BRICK_BASENAMES[brick] ?? `holaf-${brick}`}.d.ts`;
}

/** Empreinte SHA-256 (hex), avec fins de ligne LF comme dans le dépôt. */
export function sha256(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/**
 * Importe une brique vendorisée par son nom et retourne son namespace ESM.
 * Les briques sont auto-contenues et ne touchent pas au DOM au chargement.
 */
export async function importBrick(brick) {
  return import(pathToFileURL(join(VENDOR_DIR, brickFile(brick))).href);
}
