// ── Regroupement d'AFFICHAGE des appels d'outils identiques consécutifs ─────
// Logique PURE (testée dans tool-call-groups.test.ts), calculée AU MOMENT DU
// RENDU : le réducteur (utils/pi-events.ts) et la forme des DisplayMessage ne
// sont PAS touchés — le fil garde tous ses tool calls, seule la présentation
// les regroupe.
//
// Le cœur du regroupement vit dans la brique holaf-lib `holaf-chat-toolchip`
// (cœur pur 0.1.0, vendorisée ici en 0.2.0) : `canMerge`, `mergeCalls` et
// `shortToolLabel` décident QUE peut fusionner et comptent les ×N. Ce module
// ne fait que traduire nos `ToolCallInfo` vers son modèle d'appel
// `{ label, count }` — aucune règle de fusion n'est réécrite ici.
//
// Règles héritées de la brique (elles ne sont donc pas à maintenir en double) :
//   • deux appels fusionnent si leur LIBELLÉ BRUT est identique — un libellé
//     différent coupe le groupe ;
//   • une entrée NON-ACTION (`null` : texte, réflexion, séparateur) coupe le
//     groupe : la même action qui réapparaît plus tard repart sur un NOUVEAU
//     groupe (aucun total agrégé à distance) ;
//   • un appel marqué `breakOn` (ex. le pseudo bloc `delegate`) ne fusionne
//     jamais et coupe le groupe : son rendu n'est pas une ligne d'outil.

import { canMerge, mergeCalls, shortToolLabel } from "../vendor/holaf/holaf-chat-toolchip.js";
import type { ToolCallInfo } from "../types";

/** Groupe d'affichage : N appels identiques consécutifs, `calls[0]` en tête. */
export interface ToolCallGroup {
  /** Appels d'origine, dans l'ordre du fil (jamais vide). */
  calls: ToolCallInfo[];
  /** Nombre d'appels regroupés (≥ 1) — c'est le N de « ×N ». */
  count: number;
  /** Libellé BRUT commun (nom d'outil tel quel), sans préfixe ni compteur. */
  label: string;
}

/** Métadonnées de groupe d'un appel, indexées par `ToolCallInfo.id`. */
export interface ToolCallGroupMeta {
  /** Nombre d'appels du groupe (1 = appel isolé, aucun compteur à afficher). */
  count: number;
  /** Vrai pour le PREMIER appel du groupe : c'est lui qui porte le « ×N ». */
  leader: boolean;
}

export interface ToolCallGroupOptions {
  /**
   * Un appel pour lequel cette fonction renvoie vrai ne fusionne JAMAIS et
   * clôt le groupe courant (ex. `delegate`, rendu en pseudo bloc sous-agent).
   */
  breakOn?: (call: ToolCallInfo) => boolean;
}

/**
 * Libellé de fusion d'un appel : le nom d'outil COURT, via la table injectable
 * de la brique. Sans table, la brique rend le nom d'origine (jamais vide) —
 * deux outils différents ne fusionnent donc jamais par collision de libellé.
 */
function mergeLabel(call: ToolCallInfo): string {
  return shortToolLabel(call.name);
}

/**
 * Regroupe une SÉQUENCE d'appels (l'ordre du RENDU) en groupes d'appels
 * identiques consécutifs. `null`/`undefined` marque une entrée non-action
 * (segment de texte, de réflexion…) : elle coupe le groupe courant sans rien
 * produire. Aucun appel n'est perdu : chaque appel apparaît dans exactement
 * un groupe.
 */
export function groupToolCalls(
  items: ReadonlyArray<ToolCallInfo | null | undefined>,
  options: ToolCallGroupOptions = {},
): ToolCallGroup[] {
  const groups: ToolCallGroup[] = [];
  const { breakOn } = options;
  // Vrai tant que le dernier appel vu peut encore fusionner avec le suivant.
  let open = false;
  for (const call of items) {
    if (!call || typeof call !== "object") {
      open = false; // entrée non-action : le groupe courant est clos
      continue;
    }
    const entry = { label: mergeLabel(call) };
    const last = groups.length > 0 ? groups[groups.length - 1] : null;
    // Le compte du groupe est réinjecté dans l'entrée de gauche : la brique
    // ADDITIONNE les compteurs (sinon 3 appels donneraient 2, pas 3).
    const lastEntry = open && last
      ? { label: mergeLabel(last.calls[last.calls.length - 1]), count: last.count }
      : null;
    if (last && lastEntry && canMerge(lastEntry, entry)) {
      const merged = mergeCalls(lastEntry, entry);
      last.calls.push(call);
      // Compteur de la brique (additif) ; repli sur le nombre réel d'appels.
      last.count = merged ? merged.count : last.calls.length;
      continue;
    }
    groups.push({ calls: [call], count: 1, label: entry.label });
    open = !(breakOn ? breakOn(call) : false);
  }
  return groups;
}

/**
 * Indexe les groupes par `ToolCallInfo.id` pour le rendu (O(n)) : chaque ligne
 * d'outil sait alors si elle est la TÊTE d'un groupe de N appels.
 */
export function indexToolCallGroups(groups: ReadonlyArray<ToolCallGroup>): Map<string, ToolCallGroupMeta> {
  const index = new Map<string, ToolCallGroupMeta>();
  for (const group of groups) {
    for (let i = 0; i < group.calls.length; i++) {
      const id = group.calls[i]?.id;
      if (typeof id !== "string" || id === "") continue;
      index.set(id, { count: group.count, leader: i === 0 });
    }
  }
  return index;
}
