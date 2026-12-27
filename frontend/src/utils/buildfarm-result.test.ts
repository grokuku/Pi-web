// Tests du helper PUR `buildfarm-result` : extraction des métadonnées du message
// `buildfarm_result` (details.buildfarm) pour l'en-tête du bloc + libellés de verdict.
import { describe, expect, it } from "vitest";
import {
  buildfarmVerdictLabelKey,
  extractBuildfarmResult,
  isBuildfarmResultFailed,
} from "./buildfarm-result";

describe("extractBuildfarmResult", () => {
  it("ignore les autres customType (jamais de métadonnées détournées)", () => {
    expect(extractBuildfarmResult("subagent_result", { buildfarm: { verdict: "VERT" } })).toBeUndefined();
    expect(extractBuildfarmResult(undefined, { buildfarm: { verdict: "VERT" } })).toBeUndefined();
  });

  it("extrait verdict + durée + snapshot", () => {
    const info = extractBuildfarmResult("buildfarm_result", {
      buildfarm: { verdict: "ROUGE", durationS: 120, runNumber: 3, snapshot: "/tmp/pi-bf-3" },
    });
    expect(info).toEqual({ verdict: "ROUGE", durationS: 120, runNumber: 3, snapshot: "/tmp/pi-bf-3" });
  });

  it("details absents ou corrompus ⇒ undefined / verdict ERREUR (jamais un faux VERT)", () => {
    expect(extractBuildfarmResult("buildfarm_result", undefined)).toBeUndefined();
    expect(extractBuildfarmResult("buildfarm_result", {})).toBeUndefined();
    expect(extractBuildfarmResult("buildfarm_result", { buildfarm: "x" })).toBeUndefined();
    expect(extractBuildfarmResult("buildfarm_result", { buildfarm: { durationS: 3 } })?.verdict).toBe("ERREUR");
    expect(
      extractBuildfarmResult("buildfarm_result", { buildfarm: { verdict: "VERT", durationS: -5 } })?.durationS,
    ).toBe(0);
  });
});

describe("verdict", () => {
  it("seul VERT est un succès", () => {
    expect(isBuildfarmResultFailed({ verdict: "VERT" })).toBe(false);
    expect(isBuildfarmResultFailed({ verdict: "ROUGE" })).toBe(true);
    expect(isBuildfarmResultFailed({ verdict: "ERREUR" })).toBe(true);
    expect(isBuildfarmResultFailed(undefined)).toBe(false);
  });

  it("clés i18n des verdicts connus, null sinon", () => {
    expect(buildfarmVerdictLabelKey("VERT")).toBe("chat.buildfarmVerdictGreen");
    expect(buildfarmVerdictLabelKey("ROUGE")).toBe("chat.buildfarmVerdictRed");
    expect(buildfarmVerdictLabelKey("ERREUR")).toBe("chat.buildfarmVerdictError");
    expect(buildfarmVerdictLabelKey("AUTRE")).toBeNull();
  });
});
