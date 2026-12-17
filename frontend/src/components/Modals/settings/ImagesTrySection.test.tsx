// @vitest-environment jsdom
/**
 * Tests — ImagesTrySection (bloc « Essayer un workflow » des Réglages → Images).
 *
 * Le panneau est la brique `holaf-imagegen` (vendor/holaf) ; ce test verrouille
 * le CONTRAT du pont Pi-Web :
 *  - la brique est montée dans le host, avec les libellés i18n (langue « en ») ;
 *  - la liste des workflows du PROJET vient de
 *    GET /api/images/projects/:projectId/workflows (nom → option du sélecteur) ;
 *  - sans projet : aucun appel réseau, message « no project » ;
 *  - le bouton du panneau est DÉSACTIVÉ tant que la scène est vide ;
 *  - « Préparer la demande » : la demande composée (scène + style + format) est
 *    affichée et copiée, un toast est émis, et le panneau REVIENT à l'état
 *    neutre (aucun état « en cours » mensonger : il n'existe pas de route de
 *    génération) ;
 *  - erreur de chargement des workflows : message traduit par `code`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import ImagesTrySection from "./ImagesTrySection";

vi.mock("../../../utils/holaf-toast", () => ({ toast: vi.fn() }));
import { toast } from "../../../utils/holaf-toast";

const WORKFLOWS = [
  { id: "wf-1", name: "Aquarelle", description: "Douce" },
  { id: "wf-2", name: "Photo", description: "Réaliste" },
];

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

function stubFetch(data: unknown, ok = true, status = 200) {
  const mock = vi.fn(async () => jsonResponse(data, ok, status));
  vi.stubGlobal("fetch", mock);
  return mock;
}

function renderSection(projectId?: string) {
  return render(
    <I18nProvider>
      <ImagesTrySection projectId={projectId} />
    </I18nProvider>,
  );
}

const q = (root: ParentNode, role: string) => root.querySelector(`[data-role="${role}"]`) as HTMLElement;

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en");
  (toast as unknown as ReturnType<typeof vi.fn>).mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImagesTrySection", () => {
  it("sans projet : aucun appel réseau et message dédié", () => {
    const mock = stubFetch({ workflows: WORKFLOWS });
    renderSection();
    expect(mock).not.toHaveBeenCalled();
    expect(screen.getByTestId("images-try-no-project").textContent).toContain("No active project");
    expect(screen.queryByTestId("images-try-host")).toBeNull(); // pas de panneau sans projet
  });

  it("monte la brique avec les libellés i18n et les workflows du projet", async () => {
    const mock = stubFetch({ workflows: WORKFLOWS });
    renderSection("projA");

    await waitFor(() => expect(mock).toHaveBeenCalledWith("/api/images/projects/projA/workflows"));
    const host = screen.getByTestId("images-try-host");
    // Le sélecteur de style n'apparaît qu'une fois les workflows chargés (la
    // brique est alors RECRÉÉE avec la liste) : c'est le vrai point d'attente.
    await waitFor(() => expect(q(host, "workflow")).not.toBeNull());

    // Libellés du panneau (langue « en »).
    expect(host.querySelector(".holaf-imagegen-label")?.textContent).toBe("Image scene");
    // Trois formats + deux workflows (les options du projet).
    const formatSelect = q(host, "format") as HTMLSelectElement;
    const workflowSelect = q(host, "workflow") as HTMLSelectElement;
    expect(Array.from(formatSelect.options).map((o) => o.value)).toEqual(["square", "landscape", "portrait"]);
    expect(Array.from(workflowSelect.options).map((o) => o.textContent)).toEqual(["Aquarelle", "Photo"]);
    // Bouton désactivé tant que la scène est vide.
    expect((q(host, "generate") as HTMLButtonElement).disabled).toBe(true);
    expect(q(host, "generate").textContent).toBe("PREPARE THE REQUEST");
  });

  it("prépare la demande : composée (scène + style + format), affichée, copiée, toast, retour à l'état neutre", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    stubFetch({ workflows: WORKFLOWS });
    renderSection("projA");

    const host = screen.getByTestId("images-try-host");
    await waitFor(() => expect(q(host, "workflow")).not.toBeNull());

    const scene = q(host, "scene") as HTMLTextAreaElement;
    scene.value = "un renard dans la neige";
    fireEvent.input(scene);
    const formatSelect = q(host, "format") as HTMLSelectElement;
    formatSelect.value = "landscape";
    fireEvent.change(formatSelect);
    const workflowSelect = q(host, "workflow") as HTMLSelectElement;
    workflowSelect.value = "wf-2";
    fireEvent.change(workflowSelect);

    const button = q(host, "generate") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);

    const shown = await screen.findByTestId("images-try-request");
    expect(shown.textContent).toBe(
      'Generate an image: un renard dans la neige (style "Photo", format Landscape (1536 × 1024)).',
    );
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toBe(shown.textContent);
    await waitFor(() => expect(toast).toHaveBeenCalled());

    // Retour à l'état neutre : aucun état « en cours » (pas de route de génération).
    expect(host.querySelector(".holaf-imagegen")?.getAttribute("data-state")).toBe("idle");
    expect((q(host, "generate") as HTMLButtonElement).disabled).toBe(false);
    expect(q(host, "cancel").hidden).toBe(true);
  });

  it("demande sans style quand le projet n'a aucun workflow", async () => {
    stubFetch({ workflows: [] });
    renderSection("projA");
    const host = screen.getByTestId("images-try-host");
    await waitFor(() => expect(q(host, "scene")).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId("images-try-no-workflow")).toBeTruthy());
    expect(screen.getByTestId("images-try-no-workflow").textContent).toContain("No workflow in this project");
    // Aucun sélecteur de style (liste vide), mais le format reste là.
    expect(q(host, "workflow")).toBeNull();
    expect(q(host, "format")).not.toBeNull();

    const scene = q(host, "scene") as HTMLTextAreaElement;
    scene.value = "un chat";
    fireEvent.input(scene);
    fireEvent.click(q(host, "generate"));
    const shown = await screen.findByTestId("images-try-request");
    expect(shown.textContent).toBe("Generate an image: un chat (format Square (1024 × 1024)).");
  });

  it("erreur de chargement des workflows : message traduit par `code`", async () => {
    stubFetch({ error: "Project not found", code: "IMAGES_PROJECT_NOT_FOUND" }, false, 404);
    renderSection("projA");
    const err = await screen.findByTestId("images-try-load-error");
    expect(err.textContent).toBe("Project not found.");
    expect(screen.getByTestId("images-try-host").querySelector(".holaf-imagegen")).not.toBeNull();
  });

  it("changer de projet efface la demande préparée", async () => {
    stubFetch({ workflows: WORKFLOWS });
    const { rerender } = render(
      <I18nProvider>
        <ImagesTrySection projectId="projA" />
      </I18nProvider>,
    );
    const host = screen.getByTestId("images-try-host");
    await waitFor(() => expect(q(host, "workflow")).not.toBeNull());
    const scene = q(screen.getByTestId("images-try-host"), "scene") as HTMLTextAreaElement;
    scene.value = "x";
    fireEvent.input(scene);
    fireEvent.click(q(screen.getByTestId("images-try-host"), "generate"));
    expect(await screen.findByTestId("images-try-request")).toBeTruthy();

    rerender(
      <I18nProvider>
        <ImagesTrySection projectId="projB" />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId("images-try-request")).toBeNull());
  });
});
