// @vitest-environment jsdom
/**
 * Tests — BuildfarmTab (réglage de l'autotest en fond).
 *
 * Contrat verrouillé :
 *  - la vue vient du SERVEUR (`GET /api/settings/buildfarm`) : interrupteur
 *    global, interrupteurs par projet, détection, exclusions ;
 *  - l'enregistrement est un PUT de la config COMPLÈTE
 *    (`{ enabled, projets: { <id>: { enabled, commandes, exclusions } } }`) ;
 *  - restriction par projet : ajouter / retirer / réordonner une commande,
 *    « Reprendre la détection » recopie la détection dans l'éditeur ;
 *  - le cas du WORKSPACE LIÉ est signalé et restreignable (besoin n°1) ;
 *  - ⚠️ AUCUN bouton « lancer l'autotest » (décision : on le demande à
 *    l'orchestrateur) ;
 *  - un refus serveur est AFFICHÉ via son `code` (jamais silencieux).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import BuildfarmTab from "./BuildfarmTab";

const DEFAULT_EXCLUSIONS = ["node_modules", ".git", "dist", ".data", "*.tsbuildinfo"];

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

function viewFixture(overrides: any = {}) {
  return {
    enabled: true,
    maxSteps: 8,
    timeoutSec: 1200,
    stepTimeoutSec: 300,
    timeoutDefaults: { timeoutSec: 1200, stepTimeoutSec: 300 },
    timeoutBounds: {
      timeoutMinSec: 60,
      timeoutMaxSec: 7200,
      stepTimeoutMinSec: 30,
      stepTimeoutMaxSec: 3600,
    },
    timeoutEnvOverride: false,
    defaultExclusions: DEFAULT_EXCLUSIONS,
    projects: [
      {
        id: "pid-a",
        name: "Projet A",
        storage: "local",
        linked: false,
        enabled: true,
        commandes: null,
        exclusions: DEFAULT_EXCLUSIONS,
        exclusionsCustom: false,
        timeoutSec: null,
        stepTimeoutSec: null,
        effectiveTimeoutSec: 1200,
        effectiveStepTimeoutSec: 300,
        detection: {
          steps: [{ name: "racine tests (vitest)", cwd: ".", cmd: "npx vitest run" }],
          nodeModulesDirs: ["."],
        },
        effectiveSteps: [{ name: "racine tests (vitest)", cwd: ".", cmd: "npx vitest run" }],
        detectionError: null,
      },
      {
        id: "pid-lie",
        name: "Projet lié",
        storage: "linked",
        linked: true,
        enabled: true,
        commandes: null,
        exclusions: DEFAULT_EXCLUSIONS,
        exclusionsCustom: false,
        timeoutSec: null,
        stepTimeoutSec: null,
        effectiveTimeoutSec: 1200,
        effectiveStepTimeoutSec: 300,
        detection: {
          steps: [
            { name: "Pi-Web/backend tests (vitest)", cwd: "Pi-Web/backend", cmd: "npx vitest run" },
            { name: "Pi-Web/frontend tests (vitest)", cwd: "Pi-Web/frontend", cmd: "npx vitest run" },
            { name: "Libry tests (vitest)", cwd: "Libry", cmd: "npx vitest run" },
          ],
          nodeModulesDirs: ["Pi-Web/backend"],
        },
        effectiveSteps: [],
        detectionError: null,
      },
    ],
    ...overrides,
  };
}

/**
 * Vue « serveur » après un PUT : le backend renvoie la config ENREGISTRÉE —
 * on refait donc la vue à partir du corps reçu (sinon le test ne prouverait
 * rien du round-trip écran → serveur → écran).
 */
function viewFromBody(body: any) {
  const base = viewFixture();
  return {
    ...base,
    enabled: body.enabled,
    ...(typeof body.timeoutSec === "number" ? { timeoutSec: body.timeoutSec } : {}),
    ...(typeof body.stepTimeoutSec === "number" ? { stepTimeoutSec: body.stepTimeoutSec } : {}),
    projects: base.projects.map((p: any) => ({
      ...p,
      enabled: body.projets?.[p.id]?.enabled !== false && body.enabled !== false,
      commandes: body.projets?.[p.id]?.commandes ?? null,
      exclusions: body.projets?.[p.id]?.exclusions ?? DEFAULT_EXCLUSIONS,
      exclusionsCustom: !!body.projets?.[p.id]?.exclusions,
    })),
  };
}

