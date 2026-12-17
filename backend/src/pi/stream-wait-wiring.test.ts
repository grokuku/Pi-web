/**
 * stream-wait-wiring.test.ts — LOT 6 : CÂBLAGE du canal « j'attends légitimement »
 * dans les DEUX pilotes du détecteur de silence.
 *
 *  - session PRINCIPALE (`session.ts` → `withSessionTimeout`) : test FONCTIONNEL
 *    (timers simulés) — une génération déclarée pour le projet protège le run
 *    au-delà du délai de silence ; libérée, le filet coupe de nouveau.
 *  - SOUS-AGENT (`extensions/harness-orchestrator/index.ts`, rôle `execute`) :
 *    l'extension n'est pas importable depuis le backend (elle dépend du SDK) →
 *    le câblage est verrouillé par une lecture STATIQUE de sa source (fs).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_SILENCE_CHECK_INTERVAL_MS, withSessionTimeout } from "./session.js";
import { DEFAULT_STREAM_SILENCE_TIMEOUT_MS } from "./stream-silence.js";
import { acquireStreamWait, resetStreamWaitRegistryForTests } from "./stream-wait.js";

const HARNESS_SOURCE = readFileSync(
  fileURLToPath(new URL("../../../extensions/harness-orchestrator/index.ts", import.meta.url)),
  "utf8",
);
const SESSION_SOURCE = readFileSync(
  fileURLToPath(new URL("./session.ts", import.meta.url)),
  "utf8",
);

describe("lot 6 — session PRINCIPALE : génération déclarée protège le run", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStreamWaitRegistryForTests();
  });
  afterEach(() => {
    resetStreamWaitRegistryForTests();
    vi.useRealTimers();
  });

  it("n'abort PAS tant que l'attente déclarée court, puis abort après libération", async () => {
    const abort = vi.fn(async () => {});
    const fakeSession = { model: undefined, abort } as any;
    const projectId = "proj-gen-lot6";

    // La génération d'image déclare son attente pour CE projet.
    const release = acquireStreamWait(projectId, { maxMs: 1_200_000 });

    const pending = withSessionTimeout(
      new Promise<void>(() => {}),
      fakeSession,
      projectId,
      "code-test",
    );
    const outcome = pending.then(
      () => "resolved",
      (e: Error) => e,
    );
    await vi.advanceTimersByTimeAsync(0); // slot LLM + détecteur

    // 18 min sans AUCUN événement streamé : la pause légitime protège le run.
    await vi.advanceTimersByTimeAsync(1_080_000);
    expect(abort).not.toHaveBeenCalled();

    // Libération (fin de génération) → le silence repart de zéro, puis coupe.
    release();
    await vi.advanceTimersByTimeAsync(
      DEFAULT_STREAM_SILENCE_TIMEOUT_MS + SESSION_SILENCE_CHECK_INTERVAL_MS,
    );
    const err = await outcome;
    expect(abort).toHaveBeenCalledTimes(1);
    expect((err as Error).message).toContain("flux silencieux");
  });
});

describe("lot 6 — câblage STATIQUE des deux pilotes du détecteur", () => {
  it("session.ts passe la portée du projet au détecteur (waitKey: projectId)", () => {
    expect(SESSION_SOURCE).toContain("waitKey: projectId");
  });

  it("harness-orchestrator passe la portée du projet du sous-agent (waitKey: subagentProjectId)", () => {
    expect(HARNESS_SOURCE).toContain("waitKey: subagentProjectId");
  });

  it("l'outil de génération déclare l'attente dans le registre partagé", () => {
    const toolCore = readFileSync(
      fileURLToPath(new URL("../images/tool-core.ts", import.meta.url)),
      "utf8",
    );
    expect(toolCore).toContain("acquireStreamWait(projectId");
  });
});
