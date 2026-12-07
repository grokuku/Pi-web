// @vitest-environment jsdom
// ── Tests d'intégration LOT 2 : identifiant CLIENT de message ──────────────
// Chaque envoi porte un `clientMsgId` unique (généré dans `handleSend`) :
//  - il part dans `pi_prompt` / `pi_steer` (le backend l'associe à l'entrée de
//    session et le renvoie dans `pi_history`) ;
//  - il est l'`id` de la bulle optimiste ;
//  - il rend la confirmation EXACTE : deux envois de même texte rapprochés
//    restent deux messages (faille de la fenêtre de 5 s), et la copie commitée
//    remplace la bulle optimiste sans doublon.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const storeProbe = vi.hoisted(() => ({
  enabled: true,
  writes: [] as { pid: string; messages: any[] }[],
}));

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
          if (!storeProbe.enabled) return;
          storeProbe.writes.push({ pid, messages });
          return api.saveMessagesFor(messages, pid);
        },
      };
    },
  };
});

import { I18nProvider } from "../../i18n";
import { ChatView } from "./ChatView";

const handlers = new Map<string, (msg: any) => void>();
const on = vi.fn((type: string, cb: (msg: any) => void) => {
  handlers.set(type, cb);
  return () => { handlers.delete(type); };
});

const project = {
  id: "p1",
  name: "Project",
  cwd: "/projects/p1",
  storage: "local" as const,
  versioning: "git" as const,
  git: { remote: "", branch: "main", provider: "github" as const, lastSync: null },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const sendMock = vi.fn((_msg: any) => true);

function renderChat(isStreaming = false) {
  return render(
    <I18nProvider>
      <ChatView
        send={sendMock}
        on={on}
        activeProject={project}
        isStreaming={isStreaming}
        session={{}}
        projectId="p1"
        connected={true}
        pendingMessages={0}
      />
    </I18nProvider>,
  );
}

async function typeAndSend(text: string) {
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: text } });
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter" });
  });
}

async function receiveHistory(messages: any[], extra: Record<string, any> = {}) {
  await act(async () => {
    handlers.get("pi_history")?.({ projectId: "p1", messages, ...extra });
  });
}

/** Dernier envoi WS (pi_prompt ou pi_steer). */
function lastSent() {
  return sendMock.mock.calls[sendMock.mock.calls.length - 1][0];
}

/** Messages user d'un contenu donné, dans le dernier état écrit dans le store. */
function storedUserMessages(content?: string): any[] {
  const last = storeProbe.writes[storeProbe.writes.length - 1];
  return (last?.messages || []).filter(
    (m) => m.role === "user" && (content === undefined || m.content === content),
  );
}

