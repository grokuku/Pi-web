// @vitest-environment jsdom
// ── Tests d'intégration : le trou « fenêtre d'affichage » entre projets ─────
// Audit du 2026-12-30 (signalement 15:47 : une question « FastLED est bien
// optimisé ? » + son ⚡STREAMING affichés dans un AUTRE projet).
// Cause retenue : `currentProjectIdRef` est posé PENDANT le render, mais le
// contenu du fil (`messages` / `messagesRef`) n'était échangé que dans un
// `useEffect` — donc APRÈS le paint, dans une tâche ultérieure. Entre le commit
// qui affiche le projet B et cet effet, il existait une fenêtre où :
//   - `currentProjectIdRef.current === "pB"` (le projet affiché ET la cible de
//     routage),
//   - mais `messagesRef.current` portait encore le fil de A.
// Un `pi_history(B)` (ou un `pi_event(B)`) reçu dans cette fenêtre prenait donc
// `existing = messagesRef.current` = le fil de A, y ré-attachait la bulle en
// vol + le `_streaming` de A, puis l'écrivait dans le store ET le cache de B
// (`saveMessagesFor(finalMerged, "pB")`) : poison durable.
//
// Correctifs couverts ici :
//   ① la bascule de fil et le miroir `messagesRef` sont des `useLayoutEffect`
//     (phase de COMMIT → aucune tâche, donc aucune frame WS, ne peut
//     s'intercaler) ;
//   ② `messagesOwnerRef` dit à quel projet appartient le contenu du slot ; les
//     handlers ne lisent l'état vivant que si `owner === pid`, sinon ils
//     repartent du store du bon projet (`liveThreadFor`) ;
//   ③ un `_streaming` d'un autre projet n'est jamais ré-attaché (il n'est
//     candidat que s'il vient du fil du projet visé) ;
//   ④ `confirmNewChat` est refermé au changement de projet.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { flushSync } from "react-dom";

// Sonde du store `useChatHistory` (enveloppe de l'implémentation réelle :
// aucune logique n'est remplacée) — on veut voir CE QUI EST ÉCRIT et SOUS QUELLE
// CLÉ DE PROJET, seule façon d'observer le poison durable.
const storeProbe = vi.hoisted(() => ({ writes: [] as { pid: string; messages: any[] }[] }));

vi.mock("../../hooks/useChatHistory", async () => {
  const actual = await vi.importActual<typeof import("../../hooks/useChatHistory")>(
    "../../hooks/useChatHistory",
  );
  return {
    ...actual,
    useChatHistory: (projectId: string) => {
      const api = actual.useChatHistory(projectId);
      return {
        ...api,
        saveMessagesFor: (messages: any[], pid: string) => {
          storeProbe.writes.push({ pid, messages });
          return api.saveMessagesFor(messages, pid);
        },
      };
    },
  };
});

import { I18nProvider } from "../../i18n";
import { ChatView, liveThreadFor } from "./ChatView";
import { resetChatCacheStore } from "../../utils/chat-local-cache";

const handlers = new Map<string, (msg: any) => void>();
const on = vi.fn((type: string, cb: (msg: any) => void) => {
  handlers.set(type, cb);
  return () => {
    if (handlers.get(type) === cb) handlers.delete(type);
  };
});

const sendMock = vi.fn((_msg: any) => true);