function stubFetch(getView: any, putResponse?: (body: any) => Response) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/settings/buildfarm") {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return putResponse ? putResponse(body) : jsonResponse(viewFromBody(body));
      }
      return jsonResponse(getView);
    }
    return jsonResponse({}, false, 404);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function renderTab() {
  return render(
    <I18nProvider>
      <BuildfarmTab />
    </I18nProvider>,
  );
}

const putCalls = (mock: ReturnType<typeof vi.fn>) =>
  mock.mock.calls.filter((c: any[]) => c[1]?.method === "PUT");

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en"); // libellés déterministes
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BuildfarmTab — lecture du réglage", () => {
  it("affiche l'interrupteur global, les projets et la détection proposée", async () => {
    stubFetch(viewFixture());
    renderTab();

    const global = (await screen.findByTestId("buildfarm-global-toggle")) as HTMLInputElement;
    await waitFor(() => expect(global.checked).toBe(true));
    expect(screen.getByTestId("buildfarm-project-toggle-pid-a")).toBeTruthy();
    // La détection est AFFICHÉE (l'utilisateur confirme ou corrige).
    expect(screen.getAllByText("racine tests (vitest)").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/npx vitest run/).length).toBeGreaterThan(0);
  });

  it("⚠️ aucun bouton « lancer l'autotest » (on le demande à l'orchestrateur)", async () => {
    stubFetch(viewFixture());
    renderTab();
    await screen.findByTestId("buildfarm-global-toggle");
    const labels = screen
      .getAllByRole("button")
      .map((b) => (b.textContent || "").toLowerCase());
    for (const label of labels) {
      expect(label).not.toMatch(/lancer|launch|run now|start/);
    }
  });

  it("échec de chargement → message d'erreur (jamais silencieux)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, false, 500)));
    renderTab();
    await waitFor(() => expect(screen.getByText(/Failed to load the buildfarm setting/i)).toBeTruthy());
  });
});

describe("BuildfarmTab — enregistrement (PUT)", () => {
  it("interrupteur global décoché → PUT { enabled:false }", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    const global = (await screen.findByTestId("buildfarm-global-toggle")) as HTMLInputElement;
    await waitFor(() => expect(global.disabled).toBe(false));

    fireEvent.click(global);
    fireEvent.click(screen.getByTestId("buildfarm-save"));

    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    const body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.enabled).toBe(false);
    expect(body.projets["pid-a"]).toMatchObject({ enabled: true });
  });

  it("désactiver un projet → son `enabled:false` est envoyé", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    const toggle = (await screen.findByTestId("buildfarm-project-toggle-pid-a")) as HTMLInputElement;
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId("buildfarm-save"));

    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    const body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.projets["pid-a"].enabled).toBe(false);
    expect(body.projets["pid-lie"].enabled).toBe(true);
  });

  it("les exclusions saisies sont envoyées en liste", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    const input = (await screen.findByTestId("buildfarm-exclusions-pid-a")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "node_modules, .git  coverage" } });
    fireEvent.click(screen.getByTestId("buildfarm-save"));

    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    const body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.projets["pid-a"].exclusions).toEqual(["node_modules", ".git", "coverage"]);
  });

  it("refus serveur → erreur affichée via le `code` (jamais silencieuse)", async () => {
    stubFetch(viewFixture(), () =>
      jsonResponse({ error: "unknown project id", code: "SETTINGS_BUILDFARM_PROJECT_UNKNOWN" }, false, 400),
    );
    renderTab();
    await screen.findByTestId("buildfarm-global-toggle");
    fireEvent.click(screen.getByTestId("buildfarm-save"));
    await waitFor(() => expect(screen.getByText("unknown project id")).toBeTruthy());
  });
});

