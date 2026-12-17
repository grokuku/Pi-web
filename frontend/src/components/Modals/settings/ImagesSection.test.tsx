// @vitest-environment jsdom
/**
 * Tests — ImagesSection (réglages du générateur d'images ComfyUI).
 *
 * Contrat verrouillé, identique aux blocs Libry/WebClaw/Tavily :
 *  - la clé API n'est JAMAIS préremplie et n'est PAS envoyée au PUT quand le
 *    champ est vide (keep-if-absent) ;
 *  - le délai est saisi en SECONDES et envoyé en MILLISECONDES ;
 *  - un échec d'enregistrement (res.ok === false) est signalé (jamais de
 *    « enregistré » silencieux) ;
 *  - « Tester la connexion » envoie les valeurs saisies et laisse son résultat
 *    affiché (succès, ou cause d'échec traduite par `code`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import ImagesSection from "./ImagesSection";

vi.mock("../../../utils/holaf-toast", () => ({ toast: vi.fn() }));
import { toast } from "../../../utils/holaf-toast";

const PUBLIC_CONFIG = {
  url: "http://127.0.0.1:8188",
  hasApiKey: true,
  apiKeyPreview: "••••abcd",
  timeoutMs: 900_000,
  outputDir: "assets/images",
  urlFromEnv: false,
  apiKeyFromEnv: false,
  timeoutFromEnv: false,
  outputDirFromEnv: false,
};

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

/** GET → `get`, PUT → `put`, POST /test → `test`. */
function stubFetch(opts: { get?: unknown; put?: unknown; putOk?: boolean; putStatus?: number; test?: unknown; testOk?: boolean; testStatus?: number }) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/test")) {
      return jsonResponse(opts.test, opts.testOk !== false, opts.testStatus ?? 200);
    }
    if (init?.method === "PUT") {
      return jsonResponse(opts.put, opts.putOk !== false, opts.putStatus ?? 200);
    }
    return jsonResponse(opts.get);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function bodies(mock: ReturnType<typeof vi.fn>, method: string): any[] {
  return mock.mock.calls
    .filter((c: any[]) => c[1]?.method === method)
    .map((c: any[]) => (c[1].body ? JSON.parse(c[1].body) : null));
}

