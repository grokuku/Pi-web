// @vitest-environment jsdom
// ── Tests d'intégration : étanchéité de l'écriture du fil au changement de projet ──
// Incident 2026-12-21 : 5 bulles utilisateur envoyées au projet LIÉ sont
// apparues dans le chat d'un projet NON lié (`inkling-test`), sans aucune
// réponse d'assistant entre elles.
//
// Mécanisme reproduit ici : le gestionnaire `pi_history` (et le debounce de
// 500 ms) travaille sur le projet AFFICHÉ. Un frame arrivé pour le projet A
// pendant / juste après un passage à B était traité avec le `projectId` de la
// fermeture de l'effet (encore A) → `setMessages(...)` peignait le fil de A
// dans la vue de B, et la sauvegarde différée de 500 ms recopiait ce fil de A
// dans le STORE et le CACHE de B (où plus rien ne l'effaçait, cf. correctif ②).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ChatView } from "./ChatView";
import { resetChatCacheStore } from "../../utils/chat-local-cache";

const handlers = new Map<string, (msg: any) => void>();
const on = vi.fn((type: string, cb: (msg: any) => void) => {
  handlers.set(type, cb);
  return () => { handlers.delete(type); };
});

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

function tree(projectId: string) {
  return (
    <I18nProvider>
      <ChatView
        send={vi.fn(() => true)}
        on={on}
        activeProject={makeProject(projectId)}
        isStreaming={false}
        session={{}}
        projectId={projectId}
        connected={true}
        pendingMessages={0}
      />
    </I18nProvider>
  );
}

/** 5 bulles utilisateur du projet A, telles que les 5 envois réels de l'incident. */
function fiveUserMessagesOfA() {
  const t0 = Date.now() - 60_000;
  return Array.from({ length: 5 }, (_, i) => ({
    id: `a-user-${i + 1}`,
    clientMsgId: `a-client-${i + 1}`,
    role: "user",
    content: `envoi réel au projet A #${i + 1}`,
    timestamp: t0 + i * 1_000,
  }));
}

function renderChat(projectId: string) {
  return render(tree(projectId));
}

function cachedRaw(projectId: string): string {
  return localStorage.getItem(`pi-web-chat-${projectId}`) ?? "";
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("pi-web-language", "en");
  resetChatCacheStore();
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

describe("① changement de projet — aucune écriture croisée du fil", () => {
  it("un frame pi_history du projet QUITTÉ (gestionnaire encore abonné) n'atteint ni l'écran ni le cache du projet affiché", async () => {
    const { rerender } = renderChat("pA");
    // Gestionnaire réellement abonné pour le projet A (fermeture sur pA).
    const staleHistoryHandler = handlers.get("pi_history");
    expect(staleHistoryHandler).toBeTruthy();

    // Bascule vers B : ChatView réabonne ses effets pour pB.
    await act(async () => {
      rerender(tree("pB"));
    });

    // Le frame de A arrive APRÈS le commit (course réelle : message WS délivré
    // avant le flush des effets) → c'est ENCORE le gestionnaire de A qui le traite.
    await act(async () => {
      staleHistoryHandler!({ projectId: "pA", messages: fiveUserMessagesOfA() });
    });

    // 1) L'écran de B ne montre AUCUNE bulle de A.
    expect(screen.queryByText("envoi réel au projet A #1")).toBeNull();
    expect(screen.queryByText("envoi réel au projet A #5")).toBeNull();

    // 2) La sauvegarde différée de 500 ms n'écrit pas le fil de A dans le cache de B.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(cachedRaw("pB")).not.toContain("envoi réel au projet A");
    // …et le fil de A n'est pas perdu : en revenant sur A, ses 5 messages sont là
    // (ils ont été écrits dans le store du projet A, pas dans celui de B).
    await act(async () => {
      rerender(tree("pA"));
    });
    expect(await screen.findByText("envoi réel au projet A #5")).toBeTruthy();
  });

  it("le debounce de 500 ms n'écrit jamais le fil d'un projet qu'on vient de quitter dans le cache du suivant", async () => {
    const { rerender } = renderChat("pA");
    // Fil de A affiché (resync pi_history pendant que A est affiché).
    await act(async () => {
      handlers.get("pi_history")?.({ projectId: "pA", messages: fiveUserMessagesOfA() });
    });
    expect(screen.getByText("envoi réel au projet A #5")).toBeTruthy();

    // Bascule vers B DANS la fenêtre de 500 ms.
    await act(async () => {
      rerender(tree("pB"));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });

    expect(cachedRaw("pB")).not.toContain("envoi réel au projet A");
    // Le fil de A reste sur A (cache du projet quitté écrit avant la bascule).
    expect(cachedRaw("pA")).toContain("envoi réel au projet A #5");
  });
});
