// ── Tests unitaires : applyPiEvent (cycle complet du streaming) ─────
// Vérifie le comportement du processor pur extrait de ChatView : création
// du message _streaming, concaténation des deltas, timing de la réflexion,
// tool calls, finalisation, timeout et dédup par id.
import { describe, it, expect, vi } from "vitest";
import { applyPiEvent, appendMessageDedup, findPendingUserMessages, getToolCallFallbackCount, isSameMessage, isSnapshotOlderThanLocalUser, mergeHistoryWithPending, mergeSnapshotWithLocalInFlight, prependHistoryBatch, normalizeUserContentForMatch, resetToolCallFallbackCount, PENDING_LAST_USER_KEEP_MS, PENDING_WINDOW_SKEW_MS, PENDING_USER_MAX_AGE_MS } from "./pi-events";
import type { DisplayMessage, PiEvent } from "../types";

// ── Helpers de construction d'événements ─────────────────────────────
function messageStart(id = "asst-1"): PiEvent {
  return { type: "message_start", message: { role: "assistant", id } };
}
function textDelta(delta: string): PiEvent {
  return { type: "message_update", assistantMessageEvent: { type: "text_delta", delta } };
}
function thinkingDelta(delta: string): PiEvent {
  return { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta } };
}
function toolcallStart(toolCallId: string, toolName: string, args: any = {}): PiEvent {
  return { type: "message_update", assistantMessageEvent: { type: "toolcall_start", toolCallId, toolName, args } };
}
function toolcallDelta(toolCallId: string, argsDelta: any): PiEvent {
  return { type: "message_update", assistantMessageEvent: { type: "toolcall_delta", toolCallId, argsDelta } };
}
function toolcallEnd(toolCallId: string, toolCall: any): PiEvent {
  return { type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCallId, toolCall } };
}
function toolExecUpdate(toolCallId: string, text: string): PiEvent {
  return { type: "tool_execution_update", toolCallId, partialResult: { content: [{ text }] } };
}
function toolExecEnd(toolCallId: string, text: string, isError = false): PiEvent {
  return { type: "tool_execution_end", toolCallId, result: { content: [{ text }] }, isError };
}
function messageEnd(id = "asst-1", usage?: any): PiEvent {
  return { type: "message_end", message: { role: "assistant", id, usage } };
}
function agentEndTimeout(): PiEvent {
  return { type: "agent_end", reason: "timeout" };
}

// Applique une séquence d'événements et renvoie l'état final.
function run(events: PiEvent[], initial: DisplayMessage[] = [], assistantId: string | null = null, t?: (key: string, ...args: any[]) => string) {
  let msgs = initial;
  let asstId = assistantId;
  for (const evt of events) {
    const r = applyPiEvent(msgs, evt, asstId, t);
    msgs = r.messages;
    asstId = r.assistantId;
  }
  return { msgs, asstId };
}

describe("applyPiEvent — cycle complet du streaming", () => {
  it("message_start crée un message assistant _streaming", () => {
    const { msgs, asstId } = run([messageStart("asst-1")]);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      id: "asst-1",
      role: "assistant",
      content: "",
      thinking: "",
      toolCalls: [],
      _streaming: true,
    });
    expect(asstId).toBe("asst-1");
  });

  it("text_delta concatène le contenu", () => {
    const { msgs } = run([messageStart("asst-1"), textDelta("Bonjour "), textDelta("monde")]);
    expect(msgs[0].content).toBe("Bonjour monde");
  });

  it("thinking_delta horodate thinkingStartedAt puis text_delta fige thinkingDurationMs", () => {
    // On fige Date.now pour un test déterministe.
    const now = 1_000_000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const { msgs } = run([
        messageStart("asst-1"),
        thinkingDelta("réfléchis…"),
        textDelta("réponse"),
      ]);
      expect(msgs[0].thinking).toBe("réfléchis…");
      expect(msgs[0].thinkingStartedAt).toBe(now);
      // thinkingDurationMs figé au premier text_delta = now - thinkingStartedAt = 0
      expect(msgs[0].thinkingDurationMs).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("thinkingDurationMs reste figé aux text_delta suivants", () => {
    const now = 1_000_000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const { msgs } = run([
        messageStart("asst-1"),
        thinkingDelta("a"),
        textDelta("x"),
        textDelta("y"),
      ]);
      expect(msgs[0].thinkingDurationMs).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("toolcall_start / delta / end gère le cycle complet d'un tool call", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      toolcallStart("tc-1", "read_file", { path: "/tmp/a" }),
      toolcallDelta("tc-1", { offset: 10 }),
      toolcallEnd("tc-1", { name: "read_file", arguments: { path: "/tmp/a", offset: 10 } }),
    ]);
    const tc = msgs[0].toolCalls[0];
    expect(tc).toMatchObject({
      id: "tc-1",
      name: "read_file",
      args: { path: "/tmp/a", offset: 10 },
      isStreaming: false,
    });
    expect(tc.startedAt).toBeDefined();
  });

  it("toolcall_start déduplique par id (pas de doublon)", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      toolcallStart("tc-1", "read_file"),
      toolcallStart("tc-1", "read_file"),
    ]);
    expect(msgs[0].toolCalls).toHaveLength(1);
  });

  it("tool_execution_update fusionne l'output (remplace par le résultat partiel)", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      toolcallStart("tc-1", "read_file"),
      toolExecUpdate("tc-1", "ligne 1"),
      toolExecUpdate("tc-1", "ligne 2"),
    ]);
    // L'update remplace l'output par le résultat partiel courant.
    expect(msgs[0].toolCalls[0].output).toBe("ligne 2");
    expect(msgs[0].toolCalls[0].isStreaming).toBe(true);
  });

  it("tool_execution_end finalise l'output et l'état d'erreur", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      toolcallStart("tc-1", "read_file"),
      toolExecEnd("tc-1", "résultat", true),
    ]);
    expect(msgs[0].toolCalls[0].output).toBe("résultat");
    expect(msgs[0].toolCalls[0].isError).toBe(true);
    expect(msgs[0].toolCalls[0].isStreaming).toBe(false);
  });

  it("message_end finalise (_streaming false) et préserve usage/stopReason", () => {
    const { msgs, asstId } = run([
      messageStart("asst-1"),
      textDelta("réponse"),
      messageEnd("asst-1", { input: 5, output: 3, cost: { total: 0.01 } }),
    ]);
    expect(msgs[0]._streaming).toBe(false);
    expect(msgs[0].usage).toEqual({ input: 5, output: 3, cost: { total: 0.01 } });
    expect(asstId).toBeNull();
  });

  it("message_end capture provider/modèle du tour (C1/C2) — responseModel prioritaire", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      {
        type: "message_end",
        message: {
          role: "assistant", id: "asst-1", stopReason: "error", errorMessage: "500: boom",
          provider: "ollama-cloud", model: "deepseek-v4.1-flash", responseModel: "deepseek-v4.1-flash-2026",
        },
      },
    ]);
    expect(msgs[0].provider).toBe("ollama-cloud");
    expect(msgs[0].model).toBe("deepseek-v4.1-flash-2026");
    expect(msgs[0].errorMessage).toBe("500: boom");
  });

  it("message_end capture le NOM LISIBLE du provider (C5) posé par le backend", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      {
        type: "message_end",
        message: {
          role: "assistant", id: "asst-1", stopReason: "error", errorMessage: "500: boom",
          provider: "provider_1779417542317_igjvu", providerName: "Ollama-Cloud",
        },
      },
    ]);
    // L'id brut reste disponible (diagnostic) MAIS le nom lisible l'accompagne :
    // la carte d'erreur affiche « Ollama Cloud », jamais l'id.
    expect(msgs[0].provider).toBe("provider_1779417542317_igjvu");
    expect(msgs[0].providerName).toBe("Ollama-Cloud");
  });

  it("agent_end reason:timeout → stopReason error + errorMessage localisé", () => {
    const t = vi.fn((key: string) => (key === "chat.timeoutError" ? "Temps dépassé" : key));
    const { msgs, asstId } = run(
      [messageStart("asst-1"), textDelta("partiel"), agentEndTimeout()],
      [],
      null,
      t,
    );
    expect(msgs[0]._streaming).toBe(false);
    expect(msgs[0].stopReason).toBe("error");
    expect(msgs[0].errorMessage).toBe("Temps dépassé");
    expect(asstId).toBeNull();
  });

  it("dédup par id sur les appends custom (injected)", () => {
    const custom: DisplayMessage = {
      id: "custom-1",
      role: "assistant",
      content: "note",
      thinking: "",
      toolCalls: [],
      timestamp: 1,
      customType: "git_notification",
      injected: true,
    };
    // Deux appends du même id → un seul message.
    const once = appendMessageDedup([], custom);
    const twice = appendMessageDedup(once, custom);
    expect(twice).toHaveLength(1);
    // Un id différent est bien ajouté.
    const other = appendMessageDedup(twice, { ...custom, id: "custom-2" });
    expect(other).toHaveLength(2);
  });
});

