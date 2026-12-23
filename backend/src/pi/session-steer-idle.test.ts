/**
 * session-steer-idle.test.ts — BUG-69 : `pi_steer` sur une session IDLE.
 *
 * Incident 2026-12-23 (« messages sans contenu ») : le client envoyait un
 * `pi_steer` alors que la session était idle. Le SDK jette `steer()` en
 * silence, MAIS l'horodatage injecté avant restait persisté → le modèle voyait
 * un message user réduit à « [horodatage] … ».
 *
 * Correctif verrouillé ici (comportement RÉEL de `steerPrompt`, pas une simple
 * lecture de source : le seam `__setSessionStateForTests` injecte une session
 * factice) :
 *   1. session IDLE  ⇒ `prompt()` complet, `steer()` JAMAIS appelé ;
 *   2. l'horodatage est injecté UNE SEULE FOIS, et AVANT l'appel retenu
 *      (aucun `custom_message` orphelin) ;
 *   3. session EN STREAMING ⇒ `steer()` normal, comportement inchangé
 *      (mode code ET mode harness).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setSessionStateForTests, steerPrompt } from "./session.js";

const PID = "pid-steer-idle-test";

function makeFakeState(opts: { streaming: boolean; mode?: string }) {
  const session = {
    isStreaming: opts.streaming,
    model: { provider: "fake-provider", id: "fake-model" },
    sendCustomMessage: vi.fn(async () => {}),
    prompt: vi.fn(async () => {}),
    steer: vi.fn(async () => {}),
  };
  const state: any = {
    session,
    isStreaming: opts.streaming,
    cwd: "/tmp/project",
    unsubscribe: null,
    projectId: PID,
    activeMode: opts.mode ?? "code",
    harnessAborted: false,
    harnessSteerMessages: [],
    allowWebSearch: false,
  };
  return { state, session };
}

afterEach(() => {
  __setSessionStateForTests(PID, null);
  vi.restoreAllMocks();
});

describe("BUG-69 — steerPrompt sur session IDLE : prompt() complet, pas de steer", () => {
  it("mode code : prompt() appelé, steer() jamais", async () => {
    const { state, session } = makeFakeState({ streaming: false, mode: "code" });
    __setSessionStateForTests(PID, state);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await steerPrompt("allo ?", PID, undefined, "Europe/Paris", null);

    expect(session.prompt).toHaveBeenCalledTimes(1);
    expect(session.steer).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toContain("session idle");
  });

  it("l'horodatage est injecté UNE SEULE FOIS et AVANT le prompt (aucun orphelin)", async () => {
    const { state, session } = makeFakeState({ streaming: false, mode: "code" });
    __setSessionStateForTests(PID, state);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await steerPrompt("allo ?", PID, undefined, "Europe/Paris", null);

    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
    const injectOrder = session.sendCustomMessage.mock.invocationCallOrder[0];
    const promptOrder = session.prompt.mock.invocationCallOrder[0];
    expect(injectOrder).toBeLessThan(promptOrder);
    // Repère déposé en mode IDLE (pas dans la file de steer) et invisible côté UI.
    const args = session.sendCustomMessage.mock.calls[0] as any[];
    expect(String(args[0]?.content ?? args[0])).toContain("[horodatage]");
    expect(args[1]).toEqual({ triggerTurn: false });
  });

  it("mode harness idle : prompt() complet aussi (même chemin, slot steer(harness))", async () => {
    const { state, session } = makeFakeState({ streaming: false, mode: "harness" });
    __setSessionStateForTests(PID, state);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await steerPrompt("allo ?", PID, undefined, "Europe/Paris", null);

    expect(session.prompt).toHaveBeenCalledTimes(1);
    expect(session.steer).not.toHaveBeenCalled();
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
  });

  it("les images suivent le message sur le chemin idle (options.images)", async () => {
    const { state, session } = makeFakeState({ streaming: false, mode: "code" });
    __setSessionStateForTests(PID, state);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const images = [{ data: "QUJD", mimeType: "image/png" }];
    await steerPrompt("regarde", PID, images, "Europe/Paris", null);

    expect(session.prompt).toHaveBeenCalledTimes(1);
    const options = (session.prompt.mock.calls[0] as any[])[1];
    expect(options.images).toEqual([{ type: "image", data: "QUJD", mimeType: "image/png" }]);
  });
});

describe("BUG-69 — steer LÉGITIME préservé : session réellement en streaming", () => {
  it("mode code : steer() appelé, prompt() jamais", async () => {
    const { state, session } = makeFakeState({ streaming: true, mode: "code" });
    __setSessionStateForTests(PID, state);

    await steerPrompt("continue", PID, undefined, "Europe/Paris", null);

    expect(session.steer).toHaveBeenCalledTimes(1);
    expect(session.prompt).not.toHaveBeenCalled();
    // Repère temporel déposé dans la file de steer, une seule fois.
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
    expect(session.sendCustomMessage.mock.invocationCallOrder[0]).toBeLessThan(
      session.steer.mock.invocationCallOrder[0],
    );
  });

  it("mode harness : steer() appelé, prompt() jamais", async () => {
    const { state, session } = makeFakeState({ streaming: true, mode: "harness" });
    __setSessionStateForTests(PID, state);

    await steerPrompt("continue", PID, undefined, "Europe/Paris", null);

    expect(session.steer).toHaveBeenCalledTimes(1);
    expect(session.prompt).not.toHaveBeenCalled();
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
  });

  it("les images sont transmises à steer() pendant le streaming", async () => {
    const { state, session } = makeFakeState({ streaming: true, mode: "code" });
    __setSessionStateForTests(PID, state);

    await steerPrompt("regarde", PID, [{ data: "QUJD", mimeType: "image/png" }], "Europe/Paris", null);

    const imageArg = (session.steer.mock.calls[0] as any[])[1];
    expect(imageArg).toEqual([{ type: "image", data: "QUJD", mimeType: "image/png" }]);
  });

  it("session absente ⇒ erreur explicite (inchangé)", async () => {
    __setSessionStateForTests(PID, null);
    await expect(steerPrompt("allo ?", PID)).rejects.toThrow("No active Pi session for this project");
  });
});
