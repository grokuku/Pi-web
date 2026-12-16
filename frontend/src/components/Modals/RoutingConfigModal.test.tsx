// @vitest-environment jsdom
/**
 * Tests de RoutingConfigModal — le sélecteur de niveau de réflexion d'une
 * catégorie doit suivre le modèle choisi pour cette catégorie :
 *  - modèle déclarant des niveaux (reasoningLevels) → SEULS ces niveaux + « défaut » ;
 *  - catégorie sur « défaut » / modèle introuvable → TOUS les niveaux (repli) ;
 *  - thinkingLevel enregistré devenu indisponible → ramené au « défaut » (clamp).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { RoutingConfigModal } from "./RoutingConfigModal";
import type { RegisteredModel, RoutingConfig } from "../../types";

function makeModel(overrides: Partial<RegisteredModel> = {}): RegisteredModel {
  return {
    id: "m1",
    providerId: "p1",
    modelId: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    isDefault: true,
    reasoning: true,
    vision: false,
    contextWindow: 128000,
    maxTokens: 16384,
    reasoningLevels: ["off", "low", "high", "max"],
    reasoningDefault: "high",
    ...overrides,
  };
}

function renderModal(models: RegisteredModel[], config: RoutingConfig | null = null) {
  return render(
    <I18nProvider>
      <RoutingConfigModal
        onClose={vi.fn()}
        onSave={vi.fn(async () => {})}
        models={models}
        providers={[]}
        config={config}
      />
    </I18nProvider>,
  );
}

/** Sélecteur de réflexion de la catégorie « Trivial » (aria-label i18n). */
function trivialThinkingSelect(): HTMLSelectElement {
  return screen.getByLabelText(/Thinking level.*Trivial/) as HTMLSelectElement;
}