function makeProject(id: string) {
  return {
    id,
    name: `Project ${id}`,
    cwd: `/projects/${id}`,
    storage: "local" as const,
    versioning: "git" as const,
    git: { remote: "", branch: "main", provider: "github" as const, lastSync: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

// ── Harnais : le projet affiché est un état local, pour pouvoir le changer
//    AVEC `flushSync` (commit synchrone, effets passifs NON encore joués).
let setProjectIdExternally: ((pid: string) => void) | null = null;

function Harness({ initialPid }: { initialPid: string }) {
  const [pid, setPid] = useState(initialPid);
  setProjectIdExternally = setPid;
  return (
    <I18nProvider>
      <ChatView
        send={sendMock}
        on={on}
        activeProject={makeProject(pid)}
        isStreaming={false}
        session={{}}
        projectId={pid}
        connected={true}
        pendingMessages={0}
      />
    </I18nProvider>
  );
}

/**
 * Bascule de projet dans LA FENÊTRE : le commit a lieu (render + effets de
 * layout), mais les `useEffect` passifs ne sont pas encore exécutés — aucune
 * tâche n'a été laissée passer. C'est exactement l'instant où arrivait la frame
 * WebSocket qui empoisonnait le projet d'arrivée.
 */
function switchToInWindow(pid: string) {
  flushSync(() => setProjectIdExternally?.(pid));
}

/** Laisse passer les tâches en attente (effets passifs, microtâches, cache). */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** Le contenu streaming est affiché via une valeur throttlée (45 ms). */
async function flushThrottle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 90));
  });
}

/** Saisit le texte puis valide (Entrée) : chemin réel de `handleSend`. */
async function typeAndSend(text: string) {
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: text } });
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter" });
  });
}

/** Démarre un message assistant EN COURS de streaming dans le projet affiché. */
async function startStreaming(id: string, firstDelta: string) {
  await act(async () => {
    handlers.get("pi_event")?.({ projectId: currentPid(), event: { type: "message_start", message: { id, role: "assistant" } } });
  });
  if (firstDelta) {
    await act(async () => {
      handlers.get("pi_event")?.({
        projectId: currentPid(),
        event: { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: firstDelta } },
      });
    });
  }
}

let displayedPid = "pA";
function currentPid() {
  return displayedPid;
}

function historyUser(id: string, content: string, timestamp: number) {
  return { id, role: "user", content, timestamp };
}
function historyAssistant(id: string, text: string, timestamp: number) {
  return { id, role: "assistant", content: [{ type: "text", text }], timestamp };
}

/** Écritures du store pour un projet donné. */
function storeWritesFor(pid: string) {
  return storeProbe.writes.filter((w) => w.pid === pid);
}
/** Le contenu écrit dans le store de `pid` contient-il ce texte ? */
function storeForProjectContains(pid: string, text: string) {
  return storeWritesFor(pid).some((w) => w.messages.some((m: any) => String(m.content ?? "").includes(text)));
}

