// @vitest-environment jsdom
// ── Visionneuse d'image du fil : brique HolafLightbox (LOT 7) ──────────────
// La visionneuse maison (img + HolafViewport à la main) est REMPLACÉE par la
// brique `holaf-lightbox` (vendor/holaf). L'hôte garde sa modale (en-tête,
// badge de zoom, fit, +/-, plein écran natif), le texte et la pile d'overlays.
// Verrous :
//  - le clic sur une vignette ouvre la modale ET la brique rend l'image
//    (élément créé par `renderMedia`, src = URL d'aperçu du projet) ;
//  - ÉCHAP ferme (pile d'overlays côté Pi-Web : Échap n'est pas délégué) ;
//  - les touches de ZOOM (+ / - / 0) sont déléguées à la brique (`handleKey`) ;
//  - fermer retire l'image et détruit la brique (aucun écouteur résiduel).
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

const IMAGE_PATH = "assets/images/aquarelle-20261216-231500.png";
const PREVIEW_URL = `/api/preview/p1/${IMAGE_PATH}`;

function injectedImageMessage() {
  return {
    role: "custom",
    customType: "screenshot",
    display: true,
    content: "🖼️ Image générée — Aquarelle",
    details: {
      attachmentRefs: [
        { id: IMAGE_PATH, name: "aquarelle-20261216-231500.png", category: "image", size: 42, url: PREVIEW_URL },
      ],
      __nonConversational: true,
    },
    timestamp: Date.now(),
  };
}

/** Charge le fil puis clique la vignette : la visionneuse est ouverte. */
async function openViewer() {
  renderChat();
  await act(async () => {
    handlers.get("pi_history")?.({ projectId: "p1", messages: [injectedImageMessage()] });
  });
  const thumb = screen.getByAltText("aquarelle-20261216-231500.png");
  await act(async () => {
    fireEvent.click(thumb);
  });
  const modal = document.querySelector(".modal-overlay");
  expect(modal).not.toBeNull();
  return modal as HTMLElement;
}

/** L'image RENDUE PAR LA BRIQUE dans la modale (celle qui porte l'URL d'aperçu). */
function viewerImage(modal: HTMLElement): HTMLImageElement | null {
  const imgs = Array.from(modal.querySelectorAll("img")).filter(
    (el) => el.getAttribute("src") === PREVIEW_URL,
  );
  return (imgs[0] as HTMLImageElement) ?? null;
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

describe("ChatView — visionneuse d'image par la brique HolafLightbox", () => {
  it("le clic sur la vignette ouvre la visionneuse : la brique rend l'image du projet", async () => {
    const modal = await openViewer();

    const img = viewerImage(modal);
    expect(img).not.toBeNull();
    // Élément créé par le `renderMedia` de l'hôte (conteneur fourni à la brique).
    expect(img!.className).toContain("object-contain");
    expect(img!.getAttribute("alt")).toBe("aquarelle-20261216-231500.png");
    // Le conteneur de la vue (fourni à la brique) est VISIBLE (la brique le
    // montre à l'ouverture).
    const wrap = img!.parentElement as HTMLElement;
    expect(wrap.style.display).toBe("block");
    // L'en-tête Pi-Web (badge de zoom, fit, +/-, plein écran, fermer) est intact.
    expect(modal.textContent).toContain("100%");
    expect(screen.getByTitle("Fit")).toBeTruthy();
    // La brique a injecté son CSS partagé (injection par défaut).
    expect(document.getElementById("holaf-lightbox-style")).not.toBeNull();
  });

  it("Échap ferme la visionneuse et retire l'image de la brique", async () => {
    const modal = await openViewer();
    expect(viewerImage(modal)).not.toBeNull();

    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });

    expect(document.querySelector(".modal-overlay")).toBeNull();
    const remaining = Array.from(document.querySelectorAll("img")).filter(
      (el) => el.getAttribute("src") === PREVIEW_URL,
    );
    // Il ne reste que la vignette du fil : l'image de la visionneuse est partie.
    expect(remaining).toHaveLength(1);
  });

  it("le bouton fermer de l'en-tête ferme aussi (et détruit la vue de la brique)", async () => {
    const modal = await openViewer();
    const closeBtn = modal.querySelector('[aria-label="Close"]') as HTMLElement | null;
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      fireEvent.click(closeBtn!);
    });
    expect(document.querySelector(".modal-overlay")).toBeNull();
  });

  it("les touches de zoom sont déléguées à la brique : « + » met le badge à jour", async () => {
    await openViewer();
    await act(async () => {
      fireEvent.keyDown(window, { key: "+" });
    });
    const badge = document.querySelector(".tabular-nums")?.textContent;
    // Le viewport de la brique applique le zoom → onChange → badge.
    expect(badge).not.toBe("100%");
  });
});
