// @vitest-environment jsdom
// ── Tests d'intégration : les 3 trous de contamination inter-projets ──────
// Signalement 2026-12-28 16:28 : des messages tapés dans un projet partaient
// dans un autre (« ça a l'air de partir au refresh »). Les gardes du 23/12
// (cache clé par projectId, handlers filtrés par la ref synchrone) sont saines ;
// il restait TROIS trous, tous dans ChatView :
//   ① le composer (`ChatInputArea`, mémoïsé) gardait son texte + ses pièces
//     jointes au changement de projet → brouillon et fichier de A envoyés à B ;
//   ② `handleSend` ajoutait la bulle optimiste et envoyait `pi_prompt` avec le
//     `projectId` de sa fermeture, sans regarder le projet AFFICHÉ — après les
//     `await` de lecture des images, le projet avait pu changer ;
//   ③ `pi_command_result` / `error` acceptaient un `projectId` ABSENT, et
//     `justClearedRef` (fenêtre de 10 s après /new ou /clear) n'était ni
//     rattaché à un projet ni réinitialisé à la bascule → le premier
//     `pi_history` de N'IMPORTE QUEL projet était jeté.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ChatView } from "./ChatView";
import { resetChatCacheStore } from "../../utils/chat-local-cache";

const handlers = new Map<string, (msg: any) => void>();
const on = vi.fn((type: string, cb: (msg: any) => void) => {
  handlers.set(type, cb);
  return () => {
    if (handlers.get(type) === cb) handlers.delete(type);
  };
});

const sendMock = vi.fn((_msg: any) => true);
const fetchMock = vi.fn();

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
        send={sendMock}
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

function renderChat(projectId: string) {
  return render(tree(projectId));
}

async function switchTo(rerender: (ui: React.ReactElement) => void, projectId: string) {
  await act(async () => {
    rerender(tree(projectId));
  });
}

function cachedRaw(projectId: string): string {
  return localStorage.getItem(`pi-web-chat-${projectId}`) ?? "";
}

function sentPrompts() {
  return sendMock.mock.calls.map((c) => c[0]).filter((m: any) => m.type === "pi_prompt" || m.type === "pi_steer");
}

/** Ajoute un fichier au composer (upload réel passé par un fetch mocké). */
async function attachFile(container: HTMLElement, file: File, attachmentId: string) {
  fetchMock.mockImplementation(async (url: any) => {
    if (String(url).includes("/api/attachments/upload")) {
      return { ok: true, json: async () => ({ attachments: [{ id: attachmentId }] }) } as any;
    }
    if (String(url).includes(`/api/attachments/${attachmentId}/file`)) {
      return { ok: true, blob: async () => new Blob(["x"], { type: file.type }) } as any;
    }
    return { ok: false, status: 404 } as any;
  });
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("pi-web-language", "en");
  resetChatCacheStore();
  sendMock.mockClear();
  fetchMock.mockReset();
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
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  handlers.clear();
  on.mockClear();
  sendMock.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("① changement de projet — le composer est vidé (texte + pièces jointes)", () => {
  it("le brouillon tapé dans p1 et sa pièce jointe ne suivent pas dans p2", async () => {
    const { container, rerender } = renderChat("pA");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(box, { target: { value: "brouillon pour A" } });
    });
    await attachFile(container, new File(["hello"], "notes-a.txt", { type: "text/plain" }), "att-a");
    expect(screen.getByText("notes-a.txt")).toBeTruthy();

    await switchTo(rerender, "pB");

    // Le composer du projet affiché repart à zéro : aucun texte, aucune pièce jointe.
    const boxB = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(boxB.value).toBe("");
    expect(document.body.textContent).not.toContain("notes-a.txt");
    // Et Entrée n'envoie RIEN (ni le texte, ni le fichier de A, ni un message vide).
    await act(async () => {
      fireEvent.keyDown(boxB, { key: "Enter" });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(sentPrompts()).toHaveLength(0);
  });
});

describe("② envoi pendant un changement de projet — abandon, aucune écriture croisée", () => {
  it("basculer pendant la lecture de l'image ⇒ pas de `pi_prompt`, pas de bulle fantôme, cache de pB propre", async () => {
    const { container, rerender } = renderChat("pA");
    // Upload simple (résolu tout de suite), puis lecture d'image laissée EN SUSPENS.
    let releaseImage: (() => void) | null = null;
    fetchMock.mockImplementation((url: any) => {
      if (String(url).includes("/api/attachments/upload")) {
        return Promise.resolve({ ok: true, json: async () => ({ attachments: [{ id: "att-img" }] }) } as any);
      }
      if (String(url).includes("/api/attachments/att-img/file")) {
        return new Promise((resolve) => {
          releaseImage = () => resolve({ ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) } as any);
        });
      }
      return Promise.resolve({ ok: false, status: 404 } as any);
    });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [new File(["img"], "photo.png", { type: "image/png" })] } });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(box, { target: { value: "envoi pour A" } });
    });
    // Entrée : la bulle optimiste part dans le fil de A, puis `handleSend` attend l'image.
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    });
    expect(releaseImage).toBeTypeOf("function");

    // Le projet affiché change PENDANT l'attente.
    await switchTo(rerender, "pB");
    expect(screen.queryByText("envoi pour A")).toBeNull();

    // L'attente se termine : l'envoi doit être ABANDONNÉ.
    await act(async () => {
      releaseImage!();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(sentPrompts()).toHaveLength(0);

    // Le fil affiché (pB) n'a rien reçu, et son cache est propre.
    expect(screen.queryByText("envoi pour A")).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(cachedRaw("pB")).not.toContain("envoi pour A");

    // De retour sur pA : aucune bulle fantôme (jamais envoyée, donc retirée du store).
    await switchTo(rerender, "pA");
    expect(screen.queryByText("envoi pour A")).toBeNull();
  });

  it("témoin : sans changement de projet, le même envoi part bien au projet affiché", async () => {
    const { container } = renderChat("pA");
    await attachFile(container, new File(["img"], "photo.png", { type: "image/png" }), "att-ok");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(box, { target: { value: "envoi normal" } });
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const prompts = sentPrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0].projectId).toBe("pA");
    expect(prompts[0].message).toContain("envoi normal");
  });
});