describe("applyPiEvent — ordre chronologique des blocs (fil chronologique)", () => {
  it("préserve l'ordre réel texte → outil → texte dans `blocks`", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      textDelta("Parfait, je fais le nettoyage. "),
      toolcallStart("tc-1", "delegate", { function: "execute" }),
      toolcallEnd("tc-1", { name: "delegate", arguments: { function: "execute" } }),
      textDelta("Terminé."),
    ]);
    // Le bloc du sous-agent est APRÈS le texte qui l'a introduit (et avant le
    // texte suivant) : c'est exactement ce que regroupait à tort l'ancien rendu
    // par type (outils toujours au-dessus du texte).
    expect(msgs[0].blocks).toEqual([
      { kind: "text", text: "Parfait, je fais le nettoyage. " },
      { kind: "toolCall", toolCallId: "tc-1" },
      { kind: "text", text: "Terminé." },
    ]);
    // Les agrégats restent inchangés (rétro-compatibilité).
    expect(msgs[0].content).toBe("Parfait, je fais le nettoyage. Terminé.");
    expect(msgs[0].toolCalls).toHaveLength(1);
  });

  it("un toolcall_start ne duplique pas un bloc déjà présent pour le même id", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      toolcallStart("tc-1", "delegate", {}),
      toolcallStart("tc-1", "delegate", {}),
    ]);
    expect(msgs[0].blocks?.filter((b) => b.kind === "toolCall")).toHaveLength(1);
  });
});

// ── Tests : rattachement de SECOURS d'un toolCall `delegate` (fix ordre chat) ──
// Quand le `toolcall_start` est manqué (coupure WS), le bloc de secours ne doit
// pas atterrir aveuglément sur le DERNIER message assistant (qui peut être la
// réponse finale) : il réintègre le message HÔTE de la délégation.
describe("applyPiEvent — rattachement de secours d'un delegate (fix ordre)", () => {
  function delegateHost(): DisplayMessage {
    return {
      id: "A", role: "assistant", content: "", thinking: "", timestamp: 1,
      toolCalls: [{ id: "tc-old", name: "delegate", args: { function: "execute" }, output: "", isError: false, isStreaming: false }],
      blocks: [{ kind: "toolCall", toolCallId: "tc-old" }],
    };
  }
  function finalAnswer(): DisplayMessage {
    return {
      id: "B", role: "assistant", content: "réponse finale", thinking: "", timestamp: 2,
      toolCalls: [], blocks: [{ kind: "text", text: "réponse finale" }],
    };
  }

  it("réintègre le message hôte du delegate, PAS la réponse finale", () => {
    resetToolCallFallbackCount();
    const { msgs } = run(
      [{ type: "tool_execution_start", toolCallId: "tc-new", toolName: "delegate", args: { function: "execute" } }],
      [delegateHost(), finalAnswer()],
    );
    // Le nouveau delegate est posé sur A (l'hôte de la délégation)…
    expect(msgs[0].toolCalls.map((tc) => tc.id)).toContain("tc-new");
    expect(msgs[0].blocks).toEqual([
      { kind: "toolCall", toolCallId: "tc-old" },
      { kind: "toolCall", toolCallId: "tc-new" },
    ]);
    // …et B (la réponse finale) reste intacte, sans bloc sous-agent après elle.
    expect(msgs[1].toolCalls).toHaveLength(0);
    expect(msgs[1].blocks).toEqual([{ kind: "text", text: "réponse finale" }]);
    expect(getToolCallFallbackCount()).toBe(1);
  });

  it("sans message hôte delegate, repli sur le dernier message assistant (comportement actuel)", () => {
    resetToolCallFallbackCount();
    const { msgs } = run(
      [{ type: "tool_execution_start", toolCallId: "tc-x", toolName: "read", args: { path: "/a" } }],
      [finalAnswer()],
    );
    expect(msgs[0].toolCalls.map((tc) => tc.id)).toContain("tc-x");
    expect(getToolCallFallbackCount()).toBe(1);
  });

  it("un delegate réintègre l'hôte même quand un message non-delegate suit", () => {
    resetToolCallFallbackCount();
    const middle: DisplayMessage = {
      id: "M", role: "assistant", content: "", thinking: "", timestamp: 3,
      toolCalls: [{ id: "tc-read", name: "read", args: {}, output: "ok", isError: false, isStreaming: false }],
      blocks: [{ kind: "toolCall", toolCallId: "tc-read" }],
    };
    const { msgs } = run(
      [{ type: "tool_execution_start", toolCallId: "tc-new2", toolName: "delegate", args: { function: "execute" } }],
      [delegateHost(), middle, finalAnswer()],
    );
    expect(msgs[0].toolCalls.map((tc) => tc.id)).toContain("tc-new2");
    expect(msgs[2].toolCalls).toHaveLength(0);
    expect(getToolCallFallbackCount()).toBe(1);
  });

  it("un delegate déjà résolu (output présent) n'est pas considéré hôte → repli dernier message", () => {
    resetToolCallFallbackCount();
    const resolved: DisplayMessage = {
      id: "R", role: "assistant", content: "", thinking: "", timestamp: 1,
      toolCalls: [{ id: "tc-done", name: "delegate", args: { function: "execute" }, output: "terminé", isError: false, isStreaming: false }],
      blocks: [{ kind: "toolCall", toolCallId: "tc-done" }],
    };
    const { msgs } = run(
      [{ type: "tool_execution_start", toolCallId: "tc-new3", toolName: "delegate", args: { function: "review" } }],
      [resolved, finalAnswer()],
    );
    // L'hôte « résolu » n'est pas retenu → repli sur le dernier message (B).
    expect(msgs[1].toolCalls.map((tc) => tc.id)).toContain("tc-new3");
    expect(getToolCallFallbackCount()).toBe(1);
  });
});