/** Sélecteur de MODÈLE de la catégorie « Trivial » (1er combobox de la modale). */
function trivialModelSelect(): HTMLSelectElement {
  return screen.getAllByRole("combobox")[0] as HTMLSelectElement;
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en");
  // ModalDialog utilise useMediaQuery → jsdom ne fournit pas matchMedia.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("RoutingConfigModal — niveaux calculés par modèle", () => {
  it("sans modèle choisi → repli sur TOUS les niveaux (default + 7)", () => {
    renderModal([makeModel()]);
    const options = within(trivialThinkingSelect()).getAllByRole("option");
    expect(options).toHaveLength(1 + 7);
    expect(options[0].textContent).toContain("Default");
  });

  it("modèle déclarant ['off','low','high','max'] → 4 niveaux + défaut, sans medium/xhigh", () => {
    renderModal([makeModel()], {
      enabled: true,
      trivial: { modelId: "m1" },
      standard: { modelId: null },
      complex: { modelId: null },
      review: { modelId: null },
      reviewRiskThreshold: 0.5,
      confidenceThreshold: 0.5,
    } as RoutingConfig);

    const select = trivialThinkingSelect();
    expect(within(select).getAllByRole("option")).toHaveLength(1 + 4);
    expect(within(select).queryByRole("option", { name: "medium" })).toBeNull();
    expect(within(select).queryByRole("option", { name: "very high" })).toBeNull();
    expect(within(select).getByRole("option", { name: "low" })).toBeTruthy();
  });

  it("changer le modèle de la catégorie met à jour les niveaux proposés", () => {
    renderModal([makeModel()]);
    // Au départ : tous les niveaux (catégorie sur défaut).
    expect(within(trivialThinkingSelect()).getAllByRole("option")).toHaveLength(1 + 7);

    fireEvent.change(trivialModelSelect(), { target: { value: "m1" } });

    const select = trivialThinkingSelect();
    expect(within(select).getAllByRole("option")).toHaveLength(1 + 4);
    expect(within(select).queryByRole("option", { name: "medium" })).toBeNull();
  });

  it("thinkingLevel enregistré devenu indisponible → ramené au « défaut » (clamp)", () => {
    renderModal([makeModel()], {
      enabled: true,
      // « medium » n'est PAS déclaré par le modèle → doit être clampé.
      trivial: { modelId: "m1", thinkingLevel: "medium" },
      standard: { modelId: null },
      complex: { modelId: null },
      review: { modelId: null },
      reviewRiskThreshold: 0.5,
      confidenceThreshold: 0.5,
    } as RoutingConfig);

    expect(trivialThinkingSelect().value).toBe("");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Classifieur de triage : TYPE (« chat » ou « system-one ») + modèle dédié.
// Exigence : configurable DANS L'INTERFACE, en français, pleine largeur, avec
// un libellé clair — et les deux classifieurs doivent avoir leur PROPRE modèle.
//
// NOTE i18n : ce fichier rend la modale en ANGLAIS (`pi-web-language: en`),
// les libellés du bloc classifieur viennent de `routingModal.classifier.*`
// (voir fr.ts pour les libellés français).
// ─────────────────────────────────────────────────────────────────────────────

/** Select du TYPE de classifieur (aria-label dédié). */
function classifierTypeSelect(): HTMLSelectElement {
  return screen.getByLabelText("Triage classifier type") as HTMLSelectElement;
}

function renderModalWithSave(models: RegisteredModel[], config: RoutingConfig | null = null) {
  const onSave = vi.fn(async (_routing: RoutingConfig) => {});
  render(
    <I18nProvider>
      <RoutingConfigModal
        onClose={vi.fn()}
        onSave={onSave}
        models={models}
        providers={[]}
        config={config}
      />
    </I18nProvider>,
  );
  return { onSave };
}

describe("RoutingConfigModal — classifieur System One", () => {
  it("le type de classifieur est exposé dans l'interface (libellé i18n, 2 options)", () => {
    renderModal([makeModel()]);
    const select = classifierTypeSelect();
    expect(select).toBeTruthy();
    const options = within(select).getAllByRole("option");
    expect(options.map(o => o.getAttribute("value"))).toEqual(["chat", "system-one"]);
    expect(options[0].textContent).toContain("Chat");
    expect(options[1].textContent).toContain("System One");
    // Par défaut : chat → le modèle du classifieur chat reste affiché.
    expect(select.value).toBe("chat");
    expect(screen.getByLabelText(/Chat classifier model/)).toBeTruthy();
  });

  it("choisir « system-one » fait apparaître le champ de modèle DÉDIÉ (distinct du chat)", () => {
    renderModal([makeModel()]);
    expect(screen.queryByLabelText(/Decision model \(System One\)/)).toBeNull();

    fireEvent.change(classifierTypeSelect(), { target: { value: "system-one" } });

    expect(screen.getByLabelText(/Decision model \(System One\)/)).toBeTruthy();
    // Le champ du classifieur chat disparaît : aucun mélange des deux modèles.
    expect(screen.queryByLabelText(/Chat classifier model/)).toBeNull();
  });

  it("enregistrer conserve le type ET les deux modèles séparément", async () => {
    const clef = makeModel({ id: "p2__clef", providerId: "p2", modelId: "clef", name: "clef" });
    const cheap = makeModel({ id: "m1", name: "DeepSeek V4.1 Flash" });
    const { onSave } = renderModalWithSave([clef, cheap], {
      enabled: true,
      trivial: { modelId: null },
      standard: { modelId: null },
      complex: { modelId: null },
      review: { modelId: null },
      reviewRiskThreshold: 0.5,
      confidenceThreshold: 0.5,
      classifierModelId: "m1",
      classifierType: "system-one",
      systemOneModelId: "p2__clef",
    } as RoutingConfig);

    fireEvent.click(screen.getByRole("button", { name: /Enregistrer/ }));

    await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0];
    expect(saved.classifierType).toBe("system-one");
    expect(saved.systemOneModelId).toBe("p2__clef");
    expect(saved.classifierModelId).toBe("m1"); // le classifieur chat est intact
  });

  it("config historique (sans les nouveaux champs) → chat / aucun modèle System One", async () => {
    const { onSave } = renderModalWithSave([makeModel()], {
      enabled: true,
      trivial: { modelId: null },
      standard: { modelId: null },
      complex: { modelId: null },
      review: { modelId: null },
      reviewRiskThreshold: 0.5,
      confidenceThreshold: 0.5,
      classifierModelId: null,
    } as RoutingConfig);

    expect(classifierTypeSelect().value).toBe("chat");
    fireEvent.click(screen.getByRole("button", { name: /Enregistrer/ }));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0];
    expect(saved.classifierType).toBe("chat");
    expect(saved.systemOneModelId).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Seuil de confiance SÉPARÉ pour System One (défaut 0,35).
// La confiance d'un `choice` à 4 options plafonne bas (0,119 → 0,858 mesurés) :
// le seuil du chat (0,6) jetterait la majorité des décisions justes.
// ─────────────────────────────────────────────────────────────────────────────

/** Slider du seuil de confiance System One. */
function systemOneThresholdSlider(): HTMLInputElement {
  return screen.getByLabelText("Confidence threshold (System One)") as HTMLInputElement;
}

/** Slider historique du seuil de confiance (classifieur chat).
 *  Ce fichier force « en » : le libellé vient de routingModal.thresholds.minConfidenceTitle. */
function chatThresholdLabel(): HTMLElement | null {
  return screen.queryByText("🎯 Minimum confidence");
}

describe("RoutingConfigModal — seuil de confiance System One", () => {
  it("en Chat : le champ existant reste affiché, le champ System One est absent", () => {
    renderModal([makeModel()]);
    expect(chatThresholdLabel()).not.toBeNull();
    expect(screen.queryByLabelText("Confidence threshold (System One)")).toBeNull();
  });

  it("en System One : le champ apparaît (défaut 0,35) et le seuil du chat disparaît", () => {
    renderModal([makeModel()]);
    fireEvent.change(classifierTypeSelect(), { target: { value: "system-one" } });

    const slider = systemOneThresholdSlider();
    expect(slider.value).toBe("0.35");
    expect(screen.getByText(/Confidence threshold \(System One\)/)).toBeTruthy();
    // Le seuil du chat n'est plus proposé : un seul seuil affiché à la fois.
    expect(chatThresholdLabel()).toBeNull();
  });

  it("l'aide du seuil System One suit la langue de l'interface (en)", () => {
    renderModal([makeModel()]);
    fireEvent.change(classifierTypeSelect(), { target: { value: "system-one" } });
    expect(
      screen.getByText(/Lower = more decisions made by the model/),
    ).toBeTruthy();
    expect(screen.getByText(/the risk threshold protects independently/)).toBeTruthy();
  });

  it("la valeur réglée est PERSISTÉE à l'enregistrement, seuil du chat inchangé", async () => {
    const { onSave } = renderModalWithSave([makeModel()], {
      enabled: true,
      trivial: { modelId: null },
      standard: { modelId: null },
      complex: { modelId: null },
      review: { modelId: null },
      reviewRiskThreshold: 0.5,
      confidenceThreshold: 0.6,
      classifierModelId: null,
      classifierType: "system-one",
      systemOneModelId: null,
    } as RoutingConfig);

    fireEvent.change(systemOneThresholdSlider(), { target: { value: "0.15" } });
    expect(systemOneThresholdSlider().value).toBe("0.15");

    fireEvent.click(screen.getByRole("button", { name: /Enregistrer/ }));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0];
    expect(saved.systemOneConfidenceThreshold).toBe(0.15);
    expect(saved.confidenceThreshold).toBe(0.6); // non régressé
  });

  it("config sans le champ → 0,35 par défaut ; valeur hors bornes → 0,35", () => {
    renderModal([makeModel()], {
      enabled: true,
      trivial: { modelId: null },
      standard: { modelId: null },
      complex: { modelId: null },
      review: { modelId: null },
      reviewRiskThreshold: 0.5,
      confidenceThreshold: 0.6,
      classifierModelId: null,
      classifierType: "system-one",
      systemOneModelId: null,
    } as RoutingConfig);
    expect(systemOneThresholdSlider().value).toBe("0.35");
    cleanup();

    renderModal([makeModel()], {
      enabled: true,
      trivial: { modelId: null },
      standard: { modelId: null },
      complex: { modelId: null },
      review: { modelId: null },
      reviewRiskThreshold: 0.5,
      confidenceThreshold: 0.6,
      classifierModelId: null,
      classifierType: "system-one",
      systemOneModelId: null,
      systemOneConfidenceThreshold: 7,
    } as RoutingConfig);
    expect(systemOneThresholdSlider().value).toBe("0.35");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// « Appliquer à d'autres routings » : le point d'entrée du panneau.
// La mécanique complète (portée, prévisualisation, confirmation, modèles
// absents) est testée dans RoutingApplyPanel.test.tsx.
// ─────────────────────────────────────────────────────────────────────────────
describe("RoutingConfigModal — entrée « appliquer à d'autres projets »", () => {
  it("sans projet source (projectId absent) → aucune action large n'est proposée", () => {
    renderModal([makeModel()]);
    expect(screen.queryByRole("button", { name: /Apply to other project/ })).toBeNull();
  });

  it("avec un projet source → bouton présent, qui OUVRE un panneau (aucune écriture directe)", async () => {
    const calls: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        calls.push(JSON.parse(String(init?.body ?? "{}")));
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({
            dryRun: true,
            sourceProjectId: "p1",
            scope: "all-except-current",
            targets: [{ id: "p2", name: "Other", storage: "local" }],
            skipped: [{ id: "p1", name: "Current", reason: "source" }],
            warnings: [],
            totalProjects: 2,
            otherProjects: 1,
            sourceIsLinked: false,
            candidates: [],
            linkedSubprojectIds: [],
            applied: [],
          }),
        } as unknown as Response;
      }),
    );

    render(
      <I18nProvider>
        <RoutingConfigModal
          onClose={vi.fn()}
          onSave={vi.fn(async () => {})}
          models={[makeModel()]}
          providers={[]}
          config={null}
          projectId="p1"
        />
      </I18nProvider>,
    );

    const open = screen.getByRole("button", { name: /Apply to other project/ });
    // Un simple clic sur ce bouton ne doit RIEN écrire : il ouvre le panneau.
    expect(calls).toHaveLength(0);
    fireEvent.click(open);
    expect(await screen.findByText("1 project(s) will receive these settings:")).toBeTruthy();
    // Seule une PRÉVISUALISATION a été demandée à ce stade.
    expect(calls).toHaveLength(1);
    expect(calls[0].dryRun).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// F07 (révisé) — UN SEUL contrôle pour « routage activé ».
// L'interrupteur `enabled` de cette modale a été RETIRÉ : il faisait doublon avec
// l'interrupteur ROUTING de la barre du haut et pouvait le contredire (« actif »
// en haut alors que la config était coupée ici). Il ne reste qu'une indication en
// LECTURE SEULE ; le champ `routing.enabled` reste dans les données (le moteur le
// lit) mais n'est plus modifiable depuis la modale.
// ─────────────────────────────────────────────────────────────────────────────
describe("RoutingConfigModal — « routage activé » en LECTURE SEULE (plus d'interrupteur)", () => {
  it("n'expose AUCUN interrupteur pour `enabled`", () => {
    renderModal([makeModel()], null);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("switch", { name: "Routing enabled" })).toBeNull();
  });

  it("affiche une indication de lecture seule qui renvoie à la barre du haut", () => {
    renderModal([makeModel()], null);
    const badge = screen.getByTestId("routing-enabled-readonly");
    // `config` null → `enabled` par défaut = true → ACTIVÉ.
    expect(badge.textContent).toBe("ON");
    expect(screen.getByText("Routing set from the top bar")).toBeTruthy();
    expect(screen.getByText(/the ROUTING switch in the top bar/i)).toBeTruthy();
  });

  it("suit l'ÉTAT EFFECTIF fourni par la barre du haut (routingActive=false)", () => {
    render(
      <I18nProvider>
        <RoutingConfigModal
          onClose={vi.fn()}
          onSave={vi.fn(async () => {})}
          models={[makeModel()]}
          providers={[]}
          config={null}
          routingActive={false}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("routing-enabled-readonly").textContent).toBe("OFF");
    // L'explication dit aussi que rien n'est routé tant que l'interrupteur est éteint.
    expect(screen.getByText(/Routing only applies in harness mode/i)).toBeTruthy();
  });

  it("l'enregistrement CONSERVE `enabled` tel quel (aucune contradiction possible)", async () => {
    const onSave = vi.fn(async () => {});
    render(
      <I18nProvider>
        <RoutingConfigModal
          onClose={vi.fn()}
          onSave={onSave}
          models={[makeModel()]}
          providers={[]}
          config={{
            enabled: true,
            trivial: { modelId: null },
            standard: { modelId: null },
            complex: { modelId: null },
            review: { modelId: null },
            reviewRiskThreshold: 0.5,
            confidenceThreshold: 0.5,
          } as RoutingConfig}
          // La barre du haut dit « off » : la modale ne doit PAS réarmer le routage.
          routingActive={false}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await screen.findByTestId("routing-enabled-readonly");
    expect(onSave).toHaveBeenCalledTimes(1);
    // La valeur enregistrée est celle de la CONFIG (true) : la modale ne touche
    // pas au réglage, elle ne fait que l'afficher.
    expect((onSave.mock.calls[0] as any)[0].enabled).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Repli EXPLICITE d'une catégorie laissée sur « Vide » : le MODÈLE PAR DÉFAUT
// du projet (`projectModes[<id>].code.modelId`) est affiché avec son NOM RÉEL,
// et l'absence de modèle par défaut est dite explicitement.
// ─────────────────────────────────────────────────────────────────────────────
describe("RoutingConfigModal — « Vide → modèle par défaut » (nom réel)", () => {
  const CATEGORIES = ["trivial", "standard", "complex", "review"] as const;

  function renderWithDefault(defaultModelId: string | null, config: RoutingConfig | null = null) {
    return render(
      <I18nProvider>
        <RoutingConfigModal
          onClose={vi.fn()}
          onSave={vi.fn(async () => {})}
          models={[makeModel(), makeModel({ id: "m2", name: "Qwen4 Balanced" })]}
          providers={[]}
          config={config}
          defaultModelId={defaultModelId}
        />
      </I18nProvider>,
    );
  }

  it("chaque catégorie affiche le nom RÉEL du modèle par défaut (pas un libellé générique)", () => {
    renderWithDefault("m2");
    for (const cat of CATEGORIES) {
      const line = screen.getByTestId(`category-default-${cat}`);
      expect(line.textContent).toContain("Empty → default model: Qwen4 Balanced");
    }
  });

  it("catégorie VIDE → le repli est marqué comme APPLIQUÉ (surligné)", () => {
    renderWithDefault("m2");
    const line = screen.getByTestId("category-default-standard");
    expect(line.textContent).toContain("(applied)");
    expect(line.className).toContain("text-hacker-accent");
  });

  it("catégorie AVEC modèle → le repli est rappelé mais pas marqué appliqué", () => {
    renderWithDefault("m2", { trivial: { modelId: "m2" } } as unknown as RoutingConfig);
    const line = screen.getByTestId("category-default-trivial");
    expect(line.textContent).toContain("Empty → default model: Qwen4 Balanced");
    expect(line.textContent).not.toContain("(applied)");
    expect(line.className).toContain("text-hacker-text-dim/80");
  });

  it("AUCUN modèle par défaut → la catégorie vide est signalée comme inutilisable", () => {
    renderWithDefault(null);
    const line = screen.getByTestId("category-default-complex");
    expect(line.textContent).toContain("No default model defined — this category cannot work");
    expect(line.className).toContain("text-hacker-error");
  });
});
