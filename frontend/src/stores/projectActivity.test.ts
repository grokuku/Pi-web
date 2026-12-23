// @vitest-environment jsdom
/**
 * projectActivity.test.ts — validation STRICTE de la frame WS `project_activity`
 * (canal statut minimal : { type, projectId, active }).
 *
 * Une frame invalide ne doit RIEN changer : éteindre à tort le point d'un
 * projet en cours serait aussi gênant que de le laisser allumé.
 */
import { describe, expect, it } from "vitest";
import { parseProjectActivityEvent, parseActivitySnapshot } from "./projectActivity";

describe("parseProjectActivityEvent — forme stricte", () => {
  it("accepte la frame nominale (active vrai/faux)", () => {
    expect(parseProjectActivityEvent({ type: "project_activity", projectId: "p1", active: true })).toEqual({
      projectId: "p1",
      active: true,
    });
    expect(parseProjectActivityEvent({ type: "project_activity", projectId: "p1", active: false })).toEqual({
      projectId: "p1",
      active: false,
    });
  });

  it("rejette tout ce qui n'est pas (projectId non vide, active booléen)", () => {
    expect(parseProjectActivityEvent(null)).toBeNull();
    expect(parseProjectActivityEvent(undefined)).toBeNull();
    expect(parseProjectActivityEvent("project_activity")).toBeNull();
    expect(parseProjectActivityEvent({})).toBeNull();
    expect(parseProjectActivityEvent({ projectId: "", active: true })).toBeNull();
    expect(parseProjectActivityEvent({ projectId: 42, active: true })).toBeNull();
    // `active` non booléen (ex. "true", 1) → refusé, jamais interprété.
    expect(parseProjectActivityEvent({ projectId: "p1", active: "true" })).toBeNull();
    expect(parseProjectActivityEvent({ projectId: "p1", active: 1 })).toBeNull();
    expect(parseProjectActivityEvent({ projectId: "p1" })).toBeNull();
  });

  it("ignore les champs superflus (la frame ne doit en porter aucun)", () => {
    // Une frame enrichie par erreur ne peut pas transmettre de contenu à l'UI :
    // seuls projectId/active en sortent.
    const parsed = parseProjectActivityEvent({
      type: "project_activity",
      projectId: "p1",
      active: false,
      event: { type: "message_update", text: "secret" },
      text: "secret",
    });
    expect(parsed).toEqual({ projectId: "p1", active: false });
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });
});

describe("parseActivitySnapshot — instantané du message `connected`", () => {
  it("renvoie l'ensemble des projets actifs", () => {
    expect([...parseActivitySnapshot(["p1", "p2"])!]).toEqual(["p1", "p2"]);
    expect([...parseActivitySnapshot([])!]).toEqual([]);
  });

  it("filtre les entrées non-chaînes / vides", () => {
    expect([...parseActivitySnapshot(["p1", "", 3, null, "p2"])!]).toEqual(["p1", "p2"]);
  });

  it("absent (serveur plus ancien) → null : on ne réaligne RIEN", () => {
    expect(parseActivitySnapshot(undefined)).toBeNull();
    expect(parseActivitySnapshot(null)).toBeNull();
    expect(parseActivitySnapshot("p1")).toBeNull();
  });
});
