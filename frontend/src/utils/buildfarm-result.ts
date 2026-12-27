// ── Message de RAPPORT d'autotest (customType "buildfarm_result") ───────────
// Le backend (job natif buildfarm) livre le rapport comme un `subagent_result` :
// message CONVERSATIONNEL (`display:true`, vu par le LLM) dont le TEXTE porte
// déjà le rapport complet en français (VERDICT en tête) et dont `details.buildfarm`
// porte les mêmes données en STRUCTURÉ (jamais envoyées au modèle).
//
// Ces helpers PURS extraient ces métadonnées pour l'EN-TÊTE du message (verdict
// lisible, couleur) — sans parser le texte. Le corps reste le rapport brut.
//
// Utilisés par les DEUX chemins d'affichage d'un même message :
//  - live : ChatView, handler `message_start` role custom (details forwardés) ;
//  - relecture : convertHistoryToDisplayMessages (details persistés).
import type { BuildfarmResultInfo } from "../types";

/** Extrait `details.buildfarm` (payload du backend) en métadonnées sûres. */
export function extractBuildfarmResult(
  customType: string | undefined,
  details: unknown,
): BuildfarmResultInfo | undefined {
  if (customType !== "buildfarm_result") return undefined;
  const raw = (details as { buildfarm?: unknown } | null | undefined)?.buildfarm;
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const verdict = typeof r.verdict === "string" && r.verdict ? r.verdict : "ERREUR";
  return {
    verdict,
    durationS: typeof r.durationS === "number" && Number.isFinite(r.durationS) ? Math.max(0, r.durationS) : undefined,
    runNumber: typeof r.runNumber === "number" && Number.isFinite(r.runNumber) ? r.runNumber : undefined,
    snapshot: typeof r.snapshot === "string" && r.snapshot ? r.snapshot : undefined,
  };
}

/** Le rapport est-il en échec ? (seul VERT est un succès) */
export function isBuildfarmResultFailed(info: BuildfarmResultInfo | undefined): boolean {
  return !!info && info.verdict !== "VERT";
}

/** Clé i18n du libellé de verdict (null si verdict inconnu → affiché brut). */
export function buildfarmVerdictLabelKey(verdict: string): string | null {
  switch (verdict) {
    case "VERT":
      return "chat.buildfarmVerdictGreen";
    case "ROUGE":
      return "chat.buildfarmVerdictRed";
    case "ERREUR":
      return "chat.buildfarmVerdictError";
    default:
      return null;
  }
}
