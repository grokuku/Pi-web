/**
 * Tests du plafond de SORTIE (« sortie ≤ fenêtre − entrée ») : fonction pure
 * de plafonnement + motif d'erreur fournisseur + omissibilité du champ.
 */
import { describe, expect, it } from "vitest";
import {
  MARGE_MAX,
  MARGE_MIN,
  champSortieOmissible,
  estErreurPlafondSortie,
  indicationPlafond,
  margeAutomatique,
  margeSortie,
  plafonnerSortie,
  peutReessayerSansChamp,
} from "./output-cap.js";

describe("margeAutomatique — clamp(1 % fenêtre, 1024, 4096)", () => {
  it("suit les trois tailles réelles de l'utilisateur", () => {
    expect(margeAutomatique(131_072)).toBe(1311); // 131 072 × 1 % = 1310,72 → 1311
    expect(margeAutomatique(262_144)).toBe(2622); // 262 144 × 1 % = 2621,44 → 2622
    expect(margeAutomatique(1_048_576)).toBe(MARGE_MAX);
  });

  it("borne aux extrêmes (petite fenêtre → plancher, géante → plafond)", () => {
    expect(margeAutomatique(2048)).toBe(MARGE_MIN);
    expect(margeAutomatique(16_384)).toBe(MARGE_MIN);
    expect(margeAutomatique(100_000_000)).toBe(MARGE_MAX);
  });

  it("fenêtre inconnue → plancher (aucun clamp n'aura lieu)", () => {
    expect(margeAutomatique(undefined)).toBe(MARGE_MIN);
    expect(margeAutomatique(null)).toBe(MARGE_MIN);
    expect(margeAutomatique(0)).toBe(MARGE_MIN);
    expect(margeAutomatique(-1)).toBe(MARGE_MIN);
    expect(margeAutomatique(Number.NaN)).toBe(MARGE_MIN);
  });
});

describe("margeSortie — réglage global prioritaire", () => {
  it("un réglage valide écrase le calcul automatique", () => {
    expect(margeSortie(131_072, 500)).toBe(500);
    expect(margeSortie(1_048_576, 0)).toBe(0);
    expect(margeSortie(1_048_576, 8192.9)).toBe(8192);
  });

  it("un réglage absent/invalide retombe sur l'automatique", () => {
    expect(margeSortie(131_072, undefined)).toBe(margeAutomatique(131_072));
    expect(margeSortie(131_072, null)).toBe(margeAutomatique(131_072));
    expect(margeSortie(131_072, Number.NaN)).toBe(margeAutomatique(131_072));
    expect(margeSortie(131_072, -5)).toBe(margeAutomatique(131_072));
  });
});

describe("plafonnerSortie", () => {
  it("abaisse le budget quand il dépasse fenêtre − entrée − marge", () => {
    const out = plafonnerSortie({ fenetre: 131_072, entree: 100_000, maxDemande: 60_000 });
    // 131072 - 100000 - 1311 = 29761
    expect(out).toEqual({ maxTokens: 29_761, plafonne: true });
  });

  it("laisse le budget intact quand il est déjà plus petit que le reste", () => {
    const out = plafonnerSortie({ fenetre: 1_048_576, entree: 1_000, maxDemande: 16_384 });
    expect(out).toEqual({ maxTokens: 16_384, plafonne: false });
  });

  it("fenêtre INCONNUE → budget rendu TEL QUEL (jamais inventer une capacité)", () => {
    expect(plafonnerSortie({ fenetre: undefined, entree: 50_000, maxDemande: 16_384 })).toEqual({
      maxTokens: 16_384,
      plafonne: false,
    });
    expect(plafonnerSortie({ fenetre: 0, entree: 50_000, maxDemande: 16_384 })).toEqual({
      maxTokens: 16_384,
      plafonne: false,
    });
    expect(plafonnerSortie({ fenetre: null, entree: null, maxDemande: 4096 })).toEqual({
      maxTokens: 4096,
      plafonne: false,
    });
  });

  it("budget ABSENT/invalide → null = ne rien envoyer (décision 2)", () => {
    expect(plafonnerSortie({ fenetre: 131_072, entree: 1000, maxDemande: undefined })).toEqual({
      maxTokens: null,
      plafonne: false,
    });
    expect(plafonnerSortie({ fenetre: 131_072, entree: 1000, maxDemande: 0 })).toEqual({
      maxTokens: null,
      plafonne: false,
    });
    expect(plafonnerSortie({ fenetre: 131_072, entree: 1000, maxDemande: -3 })).toEqual({
      maxTokens: null,
      plafonne: false,
    });
  });

  it("entrée qui mange tout → plancher 1 (jamais 0 ni négatif)", () => {
    expect(plafonnerSortie({ fenetre: 8192, entree: 8192, maxDemande: 4096 })).toEqual({
      maxTokens: 1,
      plafonne: true,
    });
    expect(plafonnerSortie({ fenetre: 8192, entree: 99_999, maxDemande: 4096 })).toEqual({
      maxTokens: 1,
      plafonne: true,
    });
  });

  it("entrée inconnue → comptée 0 (borne fenêtre − marge)", () => {
    expect(plafonnerSortie({ fenetre: 131_072, entree: null, maxDemande: 200_000 })).toEqual({
      maxTokens: 129_761, // 131072 - 1311
      plafonne: true,
    });
  });

  it("le plafond suit le réglage de marge", () => {
    const base = { fenetre: 131_072, entree: 100_000, maxDemande: 60_000 };
    expect(plafonnerSortie({ ...base, margeReglee: 0 }).maxTokens).toBe(31_072);
    expect(plafonnerSortie({ ...base, marge: 0 }).maxTokens).toBe(31_072);
    expect(plafonnerSortie({ ...base, margeReglee: 4096 }).maxTokens).toBe(26_976);
  });

  it("ne descend jamais sous le budget demandé quand le reste est plus grand", () => {
    // fenêtre 1 M, entrée 100 k, marge 4096 → reste 944480 > 16384
    expect(plafonnerSortie({ fenetre: 1_048_576, entree: 100_000, maxDemande: 16_384 })).toEqual({
      maxTokens: 16_384,
      plafonne: false,
    });
  });
});

