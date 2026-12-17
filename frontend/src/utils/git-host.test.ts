import { describe, expect, it } from "vitest";
import { hostFromRemoteUrl, sanitizeRemoteUrl } from "./git-host";

describe("hostFromRemoteUrl — clé du store d'identifiants (hôte, pas dépôt)", () => {
  it("HTTPS : hostname seul, en minuscules", () => {
    expect(hostFromRemoteUrl("https://github.com/owner/repo.git")).toBe("github.com");
    expect(hostFromRemoteUrl("https://GitHub.com/owner/repo")).toBe("github.com");
  });

  it("SSH : scp-like et ssh://", () => {
    expect(hostFromRemoteUrl("git@github.com:owner/repo.git")).toBe("github.com");
    expect(hostFromRemoteUrl("ssh://git@gitlab.example.com:2222/owner/repo.git")).toBe("gitlab.example.com");
  });

  it("valeur vide ou illisible → null (aucune action globale proposée)", () => {
    expect(hostFromRemoteUrl("")).toBeNull();
    expect(hostFromRemoteUrl(null)).toBeNull();
    expect(hostFromRemoteUrl(undefined)).toBeNull();
    expect(hostFromRemoteUrl("pas une url")).toBeNull();
  });
});

// ── Nettoyage des identifiants embarqués (LOT A) ────────────────────────────
// Un utilisateur colle parfois l'URL complète : https://user:glpat-xxx@host/…
// Sans nettoyage, le jeton part dans `git.remote` (projects.json, logs) et
// l'URL affichée dans le formulaire le laisse à l'écran.
describe("sanitizeRemoteUrl — aucun identifiant ne reste dans l'URL", () => {
  it("retire user:token et user seul", () => {
    expect(sanitizeRemoteUrl("https://user:tok@gitlab.example.fr/g/p.git")).toBe(
      "https://gitlab.example.fr/g/p.git",
    );
    expect(sanitizeRemoteUrl("https://user@github.com/o/r.git")).toBe("https://github.com/o/r.git");
  });

  it("mot de passe contenant un @ : on coupe jusqu'au DERNIER @ de l'autorité", () => {
    expect(sanitizeRemoteUrl("https://user:pa@ss@host.fr/path")).toBe("https://host.fr/path");
  });

  it("URL sans identifiants et URL SSH : inchangées", () => {
    expect(sanitizeRemoteUrl("https://github.com/o/r.git")).toBe("https://github.com/o/r.git");
    expect(sanitizeRemoteUrl("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
    expect(sanitizeRemoteUrl("")).toBe("");
  });
});
