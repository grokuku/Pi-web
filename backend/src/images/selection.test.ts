/**
 * Tests de la SÉLECTION du workflow d'image (images/selection.ts — module pur).
 *
 * Ordre verrouillé : nom explicite → proximité par mots-clés (nom + description)
 * → par défaut → REFUS. Jamais de choix au hasard.
 */
import { describe, expect, it } from "vitest";
import {
  chooseWorkflow,
  formatCandidateList,
  tokenize,
  foldText,
  MAX_WORKFLOW_CANDIDATES,
  type WorkflowCandidate,
} from "./selection.js";

function candidate(over: Partial<WorkflowCandidate> & { id: string; name: string }): WorkflowCandidate {
  return {
    description: "",
    isDefault: false,
    ...over,
  };
}

const LOGO = candidate({
  id: "wf_logo",
  name: "logo",
  description: "Logo — marque vectorielle, aplats, fond uni",
});
const PERSO = candidate({
  id: "wf_perso",
  name: "perso",
  description: "Personnage de jeu — anime, traits marqués, trames",
});
const PHOTO = candidate({
  id: "wf_photo",
  name: "photo",
  description: "Photographie réaliste, éclairage doux",
});

describe("chooseWorkflow — nom explicite", () => {
  it("un nom exact est retenu tel quel (raison `explicit`)", () => {
    const r = chooseWorkflow([LOGO, PERSO], { name: "perso" });
    expect(r).toMatchObject({ ok: true, choice: { id: "wf_perso", name: "perso", reason: "explicit", score: 0 } });
  });

  it("la casse et les accents du nom ne comptent pas", () => {
    const accented = candidate({ id: "wf_a", name: "Dessin Réaliste", description: "x" });
    expect(chooseWorkflow([accented], { name: "dessin realiste" })).toMatchObject({
      ok: true,
      choice: { id: "wf_a", reason: "explicit" },
    });
  });

  it("un ID explicite est accepté aussi", () => {
    expect(chooseWorkflow([LOGO, PERSO], { name: "wf_logo" })).toMatchObject({
      ok: true,
      choice: { id: "wf_logo", reason: "explicit" },
    });
  });

  it("un nom inconnu est un REFUS (`explicit-not-found`) — jamais un repli muet", () => {
    const withDefault = { ...LOGO, isDefault: true };
    const r = chooseWorkflow([withDefault, PERSO], { name: "plan-3d" });
    expect(r).toMatchObject({ ok: false, reason: "explicit-not-found", requested: "plan-3d" });
    if (r.ok) return;
    expect(r.available).toEqual(["logo", "perso"]);
  });

  it("un nom partiel non ambigu est accepté (« logo » → « Logo de jeu »)", () => {
    const partial = candidate({ id: "wf_lj", name: "Logo de jeu", description: "x" });
    expect(chooseWorkflow([partial, PERSO], { name: "logo" })).toMatchObject({
      ok: true,
      choice: { id: "wf_lj", reason: "explicit" },
    });
  });

  it("un nom partiel AMBIGU (2 correspondances) est refusé", () => {
    const a = candidate({ id: "wf_a", name: "logo clair", description: "x" });
    const b = candidate({ id: "wf_b", name: "logo sombre", description: "y" });
    const r = chooseWorkflow([a, b], { name: "logo" });
    expect(r).toMatchObject({ ok: false, reason: "explicit-not-found" });
  });
});

