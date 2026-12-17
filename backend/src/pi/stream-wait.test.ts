/**
 * stream-wait.test.ts — LOT 6 : le canal « j'attends légitimement » entre un
 * OUTIL (extension, instance de module distincte) et le DÉTECTEUR DE SILENCE.
 *
 * Scénarios couverts (timers simulés) :
 *  - un run EN GÉNÉRATION (attente déclarée) n'est PAS coupé, même au-delà du
 *    délai de silence ;
 *  - un run silencieux HORS génération est TOUJOURS coupé ;
 *  - la libération fait repartir le silence de zéro (comme un `resume()`), et
 *    elle est idempotente ;
 *  - deux générations en parallèle COEXISTENT (compteur par entrées) ;
 *  - le PLAFOND de l'attente coupe quand même un run bloqué (pause non infinie) ;
 *  - la pause est limitée au PROJET : les autres projets gardent leur filet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StreamSilenceDetector } from "./stream-silence.js";
import {
  DEFAULT_STREAM_WAIT_MAX_MS,
  acquireStreamWait,
  clearExpiredStreamWaits,
  resetStreamWaitRegistryForTests,
  streamWaitState,
} from "./stream-wait.js";

const PID = "project-lot6";
const OTHER_PID = "project-autre";
const SILENCE_MS = 900_000; // 15 min (défaut)

/** Avance l'horloge simulée (Date.now est simulé par vi.useFakeTimers). */
function advance(ms: number): void {
  vi.advanceTimersByTime(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-16T10:00:00.000Z"));
  resetStreamWaitRegistryForTests();
});

afterEach(() => {
  resetStreamWaitRegistryForTests();
  vi.useRealTimers();
});

describe("StreamSilenceDetector + attente déclarée (génération d'image)", () => {
  it("un run EN GÉNÉRATION n'est PAS coupé (au-delà du délai de silence)", () => {
    const detector = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    // La génération déclare son attente (plafond 20 min > à la vérification).
    const release = acquireStreamWait(PID, { maxMs: 1_200_000, label: "generer_image" });

    // 19 minutes sans AUCUN événement streamé : toujours vivant.
    for (let i = 0; i < 19; i++) {
      advance(60_000);
      expect(detector.evaluate().status).toBe("alive");
    }
    expect(detector.waiting).toBe(true);
    expect(detector.silentMs).toBe(0);

    release();
  });

  it("un run silencieux HORS génération est TOUJOURS coupé", () => {
    const detector = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    advance(SILENCE_MS - 1);
    expect(detector.evaluate().status).not.toBe("silence");
    advance(1);
    expect(detector.evaluate().status).toBe("silence");
  });

  it("la libération fait repartir le silence de zéro (comme un resume())", () => {
    const detector = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    const release = acquireStreamWait(PID, { maxMs: SILENCE_MS });
    advance(10 * 60_000);
    expect(detector.evaluate().status).toBe("alive");

    release();
    advance(SILENCE_MS - 1);
    expect(detector.evaluate().status).not.toBe("silence");
    advance(1);
    expect(detector.evaluate().status).toBe("silence");
  });

  it("libérer deux fois ne lève pas l'attente d'une AUTRE génération", () => {
    const detector = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    const releaseA = acquireStreamWait(PID, { maxMs: SILENCE_MS });
    const releaseB = acquireStreamWait(PID, { maxMs: SILENCE_MS });

    releaseA();
    releaseA(); // idempotent : ne touche pas l'entrée de B
    expect(streamWaitState(PID)).toBe("active");
    advance(5 * 60_000);
    expect(detector.evaluate().status).toBe("alive");

    releaseB();
    expect(streamWaitState(PID)).toBe("none");
    advance(SILENCE_MS);
    expect(detector.evaluate().status).toBe("silence");
  });

  it("deux générations en parallèle : l'état reste correct (chacune son plafond)", () => {
    acquireStreamWait(PID, { maxMs: 1_200_000 }); // A : plafond 20 min
    acquireStreamWait(PID, { maxMs: 2_400_000 }); // B : plafond 40 min
    advance(1_300_000); // A a expiré, B court encore
    expect(streamWaitState(PID)).toBe("active");
    const releaseB = acquireStreamWait(PID, { maxMs: 2_400_000 }); // nouvelle attente : active
    expect(streamWaitState(PID)).toBe("active");
    releaseB();
    expect(streamWaitState(PID)).toBe("active"); // les autres entrées restent
  });
});

