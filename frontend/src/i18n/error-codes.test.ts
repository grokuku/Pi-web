// ── Erreurs serveur : traduction PAR CODE (doctrine docs/api-errors.md) ──────
// Contrat vérifié ici :
//   - code CONNU → texte traduit dans la langue courante (fr / en) ;
//   - code INCONNU → repli sur le texte `error` du serveur (jamais de vide) ;
//   - erreur SANS code → texte `error` du serveur (comportement historique) ;
//   - tout code de la table a bien une clé des DEUX côtés (fr.ts / en.ts),
//     et la table reste un mapping code → clé i18n (aucune chaîne en dur).
import { describe, expect, it, vi, afterEach } from "vitest";
import { getT } from "./index";
import { fr } from "./fr";
import { en } from "./en";
import { ERROR_CODE_KEYS, errorCodeKey, resolveServerError, translateErrorCode } from "./error-codes";
import { parseJsonResponse, type ApiErrorLabels } from "../utils/api";

const LABELS: ApiErrorLabels = { sessionExpired: "session expirée", serverError: (s) => `HTTP ${s}` };

/** Valeur d'une clé pointée dans un dictionnaire. */
function valueAt(tree: unknown, path: string): unknown {
  return path.split(".").reduce<any>((cur, part) => (cur == null ? undefined : cur[part]), tree);
}

afterEach(() => vi.unstubAllGlobals());

describe("error-codes — table code → clé i18n", () => {
  it("les codes sont en MAJUSCULES_TIRETS_BAS et les valeurs sont des clés pointées", () => {
    const entries = Object.entries(ERROR_CODE_KEYS);
    expect(entries.length).toBeGreaterThan(30);
    for (const [code, key] of entries) {
      expect(code, `code mal formé : ${code}`).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(key, `clé mal formée pour ${code}`).toMatch(/^error\.([a-zA-Z0-9_]+\.)*[a-zA-Z0-9_]+$/);
    }
  });

  it("chaque code de la table existe dans fr.ts ET en.ts (et pas seulement d'un côté)", () => {
    for (const [code, key] of Object.entries(ERROR_CODE_KEYS)) {
      expect(typeof valueAt(fr, key), `fr manquant pour ${code} (${key})`).toBe("string");
      expect(typeof valueAt(en, key), `en manquant pour ${code} (${key})`).toBe("string");
    }
  });

  it("aucune valeur de traduction n'est vide ni un code technique", () => {
    for (const code of Object.keys(ERROR_CODE_KEYS)) {
      const key = ERROR_CODE_KEYS[code];
      for (const lang of ["fr", "en"] as const) {
        const value = valueAt(lang === "fr" ? fr : en, key) as string;
        expect(value.trim().length, `${lang} vide pour ${code}`).toBeGreaterThan(3);
      }
    }
  });
});

describe("translateErrorCode / resolveServerError", () => {
  it("code connu en français → texte français (et pas le texte anglais)", () => {
    const t = getT("fr");
    const out = resolveServerError(t, {
      error: "API key required for Google Gemini",
      code: "PROVIDER_KEY_MISSING",
    });
    expect(out).toBe(toFrench("error.server.provider.keyMissing"));
    expect(out).not.toBe("API key required for Google Gemini");
  });

  it("code connu en anglais → texte anglais du serveur (inchangé)", () => {
    const t = getT("en");
    const out = resolveServerError(t, {
      error: "API key required for Google Gemini",
      code: "PROVIDER_KEY_MISSING",
    });
    expect(out).toBe("API key required for Google Gemini");
  });

  it("code inconnu → repli sur le texte `error` du serveur", () => {
    const t = getT("fr");
    const out = resolveServerError(t, {
      error: "Something odd happened",
      code: "SOME_FUTURE_CODE",
    });
    expect(out).toBe("Something odd happened");
    expect(errorCodeKey("SOME_FUTURE_CODE")).toBeUndefined();
    expect(translateErrorCode(t, "SOME_FUTURE_CODE")).toBeUndefined();
  });

  it("corps vide / null → repli fourni par l'appelant (jamais « undefined »)", () => {
    const t = getT("fr");
    expect(resolveServerError(t, null, "Échec de la connexion")).toBe("Échec de la connexion");
    expect(resolveServerError(t, {}, "Échec de la connexion")).toBe("Échec de la connexion");
    expect(resolveServerError(t, { error: "   " }, "Échec de la connexion")).toBe("Échec de la connexion");
  });

  it("un code hérité du prototype (toString…) n'est jamais considéré comme connu", () => {
    const t = getT("fr");
    expect(errorCodeKey("toString")).toBeUndefined();
    expect(resolveServerError(t, { error: "raw", code: "toString" })).toBe("raw");
  });

  it("les codes traduits couvrent le test de connexion des fournisseurs", () => {
    const t = getT("fr");
    expect(resolveServerError(t, { error: "Blocked private address: 10.0.0.5", code: "PROVIDER_TEST_BLOCKED_PRIVATE" })).toBe(
      toFrench("error.server.provider.testBlockedPrivate"),
    );
    expect(resolveServerError(t, { error: "HTTP 502: bad gateway", code: "PROVIDER_TEST_HTTP_ERROR" })).toBe(
      toFrench("error.server.provider.testHttpError"),
    );
  });
});

describe("parseJsonResponse — intégration de la doctrine", () => {
  function fakeRes(status: number, body: unknown): Response {
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => body,
    } as unknown as Response;
  }

  it("réponse d'erreur avec code connu → message traduit dans la langue courante", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "fr", setItem: () => {}, removeItem: () => {} });
    const res = fakeRes(400, { error: "Provider not found", code: "PROVIDER_NOT_FOUND" });
    await expect(parseJsonResponse(res, LABELS)).rejects.toThrow(toFrench("error.server.provider.notFound"));
  });

  it("réponse d'erreur avec code inconnu → message brut du serveur", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "fr", setItem: () => {}, removeItem: () => {} });
    const res = fakeRes(400, { error: "some raw server text", code: "NOT_A_KNOWN_CODE" });
    await expect(parseJsonResponse(res, LABELS)).rejects.toThrow("some raw server text");
  });

  it("réponse d'erreur SANS code → message brut du serveur (comportement inchangé)", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "fr", setItem: () => {}, removeItem: () => {} });
    const res = fakeRes(409, { error: "Git is locked." });
    await expect(parseJsonResponse(res, LABELS)).rejects.toThrow("Git is locked.");
  });
});

/** Valeur française attendue pour une clé (lue dans le dictionnaire, jamais recopiée). */
function toFrench(key: string): string {
  const value = valueAt(fr, key);
  if (typeof value !== "string") throw new Error(`clé fr introuvable : ${key}`);
  return value;
}
