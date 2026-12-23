/**
 * project-activity.test.ts — canal STATUT « activité par projet ».
 *
 * Verrouille le correctif du 2026-12-23 (soir) : un projet QUITTÉ (socket
 * désabonnée) dont le run se termine doit voir son point d'activité S'ÉTEINDRE,
 * sans réécouter le flux pi_event (la fuite inter-projets corrigée). Le canal
 * ne transporte QUE { type, projectId, active } — jamais un contenu d'event.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildActivityFrame,
  clearProjectActivity,
  getActiveProjects,
  isProjectActive,
  observeActivityEvent,
  resetProjectActivityForTests,
  subscribeActivity,
  sweepStaleActivity,
  DELEGATE_RUN_SILENCE_MS,
  MAIN_RUN_SILENCE_MS,
  type ProjectActivityFrame,
} from "./project-activity.js";

const PID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const T0 = 1_700_000_000_000;

function collect(): { frames: ProjectActivityFrame[]; stop: () => void } {
  const frames: ProjectActivityFrame[] = [];
  const stop = subscribeActivity((f) => frames.push(f));
  return { frames, stop };
}

/** Enveloppe sous-agent telle que l'émet harness-stream. */
function subagentEnvelope(type: string, runId = "d-1700000000000-aaaaaaaa", projectId = PID) {
  return {
    type: "subagent",
    source: "subagent",
    projectId,
    delegateRunId: runId,
    attempt: 1,
    delegateFunction: "execute",
    delegateLabel: "Exécution",
    model: "prov/model",
    taskExcerpt: "secret de tâche",
    event: { type },
  };
}

describe("canal activité — run principal", () => {
  beforeEach(() => resetProjectActivityForTests());

  it("agent_start allume, agent_settled éteint (une frame par transition)", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_start" }, PID, T0);
    expect(frames).toEqual([{ type: "project_activity", projectId: PID, active: true }]);
    observeActivityEvent({ type: "agent_settled" }, PID, T0 + 1);
    expect(frames).toEqual([
      { type: "project_activity", projectId: PID, active: true },
      { type: "project_activity", projectId: PID, active: false },
    ]);
    expect(isProjectActive(PID)).toBe(false);
  });

  it("aucune frame en double : un second agent_start n'émet rien", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_start" }, PID, T0);
    observeActivityEvent({ type: "agent_start" }, PID, T0 + 10);
    expect(frames).toHaveLength(1);
  });

  it("un agent_settled sans run ouvert n'émet rien (idempotent)", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_settled" }, PID, T0);
    expect(frames).toEqual([]);
  });

  it("les autres events (heartbeat, deltas, tools) n'émettent aucune frame", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "heartbeat" }, PID, T0);
    observeActivityEvent({ type: "message_update" }, PID, T0);
    observeActivityEvent({ type: "tool_execution_start" }, PID, T0);
    expect(frames).toEqual([]);
  });

  it("les projets sont étanches : l'activité de l'un n'allume pas l'autre", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_start" }, PID, T0);
    expect(isProjectActive(OTHER)).toBe(false);
    expect(frames.every((f) => f.projectId === PID)).toBe(true);
    expect(getActiveProjects()).toEqual([PID]);
  });
});