function renderSection() {
  return render(
    <I18nProvider>
      <ImagesSection />
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem("pi-web-language", "en"); // libellés déterministes
  (toast as unknown as ReturnType<typeof vi.fn>).mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImagesSection", () => {
  it("charge la config : URL, clé jamais préremplie (aperçu masqué), délai en secondes, sous-dossier", async () => {
    const mock = stubFetch({ get: PUBLIC_CONFIG });
    renderSection();

    await screen.findByDisplayValue("http://127.0.0.1:8188");
    const key = screen.getByTestId("images-api-key") as HTMLInputElement;
    expect(key.value).toBe(""); // jamais préremplie
    expect(key.placeholder).toBe("••••abcd"); // aperçu masqué seul
    expect((screen.getByTestId("images-timeout") as HTMLInputElement).value).toBe("900");
    expect((screen.getByTestId("images-output-dir") as HTMLInputElement).value).toBe("assets/images");
    expect(mock.mock.calls[0][0]).toBe("/api/images/config");
  });

  it("enregistre : PUT avec timeoutMs en millisecondes et SANS apiKey (champ vide = clé conservée)", async () => {
    const mock = stubFetch({
      get: PUBLIC_CONFIG,
      put: { ...PUBLIC_CONFIG, timeoutMs: 600_000, outputDir: "assets/renders" },
    });
    renderSection();
    await screen.findByDisplayValue("http://127.0.0.1:8188");

    fireEvent.change(screen.getByTestId("images-timeout"), { target: { value: "600" } });
    fireEvent.change(screen.getByTestId("images-output-dir"), { target: { value: "assets/renders" } });
    fireEvent.click(screen.getByText("SAVE"));

    await waitFor(() => expect(bodies(mock, "PUT").length).toBe(1));
    expect(bodies(mock, "PUT")[0]).toEqual({
      url: "http://127.0.0.1:8188",
      outputDir: "assets/renders",
      timeoutMs: 600_000,
    });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const key = screen.getByTestId("images-api-key") as HTMLInputElement;
    expect(key.value).toBe("");
  });

  it("une clé saisie est envoyée au PUT, puis le champ est vidé (jamais réaffichée)", async () => {
    const mock = stubFetch({
      get: PUBLIC_CONFIG,
      put: { ...PUBLIC_CONFIG, apiKeyPreview: "••••wxyz" },
    });
    renderSection();
    await screen.findByDisplayValue("http://127.0.0.1:8188");

    fireEvent.change(screen.getByTestId("images-api-key"), { target: { value: "comfy_secret_wxyz" } });
    fireEvent.click(screen.getByText("SAVE"));

    await waitFor(() => expect(bodies(mock, "PUT").length).toBe(1));
    expect(bodies(mock, "PUT")[0].apiKey).toBe("comfy_secret_wxyz");
    const key = screen.getByTestId("images-api-key") as HTMLInputElement;
    await waitFor(() => expect(key.value).toBe(""));
    expect(key.placeholder).toBe("••••wxyz");
  });

  it("échec serveur à l'enregistrement (400 + code) → message d'erreur traduit, jamais « enregistré »", async () => {
    stubFetch({
      get: PUBLIC_CONFIG,
      put: { error: "Blocked address", code: "IMAGES_URL_BLOCKED" },
      putOk: false,
      putStatus: 400,
    });
    renderSection();
    await screen.findByDisplayValue("http://127.0.0.1:8188");

    fireEvent.click(screen.getByText("SAVE"));

    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [message, kind] = (toast as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(kind).toBe("error");
    expect(message).toBe("Blocked link-local address: use a local or private address.");
  });

  it("« Tester la connexion » succès : envoie les valeurs saisies et affiche un résultat PERSISTANT", async () => {
    const mock = stubFetch({
      get: PUBLIC_CONFIG,
      test: { ok: true, durationMs: 42, version: "0.3.40", devices: ["cuda:0"] },
    });
    renderSection();
    await screen.findByDisplayValue("http://127.0.0.1:8188");

    fireEvent.click(screen.getByTestId("images-test"));

    const result = await screen.findByTestId("images-test-result");
    expect(result.textContent).toContain("Connected to ComfyUI 0.3.40");
    // Les valeurs SAISIES sont envoyées (la clé n'est pas renvoyée : omise ici).
    expect(bodies(mock, "POST")[0]).toEqual({ url: "http://127.0.0.1:8188" });
    // Le résultat reste affiché après l'appel.
    expect(screen.getByTestId("images-test-result")).toBeTruthy();
  });

  it("« Tester la connexion » échec (ok:false + code) → cause traduite, résultat persistant", async () => {
    stubFetch({
      get: PUBLIC_CONFIG,
      test: { ok: false, durationMs: 10, error: "ComfyUI unreachable", code: "IMAGES_TEST_UNREACHABLE" },
    });
    renderSection();
    await screen.findByDisplayValue("http://127.0.0.1:8188");

    fireEvent.click(screen.getByTestId("images-test"));

    const result = await screen.findByTestId("images-test-result");
    expect(result.textContent).toContain("ComfyUI server unreachable");
  });

  it("« Tester la connexion » refus de la route (400 + code) → cause traduite", async () => {
    stubFetch({
      get: PUBLIC_CONFIG,
      test: { error: "Blocked", code: "IMAGES_URL_BLOCKED" },
      testOk: false,
      testStatus: 400,
    });
    renderSection();
    await screen.findByDisplayValue("http://127.0.0.1:8188");

    fireEvent.click(screen.getByTestId("images-test"));

    const result = await screen.findByTestId("images-test-result");
    expect(result.textContent).toContain("Blocked link-local address");
  });

  it("signale les valeurs gérées par l'environnement", async () => {
    stubFetch({
      get: { ...PUBLIC_CONFIG, urlFromEnv: true, apiKeyFromEnv: true, timeoutFromEnv: true, outputDirFromEnv: true },
    });
    renderSection();

    await screen.findByDisplayValue("http://127.0.0.1:8188");
    expect(screen.getAllByText("Managed by environment").length).toBe(4);
  });
});