describe("applyPiEvent — tool_execution après message_end (correctif silence sous-agent)", () => {
  // Le SDK clôture le message assistant (message_end) AVANT d'exécuter ses
  // outils : `assistantId` devient null quand tool_execution_start arrive.
  // L'ancien updateLast (gardé par `id === assistantId`) jetait alors TOUS les
  // events d'exécution → sortie live, flag isStreaming et durées perdus (seul
  // la relecture pi_history les faisait apparaître).
  it("applique tool_execution_start/update au message porteur, même après message_end", () => {
    const { msgs, asstId } = run([
      messageStart("asst-1"),
      toolcallStart("tc-1", "delegate", { function: "execute" }),
      toolcallEnd("tc-1", { name: "delegate", arguments: { function: "execute" } }),
      messageEnd("asst-1"),
      { type: "tool_execution_start", toolCallId: "tc-1", toolName: "delegate", args: { function: "execute" } },
      toolExecUpdate("tc-1", "sous-agent Exécution lancé..."),
    ]);
    expect(asstId).toBeNull();
    const tc = msgs[0].toolCalls[0];
    expect(tc.output).toBe("sous-agent Exécution lancé...");
    expect(tc.isStreaming).toBe(true);
  });

  it("finalise l'outil après message_end (output + isError + endedAt)", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      toolcallStart("tc-1", "bash", { command: "false" }),
      messageEnd("asst-1"),
      { type: "tool_execution_start", toolCallId: "tc-1", toolName: "bash", args: { command: "false" } },
      toolExecEnd("tc-1", "boom", true),
    ]);
    const tc = msgs[0].toolCalls[0];
    expect(tc.output).toBe("boom");
    expect(tc.isError).toBe(true);
    expect(tc.isStreaming).toBe(false);
    expect(tc.endedAt).toBeDefined();
  });

  it("message_end reconstruit contenu et ordre depuis content[] si aucun delta (provider non streamé)", () => {
    const { msgs } = run([
      messageStart("asst-1"),
      {
        type: "message_end",
        message: {
          role: "assistant",
          id: "asst-1",
          content: [
            { type: "text", text: "avant" },
            { type: "toolCall", id: "tc-9", name: "delegate", arguments: { function: "execute" } },
            { type: "text", text: "après" },
          ],
        },
      },
    ]);
    expect(msgs[0].content).toBe("avant\naprès");
    expect(msgs[0].toolCalls[0]).toMatchObject({ id: "tc-9", name: "delegate" });
    expect(msgs[0].blocks).toEqual([
      { kind: "text", text: "avant" },
      { kind: "toolCall", toolCallId: "tc-9" },
      { kind: "text", text: "après" },
    ]);
    expect(msgs[0]._streaming).toBe(false);
  });
});

// ── Tests : filet de sécurité « réflexion seule ⇒ réponse » ────────────────
// Un provider peut renvoyer tout le texte dans `reasoning` (content vide) : le
// tour doit être PROMU en réponse, sans duplication, et jamais quand il porte un
// outil ou une erreur.
describe("applyPiEvent — filet de sécurité: réflexion seule promue en réponse", () => {
  function endWith(content: any[], stopReason?: string): PiEvent {
    return { type: "message_end", message: { role: "assistant", id: "asst-1", content, stopReason } };
  }

  it("thinking seul (content vide) → promu en réponse, réflexion vidée", () => {
    const { msgs } = run([messageStart("asst-1"), endWith([{ type: "thinking", thinking: "abc", thinkingSignature: "reasoning" }], "stop")]);
    expect(msgs[0].content).toBe("abc");
    expect(msgs[0].thinking).toBe("");
    expect(msgs[0].blocks).toEqual([{ kind: "text", text: "abc" }]);
    // Pas de duplication : le texte n'existe pas à la fois en réflexion et réponse.
    expect(msgs[0].toolCalls).toHaveLength(0);
  });

  it("non-régression: [thinking, text] inchangé", () => {
    const { msgs } = run([messageStart("asst-1"), endWith([
      { type: "thinking", thinking: "r" },
      { type: "text", text: "t" },
    ], "stop")]);
    expect(msgs[0].content).toBe("t");
    expect(msgs[0].thinking).toBe("r");
    expect(msgs[0].blocks).toEqual([
      { kind: "thinking", text: "r" },
      { kind: "text", text: "t" },
    ]);
  });

  it("non-régression: [thinking, toolCall] → AUCUNE promotion", () => {
    const { msgs } = run([messageStart("asst-1"), endWith([
      { type: "thinking", thinking: "abc" },
      { type: "toolCall", id: "tc-1", name: "read" },
    ], "toolUse")]);
    expect(msgs[0].content).toBe("");
    expect(msgs[0].thinking).toBe("abc");
    expect(msgs[0].toolCalls).toHaveLength(1);
  });

  it("non-régression: stopReason error + thinking seul → PAS de promotion", () => {
    const { msgs } = run([messageStart("asst-1"), endWith([{ type: "thinking", thinking: "abc" }], "error")]);
    expect(msgs[0].content).toBe("");
    expect(msgs[0].thinking).toBe("abc");
    expect(msgs[0].stopReason).toBe("error");
  });

  it("réflexion vide → PAS de promotion", () => {
    const { msgs } = run([messageStart("asst-1"), endWith([{ type: "thinking", thinking: "   " }], "stop")]);
    expect(msgs[0].content).toBe("");
  });
});