describe("BuildfarmTab — restriction par projet (workspace lié)", () => {
  it("le projet lié est signalé et « Reprendre la détection » remplit l'éditeur", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    await screen.findByTestId("buildfarm-project-pid-lie");
    // Badge + avertissement du workspace lié.
    expect(screen.getByText("linked workspace")).toBeTruthy();
    expect(screen.getByText(/covers the WHOLE workspace/i)).toBeTruthy();

    fireEvent.click(screen.getByTestId("buildfarm-use-detection-pid-lie"));

    const first = (await screen.findByTestId("buildfarm-cmd-pid-lie-0")) as HTMLInputElement;
    expect(first.value).toBe("npx vitest run");
    const folder = screen.getByTestId("buildfarm-cmd-folder-pid-lie-0") as HTMLInputElement;
    expect(folder.value).toBe("Pi-Web/backend");

    // On retire l'étape Libry : seules 2 étapes partent au serveur.
    fireEvent.click(screen.getByTestId("buildfarm-cmd-remove-pid-lie-2"));
    fireEvent.click(screen.getByTestId("buildfarm-save"));

    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    const body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.projets["pid-lie"].commandes).toEqual([
      { nom: "Pi-Web/backend tests (vitest)", commande: "npx vitest run", dossier: "Pi-Web/backend" },
      { nom: "Pi-Web/frontend tests (vitest)", commande: "npx vitest run", dossier: "Pi-Web/frontend" },
    ]);
    // Le projet non configuré n'envoie AUCUNE commande (détection conservée).
    expect(body.projets["pid-a"].commandes).toBeUndefined();
  });

  it("ajout, réordonnancement puis retrait d'une commande", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    await screen.findByTestId("buildfarm-cmd-add-pid-a");

    fireEvent.click(screen.getByTestId("buildfarm-cmd-add-pid-a"));
    fireEvent.change(screen.getByTestId("buildfarm-cmd-name-pid-a-0"), {
      target: { value: "backend" },
    });
    fireEvent.change(screen.getByTestId("buildfarm-cmd-pid-a-0"), {
      target: { value: "npx vitest run" },
    });
    fireEvent.change(screen.getByTestId("buildfarm-cmd-folder-pid-a-0"), {
      target: { value: "backend" },
    });
    fireEvent.click(screen.getByTestId("buildfarm-cmd-add-pid-a"));
    fireEvent.change(screen.getByTestId("buildfarm-cmd-pid-a-1"), { target: { value: "npx tsc --noEmit" } });

    // Monter la 2e étape (▼/▲ via title).
    fireEvent.click(screen.getAllByTitle("Move up")[1]);

    fireEvent.click(screen.getByTestId("buildfarm-save"));
    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    let body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.projets["pid-a"].commandes).toEqual([
      { commande: "npx tsc --noEmit" },
      { nom: "backend", commande: "npx vitest run", dossier: "backend" },
    ]);

    // Retrait de la 1re étape puis nouvel enregistrement.
    fireEvent.click(screen.getByTestId("buildfarm-cmd-remove-pid-a-0"));
    fireEvent.click(screen.getByTestId("buildfarm-save"));
    await waitFor(() => expect(putCalls(mock)).toHaveLength(2));
    body = JSON.parse(String(putCalls(mock)[1][1].body));
    expect(body.projets["pid-a"].commandes).toEqual([
      { nom: "backend", commande: "npx vitest run", dossier: "backend" },
    ]);
  });

  it("« Réinitialiser ce projet » vide les commandes et remet les exclusions par défaut", async () => {
    const mock = stubFetch(
      viewFixture({
        projects: [
          {
            ...viewFixture().projects[0],
            commandes: [{ nom: "x", commande: "echo x" }],
            exclusions: ["node_modules"],
            exclusionsCustom: true,
          },
        ],
      }),
    );
    renderTab();
    await screen.findByTestId("buildfarm-reset-pid-a");
    expect((screen.getByTestId("buildfarm-exclusions-pid-a") as HTMLInputElement).value).toBe("node_modules");

    fireEvent.click(screen.getByTestId("buildfarm-reset-pid-a"));
    expect((screen.getByTestId("buildfarm-exclusions-pid-a") as HTMLInputElement).value).toBe(
      DEFAULT_EXCLUSIONS.join(" "),
    );
    fireEvent.click(screen.getByTestId("buildfarm-save"));

    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    const body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.projets["pid-a"].commandes).toBeUndefined();
    expect(body.projets["pid-a"].exclusions).toEqual(DEFAULT_EXCLUSIONS);
  });
});

