// @vitest-environment jsdom
/**
 * Tests — ImagesWorkflowsSection (workflows ComfyUI PAR PROJET).
 *
 * Contrat verrouillé :
 *  - sans projet actif, AUCUNE requête n'est lancée et un message le dit ;
 *  - la liste affiche les étiquettes trouvées / manquantes du graphe ;
 *  - l'ajout envoie POST (nom, description, consignes, ratio, défaut, graphe) ;
 *  - la modification envoie PUT sans le graphe quand le champ est laissé vide
 *    (le graphe actuel est conservé) ;
 *  - la suppression envoie DELETE puis recharge ;
 *  - un refus serveur (res.ok === false) est affiché, avec la liste des
 *    étiquettes manquantes quand le serveur la renvoie.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import ImagesWorkflowsSection from "./ImagesWorkflowsSection";

vi.mock("../../../utils/holaf-toast", () => ({ toast: vi.fn() }));
import { toast } from "../../../utils/holaf-toast";

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

const WORKFLOW = {
  id: "wf_abc123",
  name: "logo",
  description: "Logo — marque vectorielle",
  instructions: "Pour les logos uniquement.",
  isDefault: true,
  ratio: "1:1",
  addedAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
  bytes: 1234,
  nodes: 2,
  found: ["PIWEB_PROMPT", "PIWEB_OUTPUT"],
  missing: ["PIWEB_NEGATIVE", "PIWEB_WIDTH", "PIWEB_HEIGHT", "PIWEB_SEED", "PIWEB_MODEL"],
};

type Handler = (url: string, init?: RequestInit) => Response;

function stubFetch(handler: Handler) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => handler(String(url), init));
  vi.stubGlobal("fetch", mock);
  return mock;
}

function renderSection(projectId?: string) {
  return render(
    <I18nProvider>
      <ImagesWorkflowsSection projectId={projectId} />
    </I18nProvider>,
  );
}

function bodies(mock: ReturnType<typeof vi.fn>, method: string): any[] {
  return mock.mock.calls
    .filter((c: any[]) => c[1]?.method === method)
    .map((c: any[]) => (c[1].body ? JSON.parse(c[1].body) : null));
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en");
  (toast as unknown as ReturnType<typeof vi.fn>).mockClear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ImagesWorkflowsSection — projet", () => {
  it("sans projet actif : message dédié et AUCUNE requête", async () => {
    const mock = stubFetch(() => jsonResponse({ workflows: [] }));
    renderSection(undefined);
    expect(screen.getByTestId("workflows-no-project")).toBeTruthy();
    expect(mock).not.toHaveBeenCalled();
  });

  it("charge la liste du projet et affiche nom, description, ratio, défaut", async () => {
    const mock = stubFetch(() => jsonResponse({ workflows: [WORKFLOW], limit: 20 }));
    renderSection("p1");
    await screen.findByText("logo");
    expect(mock.mock.calls[0][0]).toBe("/api/images/projects/p1/workflows");
    expect(screen.getByText("Logo — marque vectorielle")).toBeTruthy();
    expect(screen.getByTestId("workflow-default-badge")).toBeTruthy();
    expect(screen.getByText("1:1")).toBeTruthy();
    expect(screen.getByText("1 / 20 workflows")).toBeTruthy();
  });

  it("projet vide : message « aucun workflow »", async () => {
    stubFetch(() => jsonResponse({ workflows: [], limit: 20 }));
    renderSection("p1");
    await screen.findByTestId("workflows-empty");
  });
});

describe("ImagesWorkflowsSection — étiquettes du graphe", () => {
  it("affiche les étiquettes TROUVÉES et MANQUANTES du workflow", async () => {
    stubFetch(() => jsonResponse({ workflows: [WORKFLOW], limit: 20 }));
    renderSection("p1");
    await screen.findByText("logo");

    const prompt = screen.getByTestId("label-PIWEB_PROMPT");
    expect(prompt.getAttribute("data-state")).toBe("found");
    expect(screen.getByTestId("label-PIWEB_OUTPUT").getAttribute("data-state")).toBe("found");
    expect(screen.getByTestId("label-PIWEB_SEED").getAttribute("data-state")).toBe("missing");
    expect(screen.getByTestId("workflow-missing-labels").textContent).toContain("PIWEB_SEED");
  });
});

describe("ImagesWorkflowsSection — ajout", () => {
  it("POST le workflow saisi (graphe compris) puis recharge la liste", async () => {
    let listCalls = 0;
    const mock = stubFetch((url, init) => {
      if (init?.method === "POST") {
        return jsonResponse({ ...WORKFLOW, id: "wf_new", name: "perso", isDefault: false }, true, 201);
      }
      listCalls += 1;
      return jsonResponse({ workflows: listCalls === 1 ? [] : [WORKFLOW], limit: 20 });
    });
    renderSection("p1");
    await screen.findByTestId("workflows-empty");

    fireEvent.click(screen.getByTestId("workflow-add"));
    fireEvent.change(screen.getByTestId("workflow-name"), { target: { value: "perso" } });
    fireEvent.change(screen.getByTestId("workflow-description"), { target: { value: "Personnage de jeu" } });
    fireEvent.change(screen.getByTestId("workflow-instructions"), { target: { value: "Style anime" } });
    fireEvent.change(screen.getByTestId("workflow-ratio"), { target: { value: "1:1" } });
    fireEvent.click(screen.getByTestId("workflow-default"));
    fireEvent.change(screen.getByTestId("workflow-graph"), { target: { value: '{"1":{"class_type":"X"}}' } });
    fireEvent.click(screen.getByTestId("workflow-submit"));

    await waitFor(() => expect(bodies(mock, "POST")).toHaveLength(1));
    expect(bodies(mock, "POST")[0]).toEqual({
      name: "perso",
      description: "Personnage de jeu",
      instructions: "Style anime",
      ratio: "1:1",
      isDefault: true,
      workflow: '{"1":{"class_type":"X"}}',
    });
    expect(mock.mock.calls.filter((c: any[]) => !c[1]?.method)).toHaveLength(2); // GET initial + GET après création
    await waitFor(() => expect(screen.queryByTestId("workflow-form")).toBeNull());
    expect(toast).toHaveBeenCalled();
  });

  it("refus serveur (400) : le message ET les étiquettes manquantes sont affichés", async () => {
    stubFetch((_url, init) => {
      if (init?.method === "POST") {
        return jsonResponse(
          {
            error: "Missing required workflow label(s): PIWEB_PROMPT, PIWEB_OUTPUT.",
            code: "IMAGES_WORKFLOW_LABELS_MISSING",
            missing: ["PIWEB_PROMPT", "PIWEB_OUTPUT"],
          },
          false,
          400,
        );
      }
      return jsonResponse({ workflows: [], limit: 20 });
    });
    renderSection("p1");
    await screen.findByTestId("workflows-empty");

    fireEvent.click(screen.getByTestId("workflow-add"));
    fireEvent.change(screen.getByTestId("workflow-name"), { target: { value: "logo" } });
    fireEvent.change(screen.getByTestId("workflow-description"), { target: { value: "Logo" } });
    fireEvent.change(screen.getByTestId("workflow-graph"), { target: { value: "{}" } });
    fireEvent.click(screen.getByTestId("workflow-submit"));

    const err = await screen.findByTestId("workflow-form-error");
    // Code connu → texte traduit (EN) ; + liste des étiquettes manquantes.
    expect(err.textContent).toContain("Required labels are missing from the graph");
    expect(err.textContent).toContain("Missing labels: PIWEB_PROMPT, PIWEB_OUTPUT");
    // Le formulaire reste ouvert (rien n'est perdu).
    expect(screen.getByTestId("workflow-form")).toBeTruthy();
  });
});

describe("ImagesWorkflowsSection — modification", () => {
  it("PUT sans le graphe quand le champ graphe est laissé vide (graphe conservé)", async () => {
    const mock = stubFetch((_url, init) => {
      if (init?.method === "PUT") return jsonResponse({ ...WORKFLOW, description: "Logo v2" });
      return jsonResponse({ workflows: [WORKFLOW], limit: 20 });
    });
    renderSection("p1");
    await screen.findByText("logo");

    fireEvent.click(screen.getByTestId("workflow-edit"));
    // Le formulaire est prérempli (sauf le graphe, jamais renvoyé par la liste).
    expect((screen.getByTestId("workflow-name") as HTMLInputElement).value).toBe("logo");
    expect((screen.getByTestId("workflow-graph") as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByTestId("workflow-description"), { target: { value: "Logo v2" } });
    fireEvent.click(screen.getByTestId("workflow-submit"));

    await waitFor(() => expect(bodies(mock, "PUT")).toHaveLength(1));
    const body = bodies(mock, "PUT")[0];
    expect(body.description).toBe("Logo v2");
    expect(body.name).toBe("logo");
    expect("workflow" in body).toBe(false);
    expect(mock.mock.calls.some((c: any[]) => String(c[0]).endsWith("/api/images/projects/p1/workflows/wf_abc123"))).toBe(true);
  });

  it("PUT avec un nouveau graphe quand l'utilisateur en colle un", async () => {
    const mock = stubFetch((_url, init) => {
      if (init?.method === "PUT") return jsonResponse(WORKFLOW);
      return jsonResponse({ workflows: [WORKFLOW], limit: 20 });
    });
    renderSection("p1");
    await screen.findByText("logo");

    fireEvent.click(screen.getByTestId("workflow-edit"));
    fireEvent.change(screen.getByTestId("workflow-graph"), { target: { value: '{"1":{}}' } });
    fireEvent.click(screen.getByTestId("workflow-submit"));

    await waitFor(() => expect(bodies(mock, "PUT")).toHaveLength(1));
    expect(bodies(mock, "PUT")[0].workflow).toBe('{"1":{}}');
  });
});

describe("ImagesWorkflowsSection — suppression et défaut", () => {
  it("DELETE puis recharge la liste", async () => {
    let listCalls = 0;
    const mock = stubFetch((_url, init) => {
      if (init?.method === "DELETE") return jsonResponse({ success: true });
      listCalls += 1;
      return jsonResponse({ workflows: listCalls === 1 ? [WORKFLOW] : [], limit: 20 });
    });
    renderSection("p1");
    await screen.findByText("logo");

    fireEvent.click(screen.getByTestId("workflow-delete"));
    await waitFor(() => expect(bodies(mock, "DELETE")).toHaveLength(1));
    expect(mock.mock.calls.some((c: any[]) => String(c[0]) === "/api/images/projects/p1/workflows/wf_abc123")).toBe(true);
    await screen.findByTestId("workflows-empty");
  });

  it("« définir par défaut » envoie PUT { isDefault: true }", async () => {
    const notDefault = { ...WORKFLOW, isDefault: false };
    const mock = stubFetch((_url, init) => {
      if (init?.method === "PUT") return jsonResponse({ ...notDefault, isDefault: true });
      return jsonResponse({ workflows: [notDefault], limit: 20 });
    });
    renderSection("p1");
    await screen.findByText("logo");

    fireEvent.click(screen.getByTestId("workflow-set-default"));
    await waitFor(() => expect(bodies(mock, "PUT")).toHaveLength(1));
    expect(bodies(mock, "PUT")[0]).toEqual({ isDefault: true });
  });

  it("un échec de suppression est affiché (jamais silencieux)", async () => {
    stubFetch((_url, init) => {
      if (init?.method === "DELETE") {
        return jsonResponse({ error: "Workflow not found.", code: "IMAGES_WORKFLOW_NOT_FOUND" }, false, 404);
      }
      return jsonResponse({ workflows: [WORKFLOW], limit: 20 });
    });
    renderSection("p1");
    await screen.findByText("logo");

    fireEvent.click(screen.getByTestId("workflow-delete"));
    const err = await screen.findByTestId("workflows-error");
    expect(err.textContent).toBe("Workflow not found in this project.");
  });
});