// ── Tests unitaires : findPendingUserMessages (filet de secours 6210d1c) ──
// Un pi_history construit AVANT le commit du message de l'utilisateur ne doit
// pas faire disparaître le message tout juste tapé de l'affichage.
// Correctif « question disparue » (incident Yuki) : la préservation ne dépend
// plus de l'âge (la fenêtre de 15 s expirait pendant les gros rattrapages)
// mais de la PRÉSENCE du contenu dans l'historique reçu — avec une borne
// « hors fenêtre serveur » quand l'historique est une tranche (windowFrom>0).
describe("findPendingUserMessages — messages user en vol", () => {
  const NOW = 1_000_000;

  function userMsg(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "user", content, thinking: "", toolCalls: [], timestamp };
  }

  it("ré-attache le message user optimiste récent absent de l'historique", () => {
    const pending = userMsg("opti-1", "salut", NOW - 100);
    const missing = findPendingUserMessages([pending], [userMsg("h1", "vieux", NOW - 9000)], NOW);
    expect(missing).toHaveLength(1);
    expect(missing[0].id).toBe("opti-1");
  });

  it("ne ré-attache PAS si le backend a déjà commité le même contenu (pas de doublon)", () => {
    const pending = userMsg("opti-1", "ma question", NOW - 100);
    // L'historique contient déjà le message commité (id backend ≠ id optimiste,
    // contenu identique) EN DERNIER user : c'est le flux normal, pas de perte.
    const history = [userMsg("h0", "vieux", NOW - 9000), userMsg("h2", "ma question", NOW - 50)];
    expect(findPendingUserMessages([pending], history, NOW)).toHaveLength(0);
  });

  it("préserve un message user ANCIEN identifié (clientMsgId) absent d'un historique COMPLET", () => {
    // Le rattrapage (1,96 Mo) peut prendre > 15 s à arriver : l'ancienne
    // fenêtre d'âge faisait disparaître la question. Avec un `clientMsgId`
    // (LOT 2 : tout envoi du client actuel en porte un), la bulle reste
    // préservée jusqu'à PENDING_USER_MAX_AGE_MS (5 min).
    const old = { ...userMsg("opti-old", "ma question", NOW - 16_000), clientMsgId: "uuid-old" };
    const missing = findPendingUserMessages([old], [userMsg("h1", "vieux", NOW - 60_000)], NOW);
    expect(missing).toHaveLength(1);
    expect(missing[0].id).toBe("opti-old");
  });

  it("② ÉCARTE un message user ancien SANS clientMsgId (hors fenêtre courte)", () => {
    // Correctif 2026-12-21 : « absent de l'historique → préservé quel que soit
    // l'âge » faisait survivre indéfiniment une bulle polluée (fil écrit dans le
    // mauvais projet, cache d'un autre projet). Sans identifiant client, une
    // bulle absente de l'historique n'est crue « en vol » que dans la fenêtre
    // courte (PENDING_USER_WINDOW_MS).
    const old = userMsg("opti-old", "bulle polluée", NOW - 16_000);
    expect(findPendingUserMessages([old], [userMsg("h1", "vieux", NOW - 60_000)], NOW)).toHaveLength(0);
  });

  it("② ÉCARTE une bulle trop VIEILLE même avec un clientMsgId (au-delà de PENDING_USER_MAX_AGE_MS)", () => {
    // Les 5 bulles de l'incident (11:22) recopiées dans le chat d'un autre
    // projet : identifiées, jamais confirmées. L'historique reçu est plus
    // ANCIEN qu'elles (donc la borne « backend plus récent » ne les jette pas) :
    // seule la borne d'âge les écarte — sans elle, elles survivaient à
    // indéfiniment à chaque resynchronisation.
    const polluted = { ...userMsg("c-1", "message d'un autre projet", NOW - PENDING_USER_MAX_AGE_MS - 60_000), clientMsgId: "uuid-1" };
    const history = [userMsg("h1", "vieux", NOW - 900_000), userMsg("h2", "moins vieux", NOW - 800_000)];
    expect(findPendingUserMessages([polluted], history, NOW)).toHaveLength(0);
    // …alors qu'une bulle identifiée RÉCENTE (dans la fenêtre) est conservée.
    const fresh = { ...userMsg("c-2", "message d'un autre projet", NOW - 2_000), clientMsgId: "uuid-2" };
    expect(findPendingUserMessages([fresh], history, NOW)).toHaveLength(1);
  });

  it("préserve aussi un message ancien identifié quand l'historique reçu est VIDE", () => {
    const old = { ...userMsg("opti-old", "ancien", NOW - 16_000), clientMsgId: "uuid-vide" };
    expect(findPendingUserMessages([old], [], NOW)).toHaveLength(1);
  });

  it("ne préserve PAS un message antérieur à la fenêtre serveur (pi_history tronqué, windowFrom > 0)", () => {
    // Message issu d'un lot antérieur déjà chargé (pi_history_page) : la
    // resync fenêtrée ne le contient pas et c'est NORMAL (il vit dans les
    // lots serveur) → le ré-attacher dupliquerait les vieux lots à chaque
    // resync. Marge de skew PENDING_WINDOW_SKEW_MS dépassée.
    const old = userMsg("page-old", "vieux lot", NOW - 600_000);
    const history = [userMsg("h1", "récent", NOW - 5_000), userMsg("h2", "récent2", NOW - 1_000)];
    const missing = findPendingUserMessages([old], history, NOW, undefined, { windowFrom: 40 });
    expect(missing).toHaveLength(0);
  });

  it("ne ré-attache PAS un candidat PÉRIMÉ sorti de la fenêtre (bug « ancien message en queue »)", () => {
    // Données RÉELLES (session dd5e824c, capture 2026-09-26) : le message
    // 13:01:15 est à l'index UI 2863, la fenêtre serveur du moment commence à
    // l'index 2864 avec un premier message à 13:01:55 — 40 s plus tard, donc
    // DANS la marge de skew (120 s). L'ancien filtre de floor le laissait
    // passer, il était cru « en vol » et ré-apposé EN FIN DE FIL après des
    // échanges du 26/09 18:51. Le backend ayant produit depuis des messages
    // bien plus récents (borne haute = dernier message − skew), il doit être
    // écarté — avec ou sans curseur de fenêtre.
    const OLD_TS = Date.parse("2026-09-24T13:01:15.224Z");
    const WIN_FIRST_TS = Date.parse("2026-09-24T13:01:55.294Z");
    const WIN_LAST_TS = Date.parse("2026-09-26T18:51:09.341Z");
    const stale = userMsg("e3015", "je veux bien que tu corriges les 3 petits défauts…", OLD_TS);
    const display = [
      userMsg("e3016", "suite du fil", WIN_FIRST_TS),
      userMsg("e3359", "je voulais ajouter holaf lib…", WIN_LAST_TS - 60_000),
      userMsg("e3366", "et pour info…", WIN_LAST_TS),
    ];
    const NOW_REAL = WIN_LAST_TS + 60_000;
    expect(findPendingUserMessages([stale], display, NOW_REAL, undefined, { windowFrom: 2864 })).toHaveLength(0);
    expect(findPendingUserMessages([stale], display, NOW_REAL)).toHaveLength(0);
    const merged = mergeHistoryWithPending(display, findPendingUserMessages([stale], display, NOW_REAL));
    expect(merged).toEqual(display);
    expect(merged[merged.length - 1].id).toBe("e3366"); // jamais l'ancien en queue
  });

  it("ne ré-attache PAS un message plus ancien que le dernier message de l'historique (idempotence)", () => {
    // Absent de l'historique ET plus ancien que son dernier message : il a
    // nécessairement été commité avant ceux-ci (ou n'a jamais été envoyé) —
    // une copie périmée ne doit jamais être ré-attachée, même sans fenêtre.
    const stale = userMsg("opti-old", "vieux", NOW - 300_000);
    const history = [userMsg("h1", "récent", NOW - 5_000), userMsg("h2", "plus récent", NOW - 1_000)];
    expect(findPendingUserMessages([stale], history, NOW)).toHaveLength(0);
  });

  it("préserve un candidat RÉCENT absent d'un historique FENÊTRÉ (plus récent que la fenêtre)", () => {
    // Le scénario incident : rattrapage fenêtré construit AVANT le commit de
    // la question — la question est plus récente que tout ce que la fenêtre
    // contient, donc non confirmable → préservée (identifiée par clientMsgId,
    // dans la fenêtre d'âge).
    const pending = { ...userMsg("opti-1", "ma question", NOW - 20_000), clientMsgId: "uuid-1" }; // > 15 s
    const history = [userMsg("h1", "vieux", NOW - 900_000), userMsg("h2", "récent", NOW - 100)];
    const missing = findPendingUserMessages([pending], history, NOW, undefined, { windowFrom: 40 });
    expect(missing).toHaveLength(1);
  });

  it("ne ressuscite PAS un message ANCIEN dont le contenu existe déjà dans l'historique (doublon ancien)", () => {
    // Un vieux message user déjà commité (présent dans l'historique reçu, pas
    // en dernier) ne doit pas être ré-attaché en queue à chaque resync.
    const old = userMsg("old-1", "ma question", NOW - 600_000);
    const history = [
      userMsg("h1", "ma question", NOW - 500_000),
      userMsg("h2", "réponse", NOW - 400_000),
      userMsg("h3", "autre", NOW - 100),
    ];
    expect(findPendingUserMessages([old], history, NOW)).toHaveLength(0);
  });

  it("ignore les messages _streaming et les assistants", () => {
    const streaming = { ...userMsg("s1", "x", NOW - 100), _streaming: true };
    const assistant: DisplayMessage = { id: "a1", role: "assistant", content: "y", thinking: "", toolCalls: [], timestamp: NOW - 100 };
    expect(findPendingUserMessages([streaming, assistant], [], NOW)).toHaveLength(0);
  });

  it("un doublon plus ancien à contenu identique ne masque pas le message récent", () => {
    // Le message « ma question » existe aussi plus loin dans l'historique, mais
    // PAS en dernier user (un message commité serait chronologiquement le
    // dernier) → le récent est conservé (sinon il disparaîtrait de l'affichage).
    const pending = userMsg("opti-1", "ma question", NOW - 100);
    const history = [
      userMsg("h1", "ma question", NOW - 8000), // doublon ancien
      userMsg("h2", "réponse", NOW - 7000),
      userMsg("h3", "autre", NOW - 6000),
    ];
    const missing = findPendingUserMessages([pending], history, NOW);
    expect(missing).toHaveLength(1);
  });

  it("un message user sans contenu identifiable (image seule) est conservé", () => {
    const imgOnly = userMsg("opti-img", "", NOW - 100);
    expect(findPendingUserMessages([imgOnly], [userMsg("h1", "vieux", NOW - 9000)], NOW)).toHaveLength(1);
  });

  it("aucun candidat → tableau vide (l'appelant ne modifie rien)", () => {
    expect(findPendingUserMessages([], [], NOW)).toHaveLength(0);
  });
});