describe("chooseWorkflow — proximité par mots-clés", () => {
  it("l'intention « un logo vectoriel » choisit le workflow logo", () => {
    const r = chooseWorkflow([LOGO, PERSO, PHOTO], { intent: "je veux un logo vectoriel" });
    expect(r).toMatchObject({ ok: true, choice: { id: "wf_logo", reason: "proximity" } });
    if (!r.ok) return;
    expect(r.choice.score).toBeGreaterThan(0);
  });

  it("l'intention « un personnage de jeu » choisit le workflow perso", () => {
    expect(chooseWorkflow([LOGO, PERSO, PHOTO], { intent: "un personnage de jeu" })).toMatchObject({
      ok: true,
      choice: { id: "wf_perso", reason: "proximity" },
    });
  });

  it("la proximité l'emporte sur le « par défaut » quand elle marque des points", () => {
    const defaultLogo = { ...LOGO, isDefault: true };
    expect(chooseWorkflow([defaultLogo, PERSO], { intent: "personnage anime" })).toMatchObject({
      ok: true,
      choice: { id: "wf_perso", reason: "proximity" },
    });
  });

  it("égalité de score → ordre alphabétique du nom (déterministe)", () => {
    const a = candidate({ id: "wf_b", name: "beta", description: "logo" });
    const b = candidate({ id: "wf_a", name: "alpha", description: "logo" });
    expect(chooseWorkflow([a, b], { intent: "logo" })).toMatchObject({
      ok: true,
      choice: { name: "alpha", reason: "proximity" },
    });
  });

  it("des mots vides (« une image de… ») ne déclenchent aucun score", () => {
    expect(tokenize("une image de style")).toEqual([]);
    expect(chooseWorkflow([LOGO, PERSO], { intent: "une image de style" })).toMatchObject({
      ok: false,
      reason: "no-default",
    });
  });
});

describe("chooseWorkflow — repli et refus", () => {
  it("sans correspondance : repli sur le « par défaut »", () => {
    const defaultPhoto = { ...PHOTO, isDefault: true };
    expect(chooseWorkflow([LOGO, defaultPhoto], { intent: "plan d'architecte" })).toMatchObject({
      ok: true,
      choice: { id: "wf_photo", reason: "default", score: 0 },
    });
  });

  it("sans correspondance ET sans défaut : REFUS (`no-default`), même avec un seul workflow", () => {
    const r = chooseWorkflow([LOGO], { intent: "plan d'architecte" });
    expect(r).toMatchObject({ ok: false, reason: "no-default" });
    if (r.ok) return;
    expect(r.available).toEqual(["logo"]);
  });

  it("sans aucun workflow : REFUS (`none`)", () => {
    expect(chooseWorkflow([], { intent: "logo" })).toEqual({ ok: false, reason: "none", available: [] });
    expect(chooseWorkflow([], { name: "logo" })).toEqual({ ok: false, reason: "none", available: [] });
  });

  it("une demande vide (ni nom ni intention) suit le « par défaut », sinon refuse", () => {
    const defaultPerso = { ...PERSO, isDefault: true };
    expect(chooseWorkflow([LOGO, defaultPerso], {})).toMatchObject({
      ok: true,
      choice: { id: "wf_perso", reason: "default" },
    });
    expect(chooseWorkflow([LOGO], {})).toMatchObject({ ok: false, reason: "no-default" });
  });
});

describe("formatCandidateList — liste BORNÉE envoyée au modèle", () => {
  it("une ligne par workflow : « - nom — description » (+ « (default) »)", () => {
    const lines = formatCandidateList([{ ...LOGO, isDefault: true }, PERSO]);
    expect(lines).toEqual([
      "- logo (default) — Logo — marque vectorielle, aplats, fond uni",
      "- perso — Personnage de jeu — anime, traits marqués, trames",
    ]);
  });

  it("20 candidats maximum", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      candidate({ id: `wf_${i}`, name: `wf-${String(i).padStart(2, "0")}`, description: "desc" }),
    );
    const lines = formatCandidateList(many);
    expect(lines).toHaveLength(MAX_WORKFLOW_CANDIDATES);
    expect(lines[0]).toContain("wf-00");
  });

  it("un nom trop long est tronqué (60 car.) et la description bornée (200 car.)", () => {
    const long = candidate({
      id: "wf_long",
      name: "n".repeat(120),
      description: "d".repeat(400),
    });
    const [line] = formatCandidateList([long]);
    const [namePart, descPart] = (line as string).split(" — ");
    // « - » + nom ≤ 62 caractères ; description ≤ 200.
    expect(namePart!.length).toBeLessThanOrEqual(63);
    expect(descPart!.length).toBeLessThanOrEqual(200);
  });
});

describe("foldText", () => {
  it("neutralise casse et accents", () => {
    expect(foldText("Éclair Réaliste")).toBe("eclair realiste");
  });
});
