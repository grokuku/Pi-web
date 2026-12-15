import os from "os";
import path from "path";

/**
 * Répertoire de configuration global de l'agent Pi.
 *
 * MÊME résolution que le SDK (`getAgentDir()` de `@earendil-works/pi-coding-agent` :
 * `process.env.PI_CODING_AGENT_DIR` s'il est défini — avec expansion de `~` —
 * sinon `~/.pi/agent`).
 *
 * Pourquoi ce module : Pi-Web écrivait/lisait ses fichiers de configuration en
 * dur dans `~/.pi/agent`. Quand `PI_CODING_AGENT_DIR` est défini, le SDK et
 * Pi-Web ne regardaient donc PAS le même répertoire : `models.json` écrit par
 * Pi-Web était ignoré par le SDK (→ « No API key for provider_x/model ») et les
 * `settings.json` lus divergeaient.
 *
 * Toute nouvelle écriture dans le répertoire de l'agent doit passer par ici.
 */

/** Expansion de `~` (comme le SDK) puis normalisation. */
function expandTilde(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return path.normalize(p);
}

/** Répertoire de configuration de l'agent (`~/.pi/agent` ou `PI_CODING_AGENT_DIR`). */
export function getPiAgentDir(): string {
  const envDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (envDir) return expandTilde(envDir);
  return path.join(os.homedir(), ".pi", "agent");
}

/** Chemin du `models.json` de l'agent (celui que le SDK lit réellement). */
export function getModelsJsonPath(): string {
  return path.join(getPiAgentDir(), "models.json");
}