describe("canal activité — délégations (sous-agents)", () => {
  beforeEach(() => resetProjectActivityForTests());

  it("une délégation non bloquante maintient le projet actif après agent_settled", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_start" }, PID, T0);
    observeActivityEvent(subagentEnvelope("subagent_start"), PID, T0 + 1);
    observeActivityEvent({ type: "agent_settled" }, PID, T0 + 2);
    // Toujours actif : le sous-agent travaille encore.
    expect(isProjectActive(PID)).toBe(true);
    expect(frames.map((f) => f.active)).toEqual([true]);

    observeActivityEvent(subagentEnvelope("subagent_end"), PID, T0 + 3);
    expect(isProjectActive(PID)).toBe(false);
    expect(frames.map((f) => f.active)).toEqual([true, false]);
  });

  it("un event d'outil tardif APRÈS subagent_end ne ressuscite pas le run", () => {
    const { frames } = collect();
    observeActivityEvent(subagentEnvelope("subagent_start"), PID, T0);
    observeActivityEvent(subagentEnvelope("subagent_end"), PID, T0 + 1);
    const before = frames.length;
    observeActivityEvent(subagentEnvelope("tool_execution_end"), PID, T0 + 2);
    observeActivityEvent(subagentEnvelope("message_end"), PID, T0 + 3);
    expect(frames.length).toBe(before);
    expect(isProjectActive(PID)).toBe(false);
  });

  it("deux délégations : la fin de l'une n'éteint pas l'autre", () => {
    const { frames } = collect();
    const A = "d-1700000000000-aaaaaaaa";
    const B = "d-1700000000000-bbbbbbbb";
    observeActivityEvent(subagentEnvelope("subagent_start", A), PID, T0);
    observeActivityEvent(subagentEnvelope("subagent_start", B), PID, T0 + 1);
    observeActivityEvent(subagentEnvelope("subagent_end", A), PID, T0 + 2);
    expect(isProjectActive(PID)).toBe(true);
    expect(frames.map((f) => f.active)).toEqual([true]);
    observeActivityEvent(subagentEnvelope("subagent_end", B), PID, T0 + 3);
    expect(frames.map((f) => f.active)).toEqual([true, false]);
  });

  it("filet de sécurité : une délégation silencieuse est éteinte au-delà du seuil", () => {
    const { frames } = collect();
    observeActivityEvent(subagentEnvelope("subagent_start"), PID, T0);
    // Juste avant le seuil : rien.
    sweepStaleActivity(T0 + DELEGATE_RUN_SILENCE_MS);
    expect(isProjectActive(PID)).toBe(true);
    // Au-delà : extinction.
    sweepStaleActivity(T0 + DELEGATE_RUN_SILENCE_MS + 1);
    expect(isProjectActive(PID)).toBe(false);
    expect(frames.map((f) => f.active)).toEqual([true, false]);
  });

  it("filet de sécurité : un run principal sans aucun événement depuis 20 min est éteint", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_start" }, PID, T0);
    // Un heartbeat repousse l'échéance (preuve de vie).
    sweepStaleActivity(T0 + MAIN_RUN_SILENCE_MS - 1);
    expect(isProjectActive(PID)).toBe(true);
    observeActivityEvent({ type: "heartbeat" }, PID, T0 + MAIN_RUN_SILENCE_MS - 1);
    sweepStaleActivity(T0 + MAIN_RUN_SILENCE_MS + 100);
    expect(isProjectActive(PID)).toBe(true);
    sweepStaleActivity(T0 + 2 * MAIN_RUN_SILENCE_MS + 100);
    expect(isProjectActive(PID)).toBe(false);
    expect(frames.map((f) => f.active)).toEqual([true, false]);
  });
});

describe("canal activité — libération de session", () => {
  beforeEach(() => resetProjectActivityForTests());

  it("clearProjectActivity éteint le projet et toutes ses délégations", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_start" }, PID, T0);
    observeActivityEvent(subagentEnvelope("subagent_start"), PID, T0 + 1);
    clearProjectActivity(PID);
    expect(isProjectActive(PID)).toBe(false);
    expect(frames.map((f) => f.active)).toEqual([true, false]);
    // Idempotent : second appel → aucune frame.
    clearProjectActivity(PID);
    expect(frames).toHaveLength(2);
  });

  it("clearProjectActivity n'affecte pas un autre projet", () => {
    observeActivityEvent({ type: "agent_start" }, OTHER, T0);
    clearProjectActivity(PID);
    expect(isProjectActive(OTHER)).toBe(true);
  });
});