function historyUser(id: string, content: string, timestamp: number, clientMsgId?: string) {
  const m: any = { id, role: "user", content, timestamp };
  if (clientMsgId) m.clientMsgId = clientMsgId;
  return m;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("pi-web-language", "en");
  storeProbe.enabled = true;
  storeProbe.writes = [];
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

describe("LOT 2 — clientMsgId émis à l'envoi", () => {
  it("pi_prompt porte un clientMsgId unique, qui est aussi l'id de la bulle optimiste", async () => {
    renderChat();
    await typeAndSend("ma question");

    const sent = lastSent();
    expect(sent.type).toBe("pi_prompt");
    expect(typeof sent.clientMsgId).toBe("string");
    expect(sent.clientMsgId.length).toBeGreaterThan(8);
    // Le contenu du message reste INTACT : l'identifiant voyage dans un champ
    // dédié, jamais dans le texte lu par le modèle.
    expect(sent.message).toBe("ma question");

    const [bubble] = storedUserMessages();
    expect(bubble.id).toBe(sent.clientMsgId);
    expect(bubble.clientMsgId).toBe(sent.clientMsgId);
    expect(screen.getByText("ma question")).toBeTruthy();
  });

  it("deux envois ⇒ deux identifiants DIFFÉRENTS ; pi_steer en porte un aussi", async () => {
    renderChat();
    await typeAndSend("premier");
    const first = lastSent().clientMsgId;
    await typeAndSend("second");
    const secondMsg = lastSent();
    expect(secondMsg.type).toBe("pi_prompt");
    expect(secondMsg.clientMsgId).not.toBe(first);

    cleanup();
    handlers.clear();
    storeProbe.writes = [];
    sendMock.mockClear();
    renderChat(true); // streaming → pi_steer
    await typeAndSend("pendant le stream");
    const steer = lastSent();
    expect(steer.type).toBe("pi_steer");
    expect(typeof steer.clientMsgId).toBe("string");
  });

  it("FAILLE DES 5 s : deux envois de MÊME texte rapprochés restent DEUX bulles", async () => {
    renderChat();
    await typeAndSend("même question");
    const firstId = lastSent().clientMsgId;
    await typeAndSend("même question");
    const secondId = lastSent().clientMsgId;
    expect(secondId).not.toBe(firstId);

    // Les deux bulles sont affichées (ids client distincts).
    expect(screen.getAllByText("même question")).toHaveLength(2);

    // pi_history ne contient QUE la première (la seconde est encore en vol) :
    // la seconde ne doit PAS être confondue avec la première.
    await receiveHistory([historyUser("h1", "même question", Date.now() - 1_000, firstId)]);
    const shown = screen.getAllByText("même question");
    expect(shown).toHaveLength(2);
    const stored = storedUserMessages("même question");
    expect(stored).toHaveLength(2);
    // La première est la version COMMITÉE (id d'entrée), la seconde reste la
    // bulle optimiste (id client) : aucune n'a été absorbée par l'autre.
    expect(stored.map((m) => m.clientMsgId).sort()).toEqual([firstId, secondId].sort());
    expect(stored.some((m) => m.id === "h1" && m.clientMsgId === firstId)).toBe(true);
    expect(stored.some((m) => m.id === secondId && m.clientMsgId === secondId)).toBe(true);
  });
});

describe("LOT 2 — confirmation exacte via pi_history", () => {
  it("l'historique renvoie le MÊME clientMsgId ⇒ la bulle optimiste est remplacée (une seule occurrence)", async () => {
    renderChat();
    await typeAndSend("ma question");
    const clientMsgId = lastSent().clientMsgId;

    const now = Date.now();
    await receiveHistory([
      historyUser("h0", "question précédente", now - 60_000),
      // Copie commitée : id d'ENTRÉE de session + le clientMsgId renvoyé.
      historyUser("e42", "ma question", now + 400, clientMsgId),
    ]);

    expect(screen.getAllByText("ma question")).toHaveLength(1);
    const stored = storedUserMessages("ma question");
    expect(stored).toHaveLength(1);
    // La version affichée est la COMMITÉE (id backend) : l'identifiant client
    // reste porté pour la dédup.
    expect(stored[0].id).toBe("e42");
    expect(stored[0].clientMsgId).toBe(clientMsgId);
  });

  it("RÉTROCOMPATIBILITÉ : pi_history SANS clientMsgId (message historique) ⇒ repli du lot 1", async () => {
    renderChat();
    await typeAndSend("ma question");
    const clientMsgId = lastSent().clientMsgId;

    const now = Date.now();
    // Aucun clientMsgId dans l'historique (message antérieur au lot 2) : la
    // dédup retombe sur contenu + horodatage — la bulle n'est pas dupliquée.
    await receiveHistory([
      historyUser("h1", "question précédente", now - 60_000),
      historyUser("h2", "ma question", now + 500),
    ]);

    expect(screen.getAllByText("ma question")).toHaveLength(1);
    // Le message affiché est celui de l'historique, sans identifiant client.
    const stored = storedUserMessages("ma question");
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe("h2");
    expect(stored[0].clientMsgId).toBeUndefined();
    // L'identifiant local n'a servi à rien : aucun état intermédiaire bizarre.
    expect(clientMsgId).toBeTruthy();
  });
});