// ── Tests unitaires : messages user à PIÈCE JOINTE (bug « message en bas de fil ») ──
// Séquences extraites de la session persistée réelle
// dd5e824c-bc11-41fa-9b81-c2914774a954 : l'entrée 47e095b2 (user, text+image,
// index 1414) est suivie de 11 entrées assistant/toolResult. Le backend committe
// le contenu AVEC le bloc de refs d'attachement en tête (« 🖼️ **image.png**
// (id: …, 7.7 KB)\n\n<texte> ») alors que le message OPTIMISTE affiché ne porte
// que le texte saisi : la comparaison de contenu brute échouait → le message
// déjà commité était ré-appendé EN FIN de fil au rechargement.
describe("findPendingUserMessages — messages à pièce jointe (fix chronologie)", () => {
  const NOW = 2_000_000;
  const IMG_ID = "a8a4a584-8004-46f7-b48b-f84f5e96adf6";
  // Contenu COMMITÉ réel (entrée 47e095b2) : refs préfixées + texte saisi.
  const COMMITTED_TEXT =
    `🖼️ **image.png** (id: ${IMG_ID}, 7.7 KB)\n\n` +
    "concernant INFRA-02, j'ai l'impression que le mode harness n'a pas été correctement restauré apres le redémarrage.";
  // Contenu OPTIMISTE affiché : le texte saisi, SANS le bloc de refs.
  const TYPED_TEXT =
    "concernant INFRA-02, j'ai l'impression que le mode harness n'a pas été correctement restauré apres le redémarrage.";

  function assistantMsg(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "assistant", content, thinking: "", toolCalls: [], timestamp };
  }
  function plainUser(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "user", content, thinking: "", toolCalls: [], timestamp };
  }
  function attachmentUser(id: string, content: string, timestamp: number): DisplayMessage {
    return {
      id, role: "user", content, thinking: "", toolCalls: [], timestamp,
      images: [{ attachmentId: IMG_ID, name: "image.png", mimeType: "image/png" }],
      attachmentRefs: [{ id: IMG_ID, name: "image.png", category: "image", size: 7885 }],
    };
  }

  it("(a) un message user avec pièce jointe suivi de 2 réponses reste à sa place (pas de ré-append en fin de fil)", () => {
    const committed = plainUser("h-attach", COMMITTED_TEXT, NOW - 90);
    const display = [
      committed,
      assistantMsg("a1", "réponse 1", NOW - 80),
      assistantMsg("a2", "réponse 2", NOW - 70),
    ];
    const optimistic = attachmentUser("opti", TYPED_TEXT, NOW - 100);
    const pending = findPendingUserMessages([optimistic], display, NOW);
    expect(pending).toHaveLength(0);
    const merged = pending.length > 0 ? [...display, ...pending] : display;
    expect(merged.map(m => m.id)).toEqual(["h-attach", "a1", "a2"]);
  });

  it("(a-bis) pièce jointe SANS texte (contenu optimiste « 📎 nom ») n'est pas ré-appendée", () => {
    const committed = plainUser("h", `🖼️ **image.png** (id: ${IMG_ID}, 7.7 KB)`, NOW - 90);
    const optimistic = attachmentUser("opti", "📎 image.png", NOW - 100);
    expect(findPendingUserMessages([optimistic], [committed], NOW)).toHaveLength(0);
  });

  it("(b) un message user simple suivi d'outils/compaction reste à sa place", () => {
    const display: DisplayMessage[] = [
      plainUser("h-user", "ma question", NOW - 90),
      assistantMsg("a1", "", NOW - 80),
      { id: "c1", role: "assistant", content: "", thinking: "", toolCalls: [], timestamp: NOW - 70, kind: "compaction", compaction: { summary: "résumé", tokensBefore: 1000 } },
    ];
    const pending = findPendingUserMessages([plainUser("opti", "ma question", NOW - 100)], display, NOW);
    expect(pending).toHaveLength(0);
  });

  it("(c) cohérence live vs rechargement : l'ordre reconstruit = l'ordre réel (user avant sa réponse)", () => {
    // Live : message optimiste (pièce jointe) puis réponse assistant.
    const live = [attachmentUser("opti", TYPED_TEXT, NOW - 100), assistantMsg("a1", "ok", NOW - 90)];
    // Rechargement : version COMMITÉE (refs préfixées) + même réponse.
    const display = [plainUser("h-attach", COMMITTED_TEXT, NOW - 99), assistantMsg("a1", "ok", NOW - 90)];
    const pending = findPendingUserMessages(live, display, NOW);
    expect(pending).toHaveLength(0);
    const merged = pending.length > 0 ? [...display, ...pending] : display;
    expect(merged.map(m => m.id)).toEqual(["h-attach", "a1"]);
  });

  it("normalise le préfixe de refs d'attachement (helper pur)", () => {
    expect(normalizeUserContentForMatch(COMMITTED_TEXT)).toBe(TYPED_TEXT);
    expect(normalizeUserContentForMatch(TYPED_TEXT)).toBe(TYPED_TEXT);
    expect(
      normalizeUserContentForMatch(
        `🖼️ **a.png** (id: ${IMG_ID}, 1 KB)\n📄 **b.pdf** (id: ffff-2222, 2 KB)\n\ntexte utile`,
      ),
    ).toBe("texte utile");
  });
});

