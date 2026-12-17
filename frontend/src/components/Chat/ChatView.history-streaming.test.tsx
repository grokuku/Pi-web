// @vitest-environment jsdom
// ── Tests d'intégration : correctif « trou d'historique » (2026-12-17) ──────
// Bug : le gestionnaire `pi_history` de ChatView n'appliquait l'historique reçu
// QUE s'il était strictement plus long que la liste locale dès qu'un message
// local portait `_streaming`, et `return`ait sinon — resynchronisation jetée EN
// SILENCE. Un `_streaming` orphelin (`message_end` manqué pendant une coupure
// WS) + une liste locale ≥ à la fenêtre serveur (HISTORY_PAGE_SIZE = 300) ⇒
// plus aucune resync appliquée ⇒ fil figé (07:10 → 18:50 côté utilisateur).
//
// Ces tests passent par le composant réel (événements `pi_event` pour créer un
// vrai message `_streaming`, `pi_history` pour la resync) : aucune logique
// n'est remplacée.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

/** Réception d'un `pi_history` (état backend complet ou fenêtre). */
async function receiveHistory(messages: any[], extra: Record<string, any> = {}) {
  await act(async () => {
    handlers.get("pi_history")?.({ projectId: "p1", messages, ...extra });
  });
}

/** Événement `pi_event` (chemin réel de création du message `_streaming`). */
async function receivePiEvent(event: any) {
  await act(async () => {
    handlers.get("pi_event")?.({ projectId: "p1", event });
  });
}

/** Le contenu d'un message en streaming est affiché via une valeur throttlée
 * (45 ms, cf. useThrottledValue) : laisser passer le délai avant de lire le DOM. */
async function flushThrottle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 90));
  });
}

/** Démarre un message assistant EN COURS de streaming (timestamp = Date.now()). */
async function startStreaming(id: string, firstDelta: string) {
  await receivePiEvent({ type: "message_start", message: { id, role: "assistant" } });
  if (firstDelta) {
    await receivePiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: firstDelta },
    });
  }
}

function historyUser(id: string, content: string, timestamp: number) {
  return { id, role: "user", content, timestamp };
}
function historyAssistant(id: string, text: string, timestamp: number) {
  return { id, role: "assistant", content: [{ type: "text", text }], timestamp };
}

let realNow = 0;
let currentNow = 0;
/** Fixe l'horloge lue par `Date.now()` (message_start, etc.). */
function setNow(ms: number) {
  currentNow = ms;
}

