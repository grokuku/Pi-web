// ── Tests unitaires : regroupement d'affichage des appels d'outils (×N) ─────
// Le regroupement est calculé AU RENDU (le réducteur et les DisplayMessage ne
// sont pas touchés) : ces tests couvrent donc les seules règles qui décident
// de l'affichage d'un compteur — fusion d'appels identiques CONSÉCUTIFS,
// coupure par une entrée non-action, coupure par un bloc `delegate`, et
// absence de compteur (count = 1) quand il n'y a rien à regrouper.
import { describe, it, expect } from "vitest";
import { groupToolCalls, indexToolCallGroups } from "./tool-call-groups";
import type { ToolCallInfo } from "../types";

let seq = 0;
function tc(name: string, overrides: Partial<ToolCallInfo> = {}): ToolCallInfo {
  seq += 1;
  return {
    id: `t${seq}`,
    name,
    args: {},
    output: "",
    isError: false,
    isStreaming: false,
    ...overrides,
  };
}

describe("groupToolCalls — appels identiques consécutifs", () => {
  it("laisse chaque appel isolé quand les noms diffèrent", () => {
    const a = tc("read");
    const b = tc("bash");
    const groups = groupToolCalls([a, b]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.count)).toEqual([1, 1]);
    expect(groups[0].calls).toEqual([a]);
    expect(groups[1].calls).toEqual([b]);
    expect(groups[0].label).toBe("read");
  });

  it("fusionne N appels identiques consécutifs en un groupe compté", () => {
    const calls = [tc("read"), tc("read"), tc("read")];
    const groups = groupToolCalls(calls);
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(3);
    expect(groups[0].calls).toEqual(calls);
    expect(groups[0].label).toBe("read");
  });

  it("un libellé différent coupe le groupe (aucun total agrégé à distance)", () => {
    const groups = groupToolCalls([tc("read"), tc("read"), tc("bash"), tc("read")]);
    expect(groups.map((g) => [g.label, g.count])).toEqual([
      ["read", 2],
      ["bash", 1],
      ["read", 1],
    ]);
  });

  it("une entrée non-action (null) coupe le groupe", () => {
    const groups = groupToolCalls([tc("read"), null, tc("read")]);
    expect(groups.map((g) => g.count)).toEqual([1, 1]);
    expect(groups.map((g) => g.label)).toEqual(["read", "read"]);
  });

  it("un appel `breakOn` ne fusionne jamais et clôt le groupe", () => {
    const delegate = tc("delegate");
    const groups = groupToolCalls([tc("read"), delegate, tc("read"), tc("read")], {
      breakOn: (call) => call.name === "delegate",
    });
    expect(groups.map((g) => [g.label, g.count])).toEqual([
      ["read", 1],
      ["delegate", 1],
      ["read", 2],
    ]);
  });

  it("ne perd aucun appel et accepte une liste vide", () => {
    const calls = [tc("read"), tc("read"), null, tc("bash")];
    const groups = groupToolCalls(calls);
    expect(groups.reduce((n, g) => n + g.calls.length, 0)).toBe(3);
    expect(groupToolCalls([])).toEqual([]);
  });
});

describe("indexToolCallGroups — métadonnées de rendu", () => {
  it("marque la TÊTE du groupe et expose son compteur", () => {
    const first = tc("read");
    const second = tc("read");
    const other = tc("bash");
    const index = indexToolCallGroups(groupToolCalls([first, second, other]));
    expect(index.get(first.id)).toEqual({ count: 2, leader: true });
    expect(index.get(second.id)).toEqual({ count: 2, leader: false });
    expect(index.get(other.id)).toEqual({ count: 1, leader: true });
  });
});
