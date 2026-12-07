// @vitest-environment jsdom
// ── Tests d'intégration : le message utilisateur affiché survit à pi_history ─
// Défaut intermittent corrigé (lot 1) : le backend construit `pi_history` AVANT
// de committer le message qu'on vient d'envoyer (mesuré : `pi_prompt` à T,
// `pi_history` à T+2 ms, 14 messages) ; son application REMPLAÇAIT la liste
// affichée et effaçait la bulle optimiste (« le message part bien mais n'est
// pas affiché »).
//
// Ce fichier sonde le store `useChatHistory` (enveloppe de l'implémentation
// réelle : aucune logique n'est remplacée) pour vérifier deux propriétés
// internes invisibles à l'écran :
//  - le store est écrit DANS LE MÊME PASSAGE que l'affichage, donc AVANT le
//    debounce de 500 ms ;
//  - un instantané construit avant le commit ne remplace pas l'état vivant.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Sonde du store : `enabled=false` simule un store encore VIDE (état réel du
// store au moment où pi_history arrive, le debounce de 500 ms n'ayant pas
// encore tourné) sans rien changer au reste du hook.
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
          if (!storeProbe.enabled) return; // store laissé vide (état d'avant l'écriture)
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

/** Saisit le texte puis valide (Entrée) : chemin réel de `handleSend`. */
async function typeAndSend(text: string) {
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: text } });
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter" });
  });
}

/** Réception d'un `pi_history` (état backend complet ou fenêtre). */
async function receiveHistory(messages: any[], extra: Record<string, any> = {}) {
  await act(async () => {
    handlers.get("pi_history")?.({ projectId: "p1", messages, ...extra });
  });
}

/** Message d'historique BACKEND tel que sérialisé par buildFullUiHistory. */
function historyUser(id: string, content: string, timestamp: number) {
  return { id, role: "user", content, timestamp };
}
function historyAssistant(id: string, text: string, timestamp: number) {
  return { id, role: "assistant", content: [{ type: "text", text }], timestamp };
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

describe("ChatView — la bulle envoyée survit à un pi_history construit avant le commit", () => {
  it("LA COURSE : store encore vide + instantané SANS le message ⇒ la bulle est CONSERVÉE", async () => {
    renderChat();
    // État réel du store au moment de la réception : vide (debounce 500 ms non
    // écoulé). L'état VIVANT, lui, contient déjà la bulle.
    storeProbe.enabled = false;

    await typeAndSend("ma question");
    expect(screen.getByText("ma question")).toBeTruthy();

    // Instantané construit AVANT le commit : le fil s'arrête à la réponse
    // précédente (cas mesuré : 2 ms après le prompt).
    await receiveHistory([
      historyUser("h1", "question précédente", Date.now() - 900_000),
      historyAssistant("a1", "réponse précédente", Date.now() - 880_000),
    ]);

    // La bulle n'a PAS été effacée et l'instantané est bien appliqué.
    expect(screen.getByText("ma question")).toBeTruthy();
    expect(screen.getByText("réponse précédente")).toBeTruthy();
    expect(screen.getAllByText("ma question")).toHaveLength(1);
  });

  it("le store est écrit DANS LE MÊME PASSAGE que l'affichage (pas après le debounce de 500 ms)", async () => {
    renderChat();
    await typeAndSend("ma question");

    // Immédiatement après l'envoi : `saveMessagesFor` (seul écrivain sondé —
    // le debounce passe par `saveMessages`) a reçu la bulle.
    const immediate = storeProbe.writes.filter(
      (w) => w.pid === "p1" && w.messages.some((m) => m.content === "ma question"),
    );
    expect(immediate.length).toBeGreaterThan(0);
    expect(immediate[immediate.length - 1].messages.some((m) => m.role === "user" && m.content === "ma question")).toBe(true);
  });

  it("instantané PLUS ANCIEN qu'une bulle en vol ⇒ FUSION au lieu du remplacement", async () => {
    renderChat();
    await typeAndSend("ma question");

    // Instantané dont le dernier message précède la bulle en vol (backend
    // construit AVANT le commit) : il ne peut pas la contenir. La fusion la
    // conserve à sa place, en fin de fil, et n'ajoute aucun doublon.
    await receiveHistory([
      historyUser("h1", "question précédente", Date.now() - 600_000),
      historyAssistant("a1", "ancienne réponse", Date.now() - 590_000),
    ]);

    expect(screen.getByText("ancienne réponse")).toBeTruthy();
    expect(screen.getAllByText("ma question")).toHaveLength(1);
    // Ordre chronologique : l'ancienne question reste avant la nouvelle.
    const body = document.body.textContent || "";
    expect(body.indexOf("question précédente")).toBeLessThan(body.indexOf("ancienne réponse"));
    expect(body.indexOf("ancienne réponse")).toBeLessThan(body.indexOf("ma question"));
  });

  it("instantané PLUS ANCIEN + contenu identique déjà commité (re-send) ⇒ la nouvelle bulle reste affichée", async () => {
    // Cas où la dédup par contenu de `findPendingUserMessages` conclut à tort
    // « déjà commité » : la question est présente dans l'instantané, mais
    // vieille de 10 minutes — c'est un AUTRE envoi. Le filet « instantané plus
    // ancien » doit conserver la nouvelle bulle (et pas en double).
    renderChat();
    await typeAndSend("même question");
    await receiveHistory([
      historyUser("h1", "même question", Date.now() - 600_000),
      historyAssistant("a1", "ancienne réponse", Date.now() - 590_000),
    ]);

    // L'ancien envoi (dans l'instantané) + le nouveau (en vol) : deux bulles
    // distinctes, celle en vol en dernier.
    const bubbles = screen.getAllByText("même question");
    expect(bubbles).toHaveLength(2);
    expect(screen.getByText("ancienne réponse")).toBeTruthy();
  });

  it("pi_steer : un message envoyé pendant un stream est affiché (non-régression)", async () => {
    renderChat(true);
    await typeAndSend("précision pendant le stream");

    expect(sendMock).toHaveBeenCalled();
    expect(sendMock.mock.calls[sendMock.mock.calls.length - 1][0]).toMatchObject({
      type: "pi_steer",
      message: "précision pendant le stream",
    });
    expect(screen.getByText("précision pendant le stream")).toBeTruthy();
  });

  it("non-régression : un pi_history NORMAL (plus récent, contenant le message) remplace le fil sans doublon", async () => {
    renderChat();
    await typeAndSend("ma question");

    const now = Date.now();
    await receiveHistory([
      historyUser("h1", "question précédente", now - 60_000),
      historyAssistant("a1", "réponse précédente", now - 50_000),
      // Version COMMITÉE du message qui vient de partir (id backend ≠ id local).
      historyUser("h2", "ma question", now + 500),
      historyAssistant("a2", "réponse à ma question", now + 1_000),
    ]);

    // Le fil est remplacé par la vérité backend : un seul « ma question ».
    expect(screen.getByText("réponse à ma question")).toBeTruthy();
    expect(screen.getAllByText("ma question")).toHaveLength(1);
    expect(screen.queryByText("question précédente")).toBeTruthy();
  });
});