beforeEach(() => {
  realNow = Date.now();
  currentNow = realNow;
  vi.spyOn(Date, "now").mockImplementation(() => currentNow);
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

describe("ChatView — un message local _streaming ne fait plus jeter la resynchronisation", () => {
  it("LE BUG : _streaming local + snapshot de MÊME taille ⇒ l'historique est APPLIQUÉ (plus de `return` muet)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderChat();

    // 1. État local : 3 messages (instantané du matin) + un assistant resté
    //    `_streaming` (message_end manqué pendant une coupure WS — démarré il y
    //    a 8 h).
    setNow(realNow - 8 * 3_600_000);
    await receiveHistory([
      historyUser("h1", "question du matin", realNow - 9 * 3_600_000),
      historyAssistant("a1", "réponse du matin", realNow - 8.9 * 3_600_000),
      historyUser("h2", "relance du matin", realNow - 8.5 * 3_600_000),
    ]);
    // (le message_start crée le message `_streaming` avec l'horodatage courant)
    await startStreaming("live-1", "réponse partielle");
    await flushThrottle();
    expect(document.querySelector(".cursor-blink")).toBeTruthy();

    // 2. Resync backend : snapshot de MÊME taille que le nombre de messages
    //    non-streaming locaux (3) → l'ancienne condition `display.length >
    //    nonStreamingCount` était FAUSSE et le handler faisait `return` en
    //    silence (le fil restait figé sur le matin).
    setNow(realNow);
    await receiveHistory([
      historyUser("n1", "question du soir", realNow - 4_000),
      historyAssistant("a2", "réponse partielle du soir", realNow - 3_000),
      historyUser("n2", "dernière question", realNow - 2_000),
    ]);

    // L'historique EST appliqué : les messages du snapshot sont affichés et
    // ceux du matin ont disparu du fil (remplacés par la vérité backend).
    expect(screen.getByText("question du soir")).toBeTruthy();
    expect(screen.getByText("dernière question")).toBeTruthy();
    expect(screen.queryByText("question du matin")).toBeNull();

    // Le `_streaming` périmé a été écarté (son contenu « réponse partielle »
    // est déjà commité dans le snapshot : dédup) — plus de curseur clignotant.
    expect(document.querySelector(".cursor-blink")).toBeNull();

    // Et la décision est TRACÉE (plus d'ignoré silencieux).
    const logs = warn.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.includes("[history] resync p1") && l.includes("1 message(s) _streaming"))).toBe(true);
  });

  it("_streaming RÉCENT (vrai stream en cours) ⇒ conservé et ré-attaché, pas effacé par un snapshot plus ancien", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    renderChat();

    await receiveHistory([
      historyUser("h1", "question précédente", realNow - 600_000),
      historyAssistant("a1", "réponse précédente", realNow - 590_000),
    ]);
    // Vrai stream : démarré maintenant.
    await startStreaming("live-1", "en cours");
    await flushThrottle();
    expect(screen.getByText("en cours")).toBeTruthy();

    // Snapshot construit AVANT le commit (et plus court/égal) : il ne contient
    // pas le message en cours → celui-ci doit survivre, à la fin du fil.
    await receiveHistory([
      historyUser("h1", "question précédente", realNow - 600_000),
      historyAssistant("a1", "réponse précédente", realNow - 590_000),
    ]);

    expect(screen.getByText("en cours")).toBeTruthy();
    expect(screen.queryByText("question précédente")).toBeTruthy();
    // Le curseur de streaming est toujours là (le message n'a pas été clos).
    expect(document.querySelector(".cursor-blink")).toBeTruthy();

    // Preuve du ré-attachement : le delta suivant ATTERRIT sur le message
    // (l'`assistantId` a été restauré par la resync).
    await receivePiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: " puis la suite" },
    });
    await flushThrottle();
    expect(screen.getByText("en cours puis la suite")).toBeTruthy();
  });

  it("_streaming PÉRIMÉ (> 5 min) ⇒ clos et replacé à sa date, la resync passe", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderChat();

    await receiveHistory([
      historyUser("h1", "question", realNow - 700_000),
      historyAssistant("a1", "réponse précédente", realNow - 690_000),
    ]);
    // Message resté `_streaming` depuis 10 min, contenu JAMAIS commité.
    setNow(realNow - 600_000);
    await startStreaming("live-1", "partiel jamais commité");
    await flushThrottle();
    expect(document.querySelector(".cursor-blink")).toBeTruthy();

    // Snapshot : même liste que l'affiché, sans message plus récent que le
    // `_streaming` → seul le critère d'ÂGE (> 5 min) le déclare périmé.
    setNow(realNow);
    await receiveHistory(
      [
        historyUser("h1", "question", realNow - 700_000),
        historyAssistant("a1", "réponse précédente", realNow - 690_000),
        historyUser("h2", "question du soir", realNow - 1_000),
      ],
      { from: 10, total: 20, hasMore: true },
    );

    // La resync est appliquée (le message du soir est là) et le `_streaming`
    // périmé est CLOS : plus de curseur clignotant, texte conservé une fois.
    expect(screen.getByText("question du soir")).toBeTruthy();
    expect(document.querySelector(".cursor-blink")).toBeNull();
    expect(screen.getAllByText("partiel jamais commité")).toHaveLength(1);

    const logs = warn.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.includes("1 clos (périmé, non commité)"))).toBe(true);

    // (C) Historique FENÊTRÉ (from > 0 + hasMore) ⇒ le bouton « charger les
    // antérieurs » est visible (le curseur serveur a bien été mémorisé par la
    // resync, qui n'est plus jetée).
    expect(screen.getByText(/Load \d+ earlier message/)).toBeTruthy();
  });

  it("cas nominal (aucun _streaming) ⇒ la resync remplace le fil comme avant", async () => {
    renderChat();
    // Horodatages > PENDING_LAST_USER_KEEP_MS (120 s) : hors de la fenêtre
    // « message utilisateur en vol », donc remplacement pur (cas courant).
    await receiveHistory([
      historyUser("h1", "ancienne question", realNow - 600_000),
      historyAssistant("a1", "ancienne réponse", realNow - 590_000),
    ]);
    await receiveHistory([
      historyUser("h2", "nouvelle question", realNow - 400_000),
      historyAssistant("a2", "nouvelle réponse", realNow - 390_000),
    ]);
    expect(screen.getByText("nouvelle question")).toBeTruthy();
    expect(screen.getByText("nouvelle réponse")).toBeTruthy();
    expect(screen.queryByText("ancienne question")).toBeNull();
  });

  it("message utilisateur EN ATTENTE (clientMsgId / PENDING_LAST_USER_KEEP_MS) ⇒ toujours préservé, même avec un _streaming local", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    renderChat();

    // Envoi optimiste (bulle immédiate) puis démarrage du stream.
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "ma question" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    await startStreaming("live-1", "réflexion");
    expect(screen.getByText("ma question")).toBeTruthy();

    // Snapshot construit AVANT le commit du message : plus ancien que la bulle.
    await receiveHistory([
      historyUser("h0", "question précédente", realNow - 600_000),
      historyAssistant("a0", "réponse précédente", realNow - 590_000),
    ]);

    // La bulle en vol n'est pas effacée et n'est pas dupliquée.
    expect(screen.getAllByText("ma question")).toHaveLength(1);
    expect(screen.getByText("réponse précédente")).toBeTruthy();
  });
});
