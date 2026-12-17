// @vitest-environment jsdom
// ── Miniature d'une image GÉNÉRÉE dans le fil (LOT 5) ──────────────────────
// Décision utilisateur : l'image générée s'affiche depuis le FICHIER du projet
// (route d'aperçu `/api/preview/<projet>/<chemin>`), SANS copie en pièce jointe.
// Le message injecté (`customType "screenshot"`, `details.attachmentRefs`) porte
// donc une ref AVEC `url` — la vignette et la visionneuse plein écran doivent
// utiliser cette URL, jamais `/api/attachments/<id>/file`.
// Verrou : sans `url`, le comportement historique (pièces jointes) reste intact.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { ChatView } from "./ChatView";

const handlers = new Map<string, (msg: any) => void>();
const on = vi.fn((type: string, cb: (msg: any) => void) => {
  handlers.set(type, cb);
  return () => { handlers.delete(type); };
});

function renderChat() {
  return render(
    <I18nProvider>
      <ChatView
        send={vi.fn(() => true)}
        on={on}
        activeProject={{
          id: "p1",
          name: "Project",
          cwd: "/projects/p1",
          storage: "local",
          versioning: "git",
          git: { remote: "", branch: "main", provider: "github", lastSync: null },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        }}
        isStreaming={false}
        session={{}}
        projectId="p1"
        connected={true}
        pendingMessages={0}
      />
    </I18nProvider>,
  );
}

/** Message injecté (custom) tel que le backend le persiste dans la session. */
function injectedImageMessage(attachmentRefs: any[]) {
  return {
    role: "custom",
    customType: "screenshot",
    display: true,
    content: "🖼️ Image générée — Aquarelle",
    details: { attachmentRefs, __nonConversational: true },
    timestamp: Date.now(),
  };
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const IMAGE_PATH = "assets/images/aquarelle-20261216-231500.png";
const PREVIEW_URL = `/api/preview/p1/${IMAGE_PATH}`;

describe("ChatView — image générée : miniature depuis le FICHIER du projet", () => {
  it("affiche la vignette avec l'URL d'aperçu du projet (aucune pièce jointe)", async () => {
    renderChat();
    await act(async () => {
      handlers.get("pi_history")?.({
        projectId: "p1",
        messages: [
          injectedImageMessage([
            { id: IMAGE_PATH, name: "aquarelle-20261216-231500.png", category: "image", size: 42, url: PREVIEW_URL },
          ]),
        ],
      });
    });

    const img = screen.getByAltText("aquarelle-20261216-231500.png") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(PREVIEW_URL);
    expect(img.getAttribute("src")).not.toContain("/api/attachments/");
  });

  it("le clic ouvre la visionneuse plein écran avec la MÊME URL (fichier du projet)", async () => {
    renderChat();
    await act(async () => {
      handlers.get("pi_history")?.({
        projectId: "p1",
        messages: [
          injectedImageMessage([
            { id: IMAGE_PATH, name: "aquarelle-20261216-231500.png", category: "image", size: 42, url: PREVIEW_URL },
          ]),
        ],
      });
    });

    const img = screen.getByAltText("aquarelle-20261216-231500.png");
    await act(async () => {
      fireEvent.click(img);
    });

    // La visionneuse (holaf-viewport) rend la même image en grand.
    const all = Array.from(document.querySelectorAll("img")).filter(
      (el) => el.getAttribute("src") === PREVIEW_URL,
    );
    expect(all.length).toBeGreaterThanOrEqual(2);
  });

  it("sans `url` : la ref retombe sur /api/attachments/<id>/file (comportement historique intact)", async () => {
    const attachmentId = "11111111-2222-4333-8444-555555555555";
    renderChat();
    await act(async () => {
      handlers.get("pi_history")?.({
        projectId: "p1",
        messages: [
          injectedImageMessage([
            { id: attachmentId, name: "screenshot-123.png", category: "image", size: 10 },
          ]),
        ],
      });
    });

    const img = screen.getByAltText("screenshot-123.png") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(`/api/attachments/${attachmentId}/file`);
  });
});