// ── Tests unitaires : prependHistoryBatch (chargement par lots) ──────
// Les lots antérieurs (pi_history_page) sont préfixés à la liste locale,
// avec dédup par id (le lot et la liste partagent l'espace d'ids backend).
describe("prependHistoryBatch — préfixage d'un lot antérieur", () => {
  function msg(id: string, content: string): DisplayMessage {
    return { id, role: "user", content, thinking: "", toolCalls: [], timestamp: 0 };
  }

  it("préfixe le lot avant les messages existants (ordre chronologique)", () => {
    const result = prependHistoryBatch(
      [msg("e5", "récent"), msg("e6", "plus récent")],
      [msg("e2", "ancien"), msg("e3", "moins ancien")],
    );
    expect(result.map((m) => m.id)).toEqual(["e2", "e3", "e5", "e6"]);
  });

  it("dédup : les ids déjà présents localement sont écartés (rejeu/race)", () => {
    const result = prependHistoryBatch(
      [msg("e5", "récent")],
      [msg("e2", "ancien"), msg("e3", "déjà connu"), msg("e5", "doublon du récent")],
    );
    expect(result.map((m) => m.id)).toEqual(["e2", "e3", "e5"]);
  });

  it("lot entièrement connu → liste inchangée (même référence)", () => {
    const prev = [msg("e5", "récent")];
    expect(prependHistoryBatch(prev, [msg("e5", "doublon")])).toBe(prev);
    expect(prependHistoryBatch(prev, [])).toBe(prev);
  });

  it("doublons DANS le lot écartés ; messages sans id conservés", () => {
    const noId = { role: "user", content: "sans id", thinking: "", toolCalls: [] } as unknown as DisplayMessage;
    const result = prependHistoryBatch(
      [msg("e5", "existant")],
      [msg("e1", "a"), msg("e1", "dup intra-lot"), noId],
    );
    // e1-dup écarté (doublon intra-lot), noId conservé, préfixé avant e5.
    expect(result.map((m) => m.id ?? m.content)).toEqual(["e1", "sans id", "e5"]);
  });

  it("pagination successive : aucun trou ni doublon sur 3 lots", () => {
    let list: DisplayMessage[] = [msg("e9", "9"), msg("e10", "10")];
    list = prependHistoryBatch(list, [msg("e6", "6"), msg("e7", "7"), msg("e8", "8")]);
    list = prependHistoryBatch(list, [msg("e3", "3"), msg("e4", "4"), msg("e5", "5")]);
    list = prependHistoryBatch(list, [msg("e1", "1"), msg("e2", "2")]);
    expect(list.map((m) => m.id)).toEqual(["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10"]);
  });
});

// ── Tests unitaires : fusion historique + messages en vol ─────────────────
// Bug « ancien message user réapparu en fin de fil » (capture 2026-09-26) :
// après une resync fenêtrée, un message d'historique absent de la fenêtre
// pouvait être ré-apposa EN QUEUE. La fusion doit être IDEMPOTENTE (id ou
// identité normalisée : jamais deux occurrences) et ORDONNÉE (jamais un
// ancien message collé en fin de fil).
describe("mergeHistoryWithPending — fusion idempotente et ordonnée", () => {
  const NOW = 5_000_000;
  function userMsg(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "user", content, thinking: "", toolCalls: [], timestamp };
  }
  function assistantMsg(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "assistant", content, thinking: "", toolCalls: [], timestamp };
  }

  it("un message présent des deux côtés (même id) n'apparaît qu'une fois", () => {
    const display = [userMsg("h1", "ma question", NOW - 1000), assistantMsg("a1", "réponse", NOW - 900)];
    const pending = [userMsg("h1", "ma question", NOW - 1000)];
    const merged = mergeHistoryWithPending(display, pending);
    expect(merged.map((m) => m.id)).toEqual(["h1", "a1"]);
  });

  it("version optimiste et version commitée (ids différents, contenu identique) → une seule occurrence", () => {
    const committed = userMsg("h-entry", "ma question", NOW - 999);
    const optimistic = userMsg("opti-1", "ma question", NOW - 1000);
    const display = [committed, assistantMsg("a1", "réponse", NOW - 900)];
    const merged = mergeHistoryWithPending(display, [optimistic]);
    expect(merged.map((m) => m.id)).toEqual(["h-entry", "a1"]);
  });

  it("un message en vol PLUS ANCIEN que la fin de l'historique est inséré à sa place (jamais en queue)", () => {
    const display = [
      userMsg("h1", "vieux", NOW - 3000),
      assistantMsg("a1", "réponse 1", NOW - 2000),
      userMsg("h2", "récent", NOW - 1000),
    ];
    const late = userMsg("opti", "message daté", NOW - 2500);
    const merged = mergeHistoryWithPending(display, [late]);
    expect(merged.map((m) => m.id)).toEqual(["h1", "opti", "a1", "h2"]);
    expect(merged[merged.length - 1].id).toBe("h2");
  });

  it("un message en vol plus récent que tout l'historique est ajouté en fin de fil (flux normal)", () => {
    const display = [userMsg("h1", "ma question", NOW - 1000), assistantMsg("a1", "réponse", NOW - 900)];
    const pending = userMsg("opti", "nouvelle question", NOW - 100);
    const merged = mergeHistoryWithPending(display, [pending]);
    expect(merged.map((m) => m.id)).toEqual(["h1", "a1", "opti"]);
  });

  it("deux envois identiques espacés restent distincts (re-send légitime)", () => {
    const display = [userMsg("h1", "ok", NOW - 100_000)];
    const resend = userMsg("opti", "ok", NOW - 100);
    const merged = mergeHistoryWithPending(display, [resend]);
    expect(merged.map((m) => m.id)).toEqual(["h1", "opti"]);
  });

  it("pending vide → liste inchangée (même référence, aucun re-render inutile)", () => {
    const display = [userMsg("h1", "ma question", NOW - 1000)];
    expect(mergeHistoryWithPending(display, [])).toBe(display);
  });

  it("isSameMessage : id, identité utilisateur, pièces jointes, garde-fous", () => {
    const a = userMsg("o1", "salut", NOW - 1000);
    expect(isSameMessage(a, userMsg("h1", "salut", NOW - 900))).toBe(true);
    // Contenu identique mais horodatages éloignés → deux envois distincts.
    expect(isSameMessage(a, userMsg("h2", "salut", NOW - 50_000))).toBe(false);
    // Contenus différents → distincts.
    expect(isSameMessage(a, userMsg("h3", "autre", NOW - 900))).toBe(false);
    // Messages système/injectés : l'id seul fait foi (deux injections identiques
    // restent distinctes).
    const sys1 = { ...userMsg("s1", "capture", NOW - 1000), customType: "screenshot" };
    const sys2 = { ...sys1, id: "s2" };
    expect(isSameMessage(sys1, sys2)).toBe(false);
  });
});

