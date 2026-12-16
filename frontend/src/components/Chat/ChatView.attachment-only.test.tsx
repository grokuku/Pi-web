// @vitest-environment jsdom
// ── Tests d'intégration : envoi d'un FICHIER SANS TEXTE ─────────────────────
// Défaut corrigé : quand on envoie un fichier sans écrire de texte, le message
// transmis au modèle ne contenait QUE le bloc de références techniques
// (« 📎 **notes.txt** (id: <uuid>, 11 B) »). Le SDK en fait la seule part texte
// du message user (`content: [{type:"text", text}, ...images]`, cf.
// pi-coding-agent _prepareRun) ⇒ le modèle lit un message sans parole
// utilisateur et le commente (« j'ai reçu un message vide ») avant de traiter le
// fichier.
//
// Choix retenu : le SDK exige une part texte (`session.prompt(text, options)`),
// donc on préfixe le bloc de références d'un libellé EXPLICITE « fichier joint
// sans texte : <noms> » (le bloc reste : il porte l'`id` de `analyze_file`).
// Ici on prouve sur le chemin RÉEL (ChatView → `send` WS) :
//  1. fichier seul ⇒ le message envoyé porte le libellé, jamais le bloc seul ;
//  2. image seule ⇒ libellé + image (aucune part de texte vide) ;
//  3. texte + fichier ⇒ chaîne STRICTEMENT inchangée (`<refs>\n\n<texte>`) ;
//  4. sans texte ni fichier ⇒ AUCUN envoi ;
//  5. la bulle affichée garde son placeholder « 📎 nom ».
//
// i18n : le libellé n'est plus en dur dans `utils/attachment-message.ts` (module
// pur) — `ChatView.handleSend` l'injecte depuis `useTranslation()`. Les tests
// ci-dessous forcent `pi-web-language = "en"` (cf. beforeEach) ⇒ ils attendent
// donc la formulation ANGLAISE ; le cas FR est couvert par un test dédié plus
// bas (formulation historique) et par `utils/attachment-message.test.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const storeProbe = vi.hoisted(() => ({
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
          storeProbe.writes.push({ pid, messages });
          return api.saveMessagesFor(messages, pid);
        },
      };
    },
  };
});

import { I18nProvider } from "../../i18n";
import { en } from "../../i18n/en";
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
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