describe("③ gardes — `projectId` absent et fenêtre /new-/clear par projet", () => {
  it("`pi_command_result` SANS projectId est ignoré (n'entre pas dans le fil affiché)", async () => {
    renderChat("pA");
    await act(async () => {
      handlers.get("pi_command_result")?.({ command: "compact", result: "FUITE-CMD-SANS-PID" });
    });
    expect(screen.queryByText(/FUITE-CMD-SANS-PID/)).toBeNull();
  });

  it("`pi_command_result` `new` SANS projectId ne vide pas le fil affiché", async () => {
    renderChat("pA");
    await act(async () => {
      handlers.get("pi_history")?.({ projectId: "pA", messages: [{ role: "user", content: "message de pA", timestamp: Date.now() }] });
    });
    expect(screen.getByText("message de pA")).toBeTruthy();
    await act(async () => {
      handlers.get("pi_command_result")?.({ command: "new" });
    });
    expect(screen.getByText("message de pA")).toBeTruthy();
  });

  it("`error` SANS projectId est ignoré (aucun bandeau)", async () => {
    renderChat("pA");
    await act(async () => {
      handlers.get("error")?.({ error: "FUITE-ERR-SANS-PID" });
    });
    expect(screen.queryByText(/FUITE-ERR-SANS-PID/)).toBeNull();
  });

  it("`/new` dans pA n'écarte PAS le `pi_history` de pB (fenêtre rattachée au projet)", async () => {
    const { rerender } = renderChat("pA");
    await act(async () => {
      handlers.get("pi_command_result")?.({ projectId: "pA", command: "new", result: "Session effacée" });
    });
    // Historique de pB (autre projet) reçu dans la fenêtre de 10 s.
    await act(async () => {
      handlers.get("pi_history")?.({ projectId: "pB", messages: [{ role: "user", content: "fil de pB intact", timestamp: Date.now() }] });
    });
    // pB affiché : son fil est bien là (le pi_history n'a pas été avalé).
    await switchTo(rerender, "pB");
    expect(screen.getByText("fil de pB intact")).toBeTruthy();
  });

  it("garde-fou : le `pi_history` du projet qui vient d'être vidé reste écarté (fenêtre de 10 s)", async () => {
    renderChat("pA");
    await act(async () => {
      handlers.get("pi_command_result")?.({ projectId: "pA", command: "clear", result: "Contexte effacé" });
    });
    await act(async () => {
      handlers.get("pi_history")?.({ projectId: "pA", messages: [{ role: "user", content: "resync périmée de pA", timestamp: Date.now() }] });
    });
    expect(screen.queryByText("resync périmée de pA")).toBeNull();
  });

  it("la fenêtre /new-/clear est refermée au changement de projet", async () => {
    const { rerender } = renderChat("pA");
    await act(async () => {
      handlers.get("pi_command_result")?.({ projectId: "pA", command: "new", result: "Session effacée" });
    });
    await switchTo(rerender, "pB");
    // À l'activation de pB, sa resync légitime (≤ 10 s après le /new de pA) passe.
    await act(async () => {
      handlers.get("pi_history")?.({ projectId: "pB", messages: [{ role: "user", content: "resync de pB", timestamp: Date.now() }] });
    });
    expect(screen.getByText("resync de pB")).toBeTruthy();
  });
});