// ── Tests unitaires : filets « instantané plus ancien » (lot 1) ──────────
// Le backend construit `pi_history` AVANT de committer le message qu'on vient
// d'envoyer (mesure : pi_prompt à T, pi_history à T+2 ms). L'instantané ne peut
// donc pas le contenir ; ces helpers empêchent que son application EFFACE une
// bulle user affichée mais pas encore commitée.
describe("filet — instantané plus ancien qu'une bulle user locale", () => {
  const NOW = 3_000_000;
  function userMsg(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "user", content, thinking: "", toolCalls: [], timestamp };
  }
  function assistantMsg(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "assistant", content, thinking: "", toolCalls: [], timestamp };
  }

  it("détecte un instantané construit AVANT la bulle en vol (dernier message bien plus ancien)", () => {
    const local = [userMsg("u-old", "question précédente", NOW - 900_000), userMsg("opti", "ma question", NOW)];
    // Instantané : le fil committé jusqu'à la réponse PRÉCÉDENTE (rien du nouvel envoi).
    const snapshot = [userMsg("h1", "question précédente", NOW - 899_000), assistantMsg("a1", "réponse", NOW - 880_000)];
    expect(isSnapshotOlderThanLocalUser(snapshot, local)).toBe(true);
  });

  it("un instantané au moins aussi récent n'est PAS jugé plus ancien (flux normal)", () => {
    const local = [userMsg("opti", "ma question", NOW)];
    const snapshot = [userMsg("h1", "ma question", NOW - 50), assistantMsg("a1", "réponse", NOW - 10)];
    expect(isSnapshotOlderThanLocalUser(snapshot, local)).toBe(false);
  });

  it("marge de skew respectée : 30 s d'écart ne déclenche rien, au-delà de la marge si", () => {
    const local = [userMsg("opti", "ma question", NOW)];
    expect(isSnapshotOlderThanLocalUser([assistantMsg("a1", "r", NOW - 30_000)], local)).toBe(false);
    expect(
      isSnapshotOlderThanLocalUser([assistantMsg("a1", "r", NOW - PENDING_WINDOW_SKEW_MS - 30_000)], local),
    ).toBe(true);
  });

  it("aucune bulle user locale ou aucune date → pas de bascule (comportement inchangé)", () => {
    expect(isSnapshotOlderThanLocalUser([assistantMsg("a1", "r", NOW)], [assistantMsg("a2", "x", NOW)])).toBe(false);
    expect(isSnapshotOlderThanLocalUser([], [userMsg("opti", "x", NOW)])).toBe(false);
  });

  it("fusion : la bulle en vol est CONSERVÉE, en fin de fil, sans doublon", () => {
    const local = [userMsg("u-old", "question précédente", NOW - 900_000), userMsg("opti", "ma question", NOW)];
    const snapshot = [userMsg("h1", "question précédente", NOW - 899_000), assistantMsg("a1", "réponse", NOW - 880_000)];
    const merged = mergeSnapshotWithLocalInFlight(snapshot, local);
    expect(merged.map((m) => m.id)).toEqual(["h1", "a1", "opti"]);
  });

  it("fusion : aucun doublon quand la version commitée est déjà dans l'instantané", () => {
    const local = [userMsg("opti", "ma question", NOW)];
    // Copie commitée du MÊME message (id backend ≠ id optimiste), horloge décalée.
    const snapshot = [userMsg("h1", "ma question", NOW - 1_000), assistantMsg("a1", "réponse", NOW - 900)];
    const merged = mergeSnapshotWithLocalInFlight(snapshot, local);
    expect(merged.map((m) => m.id)).toEqual(["h1", "a1"]);
  });

  it("fusion : ne ressuscite PAS une copie locale antérieure à l'instantané", () => {
    const local = [userMsg("stale", "vieux", NOW - 600_000), userMsg("opti", "ma question", NOW)];
    const snapshot = [userMsg("h1", "récent", NOW - 5_000), assistantMsg("a1", "réponse", NOW - 4_000)];
    const merged = mergeSnapshotWithLocalInFlight(snapshot, local);
    expect(merged.map((m) => m.id)).toEqual(["h1", "a1", "opti"]);
  });

  it("fusion : un nouvel envoi du même texte (re-send) est conservé", () => {
    const local = [userMsg("opti", "même question", NOW)];
    const snapshot = [userMsg("h1", "même question", NOW - 600_000), assistantMsg("a1", "réponse", NOW - 590_000)];
    const merged = mergeSnapshotWithLocalInFlight(snapshot, local);
    expect(merged.map((m) => m.id)).toEqual(["h1", "a1", "opti"]);
  });
});