describe("BuildfarmTab — délais (délai max + délai par étape)", () => {
  it("affiche les délais du serveur en minutes (20 min = 1200 s)", async () => {
    stubFetch(viewFixture());
    renderTab();
    const timeout = (await screen.findByTestId("buildfarm-timeout-min")) as HTMLInputElement;
    const step = screen.getByTestId("buildfarm-step-timeout-min") as HTMLInputElement;
    await waitFor(() => expect(timeout.value).toBe("20"));
    expect(step.value).toBe("5");
    // Équivalent lisible en secondes
    expect(screen.getAllByText(/that is 1200 s/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/that is 300 s/).length).toBeGreaterThan(0);
  });

  it("modifier les délais → PUT { timeoutSec, stepTimeoutSec } en SECONDES", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    const timeout = (await screen.findByTestId("buildfarm-timeout-min")) as HTMLInputElement;
    await waitFor(() => expect(timeout.value).toBe("20"));

    fireEvent.change(screen.getByTestId("buildfarm-timeout-min"), { target: { value: "10" } });
    fireEvent.change(screen.getByTestId("buildfarm-step-timeout-min"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("buildfarm-save"));

    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    const body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.timeoutSec).toBe(600);
    expect(body.stepTimeoutSec).toBe(180);
    // La vue renvoyée par le serveur est réappliquée (round-trip écran → serveur → écran)
    await waitFor(() => expect((screen.getByTestId("buildfarm-timeout-min") as HTMLInputElement).value).toBe("10"));
  });

  it("délai hors bornes → message d'erreur, AUCUN envoi", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    const timeout = (await screen.findByTestId("buildfarm-timeout-min")) as HTMLInputElement;
    await waitFor(() => expect(timeout.value).toBe("20"));

    fireEvent.change(screen.getByTestId("buildfarm-timeout-min"), { target: { value: "999" } });
    fireEvent.click(screen.getByTestId("buildfarm-save"));
    await waitFor(() =>
      expect(screen.getByText(/Invalid timeout/i)).toBeTruthy(),
    );
    expect(putCalls(mock)).toHaveLength(0);
  });

  it("la variable d'environnement du serveur est signalée (elle reste prioritaire)", async () => {
    stubFetch(viewFixture({ timeoutEnvOverride: true }));
    renderTab();
    await screen.findByTestId("buildfarm-timeout-min");
    expect(screen.getByText(/PIWEB_BUILDFARM_TIMEOUT_MS/)).toBeTruthy();
  });

  it("un refus serveur sur le délai est AFFICHÉ (traduit par son code)", async () => {
    stubFetch(viewFixture(), (body) => {
      // Le serveur refuse (ici forcé pour vérifier l'affichage du code).
      return jsonResponse(
        { error: "invalid buildfarm timeout", code: "SETTINGS_BUILDFARM_TIMEOUT_INVALID" },
        false,
        400,
      );
    });
    renderTab();
    const timeout = (await screen.findByTestId("buildfarm-timeout-min")) as HTMLInputElement;
    await waitFor(() => expect(timeout.value).toBe("20"));
    fireEvent.click(screen.getByTestId("buildfarm-save"));
    await waitFor(() => expect(screen.getByText(/invalid buildfarm timeout/i)).toBeTruthy());
  });
});