describe("canal activité — aucun contenu ne fuit", () => {
  beforeEach(() => resetProjectActivityForTests());

  it("la frame sérialisée est EXACTEMENT {type, projectId, active}", () => {
    const frame = buildActivityFrame(PID, true);
    expect(Object.keys(frame).sort()).toEqual(["active", "projectId", "type"]);
    expect(JSON.stringify(frame)).toBe(
      `{"type":"project_activity","projectId":"${PID}","active":true}`,
    );
  });

  it("une frame émise pour une délégation ne porte AUCUNE donnée de l'enveloppe", () => {
    const { frames } = collect();
    // L'enveloppe porte un extrait de tâche, un modèle, un label, un runId…
    observeActivityEvent(subagentEnvelope("subagent_start"), PID, T0);
    const payload = JSON.stringify(frames[0]);
    expect(payload).toBe(`{"type":"project_activity","projectId":"${PID}","active":true}`);
    for (const forbidden of ["secret de tâche", "prov/model", "Exécution", "d-1700000000000", "subagent"]) {
      expect(payload).not.toContain(forbidden);
    }
  });

  it("la frame d'un run principal ne porte ni type d'event ni texte", () => {
    const { frames } = collect();
    observeActivityEvent({ type: "agent_start", text: "contenu confidentiel" }, PID, T0);
    expect(JSON.stringify(frames[0])).not.toContain("contenu confidentiel");
    expect(JSON.stringify(frames[0])).not.toContain("agent_start");
  });

  it("un auditeur qui jette ne casse ni la chaîne ni les autres auditeurs", () => {
    const frames: ProjectActivityFrame[] = [];
    subscribeActivity(() => {
      throw new Error("boom");
    });
    subscribeActivity((f) => frames.push(f));
    expect(() => observeActivityEvent({ type: "agent_start" }, PID, T0)).not.toThrow();
    expect(frames).toHaveLength(1);
  });

  it("désabonnement : plus aucune frame n'est livrée à cet auditeur", () => {
    const { frames, stop } = collect();
    stop();
    observeActivityEvent({ type: "agent_start" }, PID, T0);
    expect(frames).toEqual([]);
  });
});

describe("canal activité — câblage (aucun serveur instancié)", () => {
  const SESSION_SOURCE = readFileSync(fileURLToPath(new URL("./session.ts", import.meta.url)), "utf8");
  const INDEX_SOURCE = readFileSync(fileURLToPath(new URL("../index.ts", import.meta.url)), "utf8");

  it("session.ts observe les events au point de passage UNIQUE (rawEmitToSubscribers)", () => {
    expect(SESSION_SOURCE).toContain("observeActivityEvent(event, projectId)");
    // Le point de passage voit AUSSI les enveloppes sous-agent (pont globalThis).
    expect(SESSION_SOURCE).toContain("registerSubagentEmitter((event, projectId) =>");
    // Libérations de session : l'état d'activité est éteint.
    expect(SESSION_SOURCE).toMatch(/clearProjectActivity\(projectId\)/);
  });

  it("index.ts diffuse la frame à TOUTES les sockets, SANS le filtre d'abonnement", () => {
    // La souscription d'activité est enregistrée par socket…
    expect(INDEX_SOURCE).toContain("subscribeActivity((frame) =>");
    // …et son corps n'est PAS gardé par `subscribedProjects` (contrairement à pi_event).
    const match = INDEX_SOURCE.match(/const unsubActivity = subscribeActivity\(\(frame\) => \{([\s\S]*?)\n  \}\);/);
    expect(match, "abonnement d'activité introuvable dans index.ts").not.toBeNull();
    const body = match?.[1] ?? "";
    expect(body).not.toContain("subscribedProjects");
    // Le contenu envoyé est la frame seule : l'event Pi n'est jamais recopié.
    expect(body).toContain("ws.send(JSON.stringify(frame))");
    expect(body).not.toMatch(/event\b/);
    // Désabonnement à la fermeture (pas de fuite d'auditeur).
    expect(INDEX_SOURCE).toContain("unsubActivity();");
  });

  it("index.ts publie l'instantané d'activité dans `connected`", () => {
    expect(INDEX_SOURCE).toContain("projectActivity: getActiveProjects()");
  });
});