// ── Tests unitaires : filet « dernier message user en vol » ──────────────
// La borne « backend déjà plus récent » (historyCeilTs) ne doit jamais jeter le
// DERNIER message user local non confirmé s'il est FRAIS (horloge client : seul
// le temps écoulé compte, donc insensible au skew) : seule une confirmation de
// contenu peut le clore. Cas visé : client en retard de plus que la marge de
// skew — le message vient de partir mais paraît « ancien » face aux horodatages
// serveur.
describe("findPendingUserMessages — dernier message user en vol jamais jeté à tort", () => {
  const NOW = 4_000_000;
  // Horodatages de l'historique = horloge SERVEUR, en avance de 200 s sur celle
  // du client (skew > PENDING_WINDOW_SKEW_MS).
  const CLOCK_SKEW = 200_000;
  function userMsg(id: string, content: string, timestamp: number): DisplayMessage {
    return { id, role: "user", content, thinking: "", toolCalls: [], timestamp };
  }

  it("conserve le DERNIER message en vol, plus vieux que la borne (horloge client en retard)", () => {
    const local = [userMsg("opti", "ma question", NOW - 2_000)];
    const history = [
      userMsg("h1", "vieux", NOW - 900_000 + CLOCK_SKEW),
      userMsg("h2", "une autre question", NOW - 5_000 + CLOCK_SKEW),
    ];
    // La borne est bien dépassée (message en vol « plus vieux » que le backend).
    expect(Math.max(...history.map((m) => m.timestamp as number)) - PENDING_WINDOW_SKEW_MS).toBeGreaterThan(
      NOW - 2_000,
    );
    const missing = findPendingUserMessages(local, history, NOW);
    expect(missing.map((m) => m.id)).toEqual(["opti"]);
  });

  it("mais un message PÉRIMÉ (au-delà de la fraîcheur) reste écarté (bug « ancien message en queue »)", () => {
    const stale = userMsg("stale", "vieux", NOW - PENDING_LAST_USER_KEEP_MS - 300_000);
    const history = [userMsg("h1", "récent", NOW - 5_000), userMsg("h2", "plus récent", NOW - 1_000)];
    expect(findPendingUserMessages([stale], history, NOW)).toHaveLength(0);
  });

  it("seul le DERNIER bénéficie du filet : une copie antérieure reste écartée", () => {
    const older = userMsg("older", "question A", NOW - 3_000);
    const last = userMsg("last", "question B", NOW - 1_000);
    const history = [
      userMsg("h1", "vieux", NOW - 900_000 + CLOCK_SKEW),
      userMsg("h2", "une autre question", NOW - 5_000 + CLOCK_SKEW),
    ];
    const missing = findPendingUserMessages([older, last], history, NOW);
    expect(missing.map((m) => m.id)).toEqual(["last"]);
  });

  it("la confirmation explicite (contenu identique au dernier user de l'historique) le clôt", () => {
    const local = [userMsg("opti", "ma question", NOW - 2_000)];
    const history = [
      userMsg("h1", "vieux", NOW - 900_000 + CLOCK_SKEW),
      userMsg("h2", "ma question", NOW - 5_000 + CLOCK_SKEW),
    ];
    expect(findPendingUserMessages(local, history, NOW)).toHaveLength(0);
  });
});

// ── LOT 2 : confirmation EXACTE par clientMsgId ─────────────────────────────
// Le frontend joint un `clientMsgId` unique à chaque envoi ; le backend le
// renvoie dans pi_history sur le message user correspondant. Dès que les DEUX
// côtés portent un identifiant, la comparaison est une égalité stricte : plus
// de fenêtre de temps (5 s) ni de comparaison de contenu.
describe("LOT 2 — identité exacte par clientMsgId", () => {
  const NOW = 2_000_000;

  function msg(
    id: string,
    content: string,
    timestamp: number,
    clientMsgId?: string,
  ): DisplayMessage {
    const m: DisplayMessage = { id, role: "user", content, thinking: "", toolCalls: [], timestamp };
    if (clientMsgId) m.clientMsgId = clientMsgId;
    return m;
  }

  it("FAILLE DE LA FENÊTRE DE 5 s CORRIGÉE : deux envois identiques à 1 s, ids différents ⇒ deux messages", () => {
    const first = msg("c-uuid-1", "même question", NOW, "uuid-1");
    const second = msg("c-uuid-2", "même question", NOW + 1_000, "uuid-2");

    // L'heuristique d'avant (contenu + horodatage proches) les confondait.
    expect(isSameMessage(first, second)).toBe(false);
    // Les deux bulles restent affichées (aucune n'est « déjà présente »).
    expect(appendMessageDedup([first], second)).toEqual([first, second]);
    // Et l'historique qui contient la PREMIÈRE ne confirme pas la seconde.
    const history = [msg("h1", "même question", NOW + 300, "uuid-1")];
    const pending = findPendingUserMessages([second], history, NOW + 4_000);
    expect(pending.map((m) => m.clientMsgId)).toEqual(["uuid-2"]);
  });

  it("pi_history portant le MÊME clientMsgId ⇒ pas de doublon (bulle optimiste remplacée)", () => {
    const optimistic = msg("uuid-1", "ma question", NOW, "uuid-1");
    // Copie commitée : id d'ENTRÉE de session + même identifiant client.
    const committed = msg("e42", "ma question", NOW + 700, "uuid-1");
    expect(isSameMessage(optimistic, committed)).toBe(true);
    // Fusion : une seule occurrence, et c'est la version COMMITÉE (id backend).
    const merged = mergeHistoryWithPending([committed], [optimistic]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("e42");
    // Rien à ré-attacher : la confirmation est exacte.
    expect(findPendingUserMessages([optimistic], [committed], NOW + 2_000)).toHaveLength(0);
  });

  it("même identifiant ⇒ même message même si le contenu diffère (refs d'attachement, édition du texte)", () => {
    const optimistic = msg("uuid-9", "📎 image.png", NOW, "uuid-9");
    const committed = msg("e7", "🖼️ **image.png** (id: abc)\n\nregarde", NOW + 800, "uuid-9");
    expect(isSameMessage(optimistic, committed)).toBe(true);
  });

  it("RÉTROCOMPATIBILITÉ : messages historiques SANS identifiant ⇒ heuristique du lot 1", () => {
    // Aucun des deux côtés n'a de clientMsgId : ancien comportement intact.
    const optimistic = msg("opti-1", "ma question", NOW);
    const committed = msg("h2", "ma question", NOW + 400);
    expect(isSameMessage(optimistic, committed)).toBe(true);
    // Deux contenus identiques à 1 s SANS identifiant restent confondus par
    // l'heuristique : c'est le repli assumé pour l'historique ancien.
    const other = msg("opti-2", "ma question", NOW + 1_000);
    expect(isSameMessage(optimistic, other)).toBe(true);
  });

  it("un seul côté avec identifiant ⇒ repli heuristique (aucune régression)", () => {
    const optimistic = msg("uuid-5", "ma question", NOW, "uuid-5");
    const legacy = msg("h8", "ma question", NOW + 500);
    // L'historique ancien n'a pas d'id client : on garde la comparaison de contenu.
    expect(isSameMessage(optimistic, legacy)).toBe(true);
    // Message d'historique différent : pas de confirmation.
    const legacyOther = msg("h9", "autre chose", NOW + 500);
    expect(isSameMessage(optimistic, legacyOther)).toBe(false);
  });

  it("le filet « dernier message en vol » du lot 1 reste appliqué aux messages identifiés", () => {
    // Candidat identifié mais PLUS ANCIEN que la borne de l'historique : la
    // règle de péremption (lot 1) continue de s'appliquer — aucune résurrection
    // d'un message sorti de la fenêtre.
    const stale = msg("uuid-old", "vieille question", NOW - 10 * PENDING_LAST_USER_KEEP_MS, "uuid-old");
    const history = [msg("h1", "récente", NOW - 60_000)];
    expect(findPendingUserMessages([stale], history, NOW)).toHaveLength(0);
    // …mais un message RÉCENT identifié et absent de l'historique est préservé.
    const fresh = msg("uuid-new", "nouvelle question", NOW - 2_000, "uuid-new");
    expect(findPendingUserMessages([fresh], history, NOW)).toHaveLength(1);
  });
});