describe("StreamSilenceDetector + plafond de l'attente", () => {
  it("une attente JAMAIS libérée fait couper le run à son plafond", () => {
    const detector = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    // Plafond volontairement PLUS COURT que le délai de silence : c'est bien le
    // plafond qui coupe.
    acquireStreamWait(PID, { maxMs: 300_000 });

    advance(299_999);
    expect(detector.evaluate().status).toBe("alive");
    advance(1);
    const verdict = detector.evaluate();
    expect(verdict.status).toBe("silence");
    expect(verdict.silentMs).toBeGreaterThan(0);
  });

  it("l'entrée expirée est consommée : elle n'empoisonne pas le run suivant", () => {
    const detector = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    acquireStreamWait(PID, { maxMs: 300_000 });
    advance(300_001);
    expect(detector.evaluate().status).toBe("silence");
    // L'entrée expirée a été retirée du registre → plus rien ne bloque.
    expect(streamWaitState(PID)).toBe("none");
    // Un NOUVEAU run du même projet (nouveau détecteur) n'est pas coupé d'emblée.
    const next = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    expect(next.evaluate().status).not.toBe("silence");
  });

  it("plafond par défaut = 15 min (DEFAULT_STREAM_WAIT_MAX_MS)", () => {
    const release = acquireStreamWait(PID);
    expect(streamWaitState(PID)).toBe("active");
    advance(DEFAULT_STREAM_WAIT_MAX_MS);
    expect(streamWaitState(PID)).toBe("expired");
    release();
    expect(streamWaitState(PID)).toBe("none");
  });
});

describe("StreamSilenceDetector — la pause ne profite qu'à SON projet", () => {
  it("un autre projet reste coupé pendant une génération ailleurs", () => {
    const mine = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: PID });
    const other = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS, waitKey: OTHER_PID });

    const release = acquireStreamWait(PID, { maxMs: SILENCE_MS + 60_000 });
    advance(SILENCE_MS);
    expect(mine.evaluate().status).toBe("alive");
    expect(other.evaluate().status).toBe("silence");
    release();
  });

  it("sans waitKey, le détecteur ignore le registre (comportement d'avant le lot 6)", () => {
    const detector = new StreamSilenceDetector({ silenceTimeoutMs: SILENCE_MS });
    const release = acquireStreamWait(PID, { maxMs: SILENCE_MS });
    advance(SILENCE_MS);
    expect(detector.evaluate().status).toBe("silence");
    release();
  });
});

describe("registre stream-wait — contrats bas niveau", () => {
  it("clé vide → attente inerte, aucune exception", () => {
    const release = acquireStreamWait("   ");
    expect(streamWaitState("")).toBe("none");
    expect(() => release()).not.toThrow();
  });

  it("maxMs invalide (0, négatif, NaN) → plafond par défaut", () => {
    acquireStreamWait(PID, { maxMs: 0 });
    advance(DEFAULT_STREAM_WAIT_MAX_MS - 1);
    expect(streamWaitState(PID)).toBe("active");
    advance(1);
    expect(streamWaitState(PID)).toBe("expired");
  });

  it("clearExpiredStreamWaits ne retire que les entrées expirées", () => {
    acquireStreamWait(PID, { maxMs: 1_000 }); // expirée à t+1s
    acquireStreamWait(PID, { maxMs: 600_000 }); // encore active
    advance(2_000);
    clearExpiredStreamWaits(PID);
    expect(streamWaitState(PID)).toBe("active");
    expect(clearExpiredStreamWaits("cle-inconnue")).toBeUndefined();
  });
});