describe("estErreurPlafondSortie — motif d'erreur fournisseur", () => {
  it("positifs : le budget de sortie dépasse ce qu'il reste", () => {
    expect(
      estErreurPlafondSortie(
        "input length and `max_tokens` exceed context limit: 188240 + 21333 > 200000, decrease input length or `max_tokens` and try again",
      ),
    ).toBe(true);
    expect(
      estErreurPlafondSortie(
        "max_tokens is too large: 100000. This model supports at most 32768 completion tokens, whereas you provided 100000.",
      ),
    ).toBe(true);
    expect(estErreurPlafondSortie("max_tokens exceeds the available context size")).toBe(true);
    expect(
      estErreurPlafondSortie(
        "400: Invalid 'max_output_tokens': integer above the maximum value. Expected a value <= 32768.",
      ),
    ).toBe(true);
    expect(estErreurPlafondSortie("max_completion_tokens (1044400) > context window (1048576) minus input")).toBe(true);
  });

  it("négatifs : dépassement d'ENTRÉE, débit, quota, clé, texte vide", () => {
    expect(
      estErreurPlafondSortie("This model's maximum context length is 128000 tokens. However, you requested 130000 tokens"),
    ).toBe(false);
    expect(estErreurPlafondSortie("rate limit: max tokens per minute exceeded")).toBe(false);
    expect(estErreurPlafondSortie("429 Too many requests: max_tokens limit")).toBe(false);
    expect(estErreurPlafondSortie("Invalid API key provided")).toBe(false);
    expect(estErreurPlafondSortie("")).toBe(false);
    expect(estErreurPlafondSortie(undefined)).toBe(false);
    expect(estErreurPlafondSortie("upstream request failed (500)")).toBe(false);
    expect(estErreurPlafondSortie("context_length_exceeded")).toBe(false);
  });
});

describe("champSortieOmissible — le champ peut-il être omis pour cette API ?", () => {
  it("vrai pour les API qui n'écrivent le champ que s'il est défini", () => {
    expect(champSortieOmissible("openai-completions")).toBe(true);
    expect(champSortieOmissible("openai-responses")).toBe(true);
    expect(champSortieOmissible("openai-codex-responses")).toBe(true);
    expect(champSortieOmissible("azure-openai-responses")).toBe(true);
  });

  it("faux quand le fournisseur EXIGE max_tokens (Anthropic, Google, Mistral, Bedrock)", () => {
    expect(champSortieOmissible("anthropic-messages")).toBe(false);
    expect(champSortieOmissible("google-generative-ai")).toBe(false);
    expect(champSortieOmissible("mistral-conversations")).toBe(false);
    expect(champSortieOmissible("bedrock-converse-stream")).toBe(false);
    expect(champSortieOmissible(undefined)).toBe(false);
    expect(champSortieOmissible("")).toBe(false);
  });
});

