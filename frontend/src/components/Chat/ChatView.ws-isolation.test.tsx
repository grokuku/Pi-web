// @vitest-environment jsdom
/**
 * Étanchéité inter-projets de l'abonnement WS (investigation 2026-12-23) :
 *   ① la socket se DÉSABONNE du projet quitté (elle restait abonnée à tous les
 *     projets visités — le backend gère pourtant `unsubscribe`) ;
 *   ② les handlers `pi_command_result` et `error` comparent au projet AFFICHÉ
 *     dans la ref synchrone (`currentProjectIdRef`), pas au `projectId` de la
 *     fermeture : un frame du projet quitté, traité par un handler encore
 *     enregistré pour lui, ne s'écrit pas dans le fil affiché.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ChatView } from "./ChatView";

// Tous les handlers enregistrés, par type (un effet ré-enregistre son handler à
// chaque changement de projet : on conserve les ANCIENS pour simuler un frame
// traité par une fermeture en retard d'un render).
const handlers = new Map<string, ((msg: any) => void)[]>();
const on = vi.fn((type: string, cb: (msg: any) => void) => {
  handlers.set(type, [...(handlers.get(type) ?? []), cb]);
  return () => {
    handlers.set(type, (handlers.get(type) ?? []).filter((h) => h !== cb));
  };
});

function staleHandler(type: string): (msg: any) => void {
  const list = handlers.get(type) ?? [];
  // Le PREMIER enregistré = celui du projet initial (p1).
  return list[0];
}

const send = vi.fn(() => true);

function project(id: string, name: string) {
  return {
    id,
    name,
    cwd: `/projects/${id}`,
    storage: "local" as const,
    versioning: "git" as const,
    git: { remote: "", branch: "main", provider: "github", lastSync: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function renderChat(projectId: string) {
  return render(
    <I18nProvider>
      <ChatView
        send={send}
        on={on}
        activeProject={project(projectId, `Project ${projectId}`) as any}
        isStreaming={false}
        session={{} as any}
        projectId={projectId}
        connected={true}
        pendingMessages={0}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en");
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
  send.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("① abonnement WS — désabonnement du projet quitté", () => {
  it("envoie `unsubscribe` du projet quitté, puis `subscribe` du nouveau", async () => {
    const view = renderChat("p1");
    expect(send).toHaveBeenCalledWith({ type: "subscribe", projectId: "p1" });

    send.mockClear();
    await act(async () => {
      view.rerender(
        <I18nProvider>
          <ChatView
            send={send}
            on={on}
            activeProject={project("p2", "Project p2") as any}
            isStreaming={false}
            session={{} as any}
            projectId="p2"
            connected={true}
            pendingMessages={0}
          />
        </I18nProvider>,
      );
    });

    const calls = send.mock.calls.map((c: any[]) => c[0]);
    const unsub = calls.findIndex((m: any) => m.type === "unsubscribe" && m.projectId === "p1");
    const sub = calls.findIndex((m: any) => m.type === "subscribe" && m.projectId === "p2");
    expect(unsub).toBeGreaterThanOrEqual(0);
    expect(sub).toBeGreaterThanOrEqual(0);
    // Le désabonnement du projet quitté précède l'abonnement au nouveau.
    expect(unsub).toBeLessThan(sub);
  });

  it("se désabonne aussi au démontage (aucun abonnement fantôme)", async () => {
    const view = renderChat("p1");
    send.mockClear();
    await act(async () => {
      view.unmount();
    });
    expect(send).toHaveBeenCalledWith({ type: "unsubscribe", projectId: "p1" });
  });
});

describe("② handlers `pi_command_result` / `error` — projet affiché lu dans la ref", () => {
  it("`error` d'un projet quitté n'affiche rien (handler de fermeture périmée)", async () => {
    const view = renderChat("p1");
    const staleError = staleHandler("error");
    expect(staleError).toBeTypeOf("function");

    await act(async () => {
      view.rerender(
        <I18nProvider>
          <ChatView
            send={send}
            on={on}
            activeProject={project("p2", "Project p2") as any}
            isStreaming={false}
            session={{} as any}
            projectId="p2"
            connected={true}
            pendingMessages={0}
          />
        </I18nProvider>,
      );
    });

    // Frame du projet QUITTÉ, traité par le handler encore enregistré pour lui.
    await act(async () => {
      staleError({ projectId: "p1", error: "FUITE-P1" });
    });

    expect(screen.queryByText(/FUITE-P1/)).toBeNull();
  });

  it("`pi_command_result` d'un projet quitté ne s'écrit pas dans le fil affiché", async () => {
    const view = renderChat("p1");
    const staleCmd = staleHandler("pi_command_result");
    expect(staleCmd).toBeTypeOf("function");

    await act(async () => {
      view.rerender(
        <I18nProvider>
          <ChatView
            send={send}
            on={on}
            activeProject={project("p2", "Project p2") as any}
            isStreaming={false}
            session={{} as any}
            projectId="p2"
            connected={true}
            pendingMessages={0}
          />
        </I18nProvider>,
      );
    });

    // Fil du projet affiché (p2) : un message de référence.
    await act(async () => {
      handlers.get("pi_history")?.slice(-1)[0]?.({ projectId: "p2", messages: [{ role: "user", content: "bonjour p2", timestamp: Date.now() }] });
    });

    await act(async () => {
      staleCmd({ projectId: "p1", command: "compact", result: "FUITE-CMD-P1" });
    });

    expect(screen.queryByText(/FUITE-CMD-P1/)).toBeNull();
    expect(screen.getByText(/bonjour p2/)).toBeTruthy();
  });

  it("un `error` du projet AFFICHÉ est bien traité via la ref", async () => {
    const view = renderChat("p1");
    await act(async () => {
      view.rerender(
        <I18nProvider>
          <ChatView
            send={send}
            on={on}
            activeProject={project("p2", "Project p2") as any}
            isStreaming={false}
            session={{} as any}
            projectId="p2"
            connected={true}
            pendingMessages={0}
          />
        </I18nProvider>,
      );
    });

    // Handler du projet courant : erreur de p2 → affichée.
    await act(async () => {
      handlers.get("error")?.slice(-1)[0]?.({ projectId: "p2", error: "panne p2" });
    });

    expect(screen.getByText("panne p2")).toBeTruthy();
  });
});