describe("BuildfarmTab — délais PAR PROJET (remplacent les délais globaux)", () => {
  it("deux champs par projet ; vide = délai global (placeholder + aide)", async () => {
    stubFetch(viewFixture());
    renderTab();
    const timeout = (await screen.findByTestId(
      "buildfarm-project-timeout-pid-a",
    )) as HTMLInputElement;
    const step = screen.getByTestId("buildfarm-project-step-timeout-pid-a") as HTMLInputElement;
    expect(timeout.value).toBe("");
    expect(step.value).toBe("");
    expect(timeout.placeholder).toBe("global");
    expect(
      screen.getAllByText(/Empty field ⇒ the global timeout applies \(20 min\)/).length,
    ).toBeGreaterThan(0);
  });

  it("affiche les délais propres du projet venus du serveur (60 min = 3600 s)", async () => {
    const fixture = viewFixture();
    fixture.projects[0] = {
      ...fixture.projects[0],
      timeoutSec: 3600,
      stepTimeoutSec: 900,
      effectiveTimeoutSec: 3600,
      effectiveStepTimeoutSec: 900,
    };
    stubFetch(fixture);
    renderTab();
    const timeout = (await screen.findByTestId(
      "buildfarm-project-timeout-pid-a",
    )) as HTMLInputElement;
    await waitFor(() => expect(timeout.value).toBe("60"));
    expect(
      (screen.getByTestId("buildfarm-project-step-timeout-pid-a") as HTMLInputElement).value,
    ).toBe("15");
  });

  it("saisir des minutes envoie les SECONDES du projet ; un projet vide n'envoie rien (global)", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    await screen.findByTestId("buildfarm-project-timeout-pid-a");
    fireEvent.change(screen.getByTestId("buildfarm-project-timeout-pid-a"), {
      target: { value: "45" },
    });
    fireEvent.change(screen.getByTestId("buildfarm-project-step-timeout-pid-a"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByTestId("buildfarm-save"));
    await waitFor(() => expect(putCalls(mock)).toHaveLength(1));
    const body = JSON.parse(String(putCalls(mock)[0][1].body));
    expect(body.projets["pid-a"].timeoutSec).toBe(2700);
    expect(body.projets["pid-a"].stepTimeoutSec).toBe(720);
    // Le projet qui n'a rien saisi hérite du global : aucun champ envoyé.
    expect(body.projets["pid-lie"].timeoutSec).toBeUndefined();
    expect(body.projets["pid-lie"].stepTimeoutSec).toBeUndefined();
  });

  it("valeur de projet hors bornes ⇒ message d'erreur, AUCUN envoi", async () => {
    const mock = stubFetch(viewFixture());
    renderTab();
    await screen.findByTestId("buildfarm-project-timeout-pid-a");
    fireEvent.change(screen.getByTestId("buildfarm-project-timeout-pid-a"), {
      target: { value: "999" },
    });
    fireEvent.click(screen.getByTestId("buildfarm-save"));
    await waitFor(() => expect(screen.getByText(/Invalid project timeout/i)).toBeTruthy());
    expect(putCalls(mock)).toHaveLength(0);
  });

  it("« Réinitialiser ce projet » remet aussi les délais du projet sur le global", async () => {
    const fixture = viewFixture();
    fixture.projects[0] = { ...fixture.projects[0], timeoutSec: 3600, stepTimeoutSec: 900 };
    stubFetch(fixture);
    renderTab();
    const timeout = (await screen.findByTestId(
      "buildfarm-project-timeout-pid-a",
    )) as HTMLInputElement;
    await waitFor(() => expect(timeout.value).toBe("60"));
    fireEvent.click(screen.getByTestId("buildfarm-reset-pid-a"));
    await waitFor(() => expect(timeout.value).toBe(""));
    expect(
      (screen.getByTestId("buildfarm-project-step-timeout-pid-a") as HTMLInputElement).value,
    ).toBe("");
  });

  it("exclusions propres au projet ⇒ avertissement « elles remplacent les défauts »", async () => {
    const fixture = viewFixture();
    fixture.projects[0] = { ...fixture.projects[0], exclusionsCustom: true };
    stubFetch(fixture);
    renderTab();
    await screen.findByTestId("buildfarm-project-timeout-pid-a");
    expect(screen.getByText(/REPLACES the default list/i)).toBeTruthy();
  });
});