describe("peutReessayerSansChamp — le réessai UNE fois (décision 3)", () => {
  const erreur = "input length and `max_tokens` exceed context limit: 188240 + 21333 > 200000";

  it("réessaie une fois sur l'erreur, pour une API qui accepte l'omission", () => {
    expect(peutReessayerSansChamp({ errorMessage: erreur, api: "openai-completions" })).toBe(true);
    expect(peutReessayerSansChamp({ errorMessage: erreur, api: "openai-responses" })).toBe(true);
  });

  it("ne réessaie JAMAIS une seconde fois", () => {
    expect(peutReessayerSansChamp({ errorMessage: erreur, api: "openai-completions", dejaReessaye: true })).toBe(false);
  });

  it("ne réessaie pas sans erreur (succès, autre erreur)", () => {
    expect(peutReessayerSansChamp({ errorMessage: "500 internal server error", api: "openai-completions" })).toBe(false);
    expect(peutReessayerSansChamp({ errorMessage: "", api: "openai-completions" })).toBe(false);
    expect(peutReessayerSansChamp({ errorMessage: undefined, api: "openai-completions" })).toBe(false);
  });

  it("ne réessaie pas quand le fournisseur EXIGE max_tokens (Anthropic, Google, Bedrock)", () => {
    expect(peutReessayerSansChamp({ errorMessage: erreur, api: "anthropic-messages" })).toBe(false);
    expect(peutReessayerSansChamp({ errorMessage: erreur, api: "google-generative-ai" })).toBe(false);
    expect(peutReessayerSansChamp({ errorMessage: erreur, api: "bedrock-converse-stream" })).toBe(false);
    expect(peutReessayerSansChamp({ errorMessage: erreur, api: undefined })).toBe(false);
  });
});

describe("indicationPlafond — l'indication affichée à côté de « max tokens »", () => {
  it("fenêtre connue, marge automatique : plafond = fenêtre − marge, effectif = saisi", () => {
    // 131 072 × 1 % = 1310,72 → marge 1311 ; plafond 129 761.
    expect(indicationPlafond({ fenetre: 131_072, maxTokens: 16_384 })).toEqual({
      fenetre: 131_072,
      marge: 1311,
      margeSource: "auto",
      plafond: 129_761,
      sortieEffective: 16_384,
      plafonne: false,
    });
  });

  it("valeur saisie AU-DESSUS du plafond → plafonne:true et effectif = plafond", () => {
    const r = indicationPlafond({ fenetre: 131_072, maxTokens: 200_000 });
    expect(r.plafonne).toBe(true);
    expect(r.sortieEffective).toBe(129_761);
    expect(r.plafond).toBe(129_761);
  });

  it("valeur saisie ÉGALE au plafond → pas de plafonnement", () => {
    const r = indicationPlafond({ fenetre: 131_072, maxTokens: 129_761 });
    expect(r.plafonne).toBe(false);
    expect(r.sortieEffective).toBe(129_761);
  });

  it("marge RÉGLÉE : la source est signalée et le plafond suit le réglage", () => {
    const r = indicationPlafond({ fenetre: 131_072, maxTokens: 16_384, margeReglee: 4096 });
    expect(r.margeSource).toBe("reglee");
    expect(r.marge).toBe(4096);
    expect(r.plafond).toBe(126_976);
    // Réglage 0 = aucune marge (valeur explicite, respectée).
    expect(indicationPlafond({ fenetre: 131_072, maxTokens: 200_000, margeReglee: 0 }).plafond).toBe(131_072);
    // Réglage illisible → retour à l'automatique.
    expect(indicationPlafond({ fenetre: 131_072, maxTokens: 16_384, margeReglee: NaN }).margeSource).toBe("auto");
  });

  it("fenêtre INCONNUE → aucun plafond, aucun chiffre inventé", () => {
    expect(indicationPlafond({ fenetre: undefined, maxTokens: 16_384 })).toEqual({
      fenetre: null,
      marge: null,
      margeSource: null,
      plafond: null,
      sortieEffective: 16_384,
      plafonne: false,
    });
    expect(indicationPlafond({ fenetre: 0, maxTokens: 16_384 }).plafond).toBeNull();
    expect(indicationPlafond({ fenetre: -5, maxTokens: 16_384 }).plafond).toBeNull();
  });

  it("maxTokens vide/absent → pas de maximum effectif (mais plafond affichable)", () => {
    const r = indicationPlafond({ fenetre: 131_072, maxTokens: undefined });
    expect(r.sortieEffective).toBeNull();
    expect(r.plafonne).toBe(false);
    expect(r.plafond).toBe(129_761);
    expect(indicationPlafond({ fenetre: 131_072, maxTokens: 0 }).sortieEffective).toBeNull();
  });

  it("marge plus grande que la fenêtre → plancher 1 (jamais 0 ni négatif)", () => {
    const r = indicationPlafond({ fenetre: 4_096, maxTokens: 2_000, margeReglee: 65_536 });
    expect(r.plafond).toBe(1);
    expect(r.sortieEffective).toBe(1);
    expect(r.plafonne).toBe(true);
  });

  it("le plafond est EXACTEMENT celui du clamp par requête (entrée vide)", () => {
    for (const fenetre of [8_192, 131_072, 262_144, 1_048_576]) {
      const plafond = indicationPlafond({ fenetre, maxTokens: 1 }).plafond;
      expect(plafond).toBe(plafonnerSortie({ fenetre, entree: 0, maxDemande: 99_999_999 }).maxTokens);
    }
  });
});