/** Valide avec Entrée (chemin réel de `handleSend`). */
async function pressEnter() {
  const box = screen.getByRole("textbox");
  await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
  // `handleSend` est async (lecture base64 des images) : laisser le micro-task
  // pool dérouler avant de lire les envois.
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

/** Dernier message WS émis (hors `subscribe`). */
function sentPrompts() {
  return sendMock.mock.calls.map((c) => c[0]).filter((m) => m.type === "pi_prompt");
}
function lastPrompt() {
  const prompts = sentPrompts();
  return prompts[prompts.length - 1];
}

const fetchMock = vi.fn();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("pi-web-language", "en");
  storeProbe.writes = [];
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("envoi d'un fichier SANS texte", () => {
  it("fichier seul ⇒ message du modèle = libellé explicite + refs (jamais le bloc de refs seul)", async () => {
    const { container } = renderChat();
    await attachFile(container, new File(["hello"], "notes.txt", { type: "text/plain" }), "att-1");
    await pressEnter();

    const sent = lastPrompt();
    expect(sent).toBeTruthy();
    expect(typeof sent.message).toBe("string");
    // Le message n'est jamais vide…
    expect(sent.message.trim().length).toBeGreaterThan(0);
    // …et jamais réduit au SEUL bloc de références techniques.
    expect(sent.message).not.toBe("📎 **notes.txt** (id: att-1, 5 B)");
    const lines: string[] = sent.message.split("\n");
    // Libellé i18n-compliant (langue forcée à "en" par beforeEach) : la
    // formulation anglaise du dictionnaire, identique à `en.chat.attachmentsOnly.one`.
    expect(lines[0]).toBe("[file attached without text: notes.txt]");
    expect(lines[0]).toBe(en.chat.attachmentsOnly.one("notes.txt"));
    // Le bloc de références est CONSERVÉ : `id` indispensable à analyze_file.
    expect(lines[1]).toBe("📎 **notes.txt** (id: att-1, 5 B)");
    // Aucune part de texte vide dans le contenu construit par le SDK.
    expect(lines.every((l) => l.length > 0)).toBe(true);
  });

  it("image seule ⇒ libellé + image jointe (aucun texte vide)", async () => {
    const { container } = renderChat();
    await attachFile(container, new File(["img"], "photo.png", { type: "image/png" }), "att-img");
    await pressEnter();

    const sent = lastPrompt();
    expect(sent).toBeTruthy();
    expect(sent.message.startsWith("[file attached without text: photo.png]\n")).toBe(true);
    expect(sent.message).toContain("(id: att-img, 3 B)");
    // L'image part bien dans le même message (part image du SDK).
    expect(Array.isArray(sent.images)).toBe(true);
    expect(sent.images).toHaveLength(1);
    expect(sent.images[0].mimeType).toBe("image/png");
  });

  it("plusieurs fichiers sans texte ⇒ libellé au pluriel", async () => {
    const { container } = renderChat();
    await attachFile(container, new File(["a"], "a.txt", { type: "text/plain" }), "att-a");
    await attachFile(container, new File(["b"], "b.txt", { type: "text/plain" }), "att-b");
    await pressEnter();

    const sent = lastPrompt();
    expect(sent.message.split("\n")[0]).toBe("[files attached without text: a.txt, b.txt]");
    expect(sent.message.split("\n")[0]).toBe(en.chat.attachmentsOnly.many("a.txt, b.txt"));
  });

  it("texte + fichier ⇒ message STRICTEMENT inchangé (<refs>\\n\\n<texte>)", async () => {
    const { container } = renderChat();
    await attachFile(container, new File(["hello"], "notes.txt", { type: "text/plain" }), "att-1");
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "résume ce fichier" } });
    await pressEnter();

    const sent = lastPrompt();
    expect(sent.message).toBe(
      "📎 **notes.txt** (id: att-1, 5 B)\n\nrésume ce fichier",
    );
    // Aucun libellé « sans texte » quand il y a du texte saisi.
    expect(sent.message).not.toContain("sans texte");
    expect(sent.message).not.toContain("without text");
  });

  it("cas symétrique : sans texte ni fichier ⇒ AUCUN envoi", async () => {
    renderChat();
    await pressEnter();
    expect(sentPrompts()).toHaveLength(0);
    // Espaces seuls : bloqué aussi.
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "   " } });
    await pressEnter();
    expect(sentPrompts()).toHaveLength(0);
  });

  it("la bulle affichée garde son placeholder « 📎 nom » (inchangée)", async () => {
    const { container } = renderChat();
    await attachFile(container, new File(["hello"], "notes.txt", { type: "text/plain" }), "att-1");
    await pressEnter();

    const lastWrite = storeProbe.writes[storeProbe.writes.length - 1];
    const bubble = (lastWrite?.messages || []).filter((m) => m.role === "user").pop();
    expect(bubble.content).toBe("📎 notes.txt");
    expect(screen.getByText("📎 notes.txt")).toBeTruthy();
    // Le libellé « sans texte » n'apparaît JAMAIS dans l'écran.
    expect(screen.queryByText(/sans texte|without text/)).toBeNull();
  });

  it("langue FR ⇒ formulation historique conservée : « [fichier joint sans texte : …] »", async () => {
    localStorage.setItem("pi-web-language", "fr");
    const { container } = renderChat();
    await attachFile(container, new File(["hello"], "notes.txt", { type: "text/plain" }), "att-1");
    await pressEnter();

    const sent = lastPrompt();
    expect(sent.message.split("\n")[0]).toBe("[fichier joint sans texte : notes.txt]");
    expect(sent.message.split("\n")[1]).toBe("📎 **notes.txt** (id: att-1, 5 B)");
  });
});