beforeEach(() => {
  displayedPid = "pA";
  setProjectIdExternally = null;
  storeProbe.writes = [];
  resetChatCacheStore();
  localStorage.clear();
  localStorage.setItem("pi-web-language", "en");
  sendMock.mockClear();
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  handlers.clear();
  on.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("ChatView — la bascule du fil est SYNCHRONE (aucune fenêtre inter-projets)", () => {
  it("① bulle en vol de A + pi_history(B) reçu DANS LA FENÊTRE ⇒ le fil de B reste propre", async () => {
    render(<Harness initialPid="pA" />);
    // A : une question envoyée (bulle optimiste en vol, conservée 5 min).
    await typeAndSend("question de A");
    expect(screen.getByText("question de A")).toBeTruthy();

    // Bascule vers B, puis la réponse `pi_history(B)` tombe DANS LA FENÊTRE
    // (avant le flush des effets passifs) — le scénario exact de l'incident.
    displayedPid = "pB";
    switchToInWindow("pB");
    handlers.get("pi_history")?.({
      projectId: "pB",
      messages: [
        historyUser("b1", "note de B", Date.now() - 60_000),
        historyAssistant("b2", "réponse de B", Date.now() - 50_000),
      ],
    });
    await settle();

    // Écran : le fil de B, et RIEN de A.
    expect(screen.getByText("note de B")).toBeTruthy();
    expect(screen.getByText("réponse de B")).toBeTruthy();
    expect(screen.queryByText("question de A")).toBeNull();

    // Store : aucune écriture sous la clé de B ne contient la question de A.
    expect(storeWritesFor("pB").length).toBeGreaterThan(0);
    expect(storeForProjectContains("pB", "question de A")).toBe(false);
  });

  it("①③ _streaming de A + pi_history(B) dans la fenêtre ⇒ le _streaming de A n'est PAS ré-attaché à B", async () => {
    render(<Harness initialPid="pA" />);
    await startStreaming("mA", "flux de A");
    await flushThrottle();
    expect(screen.getByText(/flux de A/)).toBeTruthy();

    displayedPid = "pB";
    switchToInWindow("pB");
    handlers.get("pi_history")?.({
      projectId: "pB",
      messages: [historyUser("b1", "note de B", Date.now() - 1_000)],
    });
    await settle();

    expect(screen.getByText("note de B")).toBeTruthy();
    expect(screen.queryByText(/flux de A/)).toBeNull();
    // Aucun message `_streaming` n'est écrit dans le store de B.
    const streamingInB = storeWritesFor("pB").some((w) => w.messages.some((m: any) => m._streaming));
    expect(streamingInB).toBe(false);
    expect(storeForProjectContains("pB", "flux de A")).toBe(false);
  });

  it("② pi_event(B) reçu DANS LA FENÊTRE ⇒ il s'applique au fil de B, pas à celui de A", async () => {
    render(<Harness initialPid="pA" />);
    await typeAndSend("question de A");

    displayedPid = "pB";
    switchToInWindow("pB");
    // Stream de B dans la fenêtre (start + delta + fin de message).
    handlers.get("pi_event")?.({ projectId: "pB", event: { type: "message_start", message: { id: "mB", role: "assistant" } } });
    handlers.get("pi_event")?.({ projectId: "pB", event: { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "réponse de B" } } });
    handlers.get("pi_event")?.({ projectId: "pB", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "réponse de B" }] } } });
    await settle();
    await flushThrottle();

    // Le fil de B contient SA réponse, et pas la question de A.
    expect(screen.queryByText("question de A")).toBeNull();
    expect(screen.getByText(/réponse de B/)).toBeTruthy();

    // Store : l'event de B (finalisation → saveMessagesFor) n'a rien écrit de A
    // sous la clé de B.
    expect(storeForProjectContains("pB", "question de A")).toBe(false);
  });

  it("④ la confirmation « /new » ne survit pas à un changement de projet", async () => {
    render(<Harness initialPid="pA" />);
    await typeAndSend("/new");
    expect(screen.getByText("NEW CONVERSATION")).toBeTruthy();

    displayedPid = "pB";
    switchToInWindow("pB");
    await settle();

    expect(screen.queryByText("NEW CONVERSATION")).toBeNull();
  });
});

describe("liveThreadFor — ② le contenu du slot n'est lu que s'il appartient au projet visé", () => {
  const msg = (content: string): any => ({ id: content, role: "user", content, thinking: "", toolCalls: [], timestamp: 1 });

  it("projet affiché ET propriétaire = pid ⇒ état vivant", () => {
    const live = [msg("fil de B")];
    expect(liveThreadFor("pB", "pB", live, "pB", [msg("store périmé")])).toBe(live);
  });

  it("FENÊTRE : projet affiché = pid mais le slot appartient à un AUTRE projet ⇒ store du bon projet", () => {
    // C'est l'état exact de la fenêtre d'un render : le projet affiché est B
    // (`currentProjectId = pB`) mais `messagesRef` porte encore le fil de A
    // (`owner = pA`). Lire A comme « état vivant de B » ré-attachait la bulle en
    // vol et le `_streaming` de A dans B.
    const live = [msg("question de A")];
    const store = [msg("note de B")];
    expect(liveThreadFor("pB", "pB", live, "pA", store)).toBe(store);
  });

  it("projet NON affiché ⇒ store du projet visé", () => {
    const live = [msg("fil de B")];
    const store = [msg("fil de A")];
    expect(liveThreadFor("pA", "pB", live, "pB", store)).toBe(store);
  });

  it("propriétaire inconnu (null) ⇒ jamais l'état vivant", () => {
    const live = [msg("fil affiché")];
    const store = [msg("store")];
    expect(liveThreadFor("pB", "pB", live, null, store)).toBe(store);
  });
});
