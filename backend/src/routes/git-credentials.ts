import { Router, type Response } from "express";
import type { Request } from "../utils/http-types.js";
import { credentialStore } from "../projects/credential-store.js";
import { hostFromRemoteUrl } from "../projects/git.js";
import { defaultUsernameForHost } from "../projects/remote-url.js";

/**
 * Identifiants git PAR HÔTE (sans dépôt).
 *
 * Pourquoi ces routes existent (en plus de `POST/DELETE /api/projects/:id/git/credentials`) :
 * le credentialStore est indexé par HOSTNAME (« github.com »), pas par dépôt.
 * Un seul jeton couvre donc TOUS les dépôts du même hôte. Or les routes par
 * projet exigent un projet enregistré ET un `origin` lisible : impossible
 * d'enregistrer un jeton AVANT le clone (le clone échoue faute de jeton →
 * pas d'`origin` → `GIT_REMOTE_HOST_UNKNOWN`). C'était une boucle fermée.
 *
 *   POST /api/git-credentials/:host  → jeton pour un hôte connu d'avance
 *   POST /api/git-credentials        → même chose, l'hôte est DÉRIVÉ du remote
 *   GET  /api/git-credentials/hosts  → hôtes ayant un jeton
 *   DELETE /api/git-credentials/:host → efface le jeton de TOUS les dépôts de l'hôte
 *
 * AUCUNE valeur de jeton n'est jamais renvoyée ni journalisée : seulement
 * l'hôte et le fait qu'il y avait (ou non) déjà un jeton.
 */
const router = Router();

// Hostname : lettres/chiffres/tirets/points, pas de schéma, pas de chemin,
// pas de port (la clé du store est le hostname nu renvoyé par
// `hostFromRemoteUrl`, qui retire le port).
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

/**
 * Longueur maximale d'un jeton. Un PAT GitLab/GitHub fait ~20–90 caractères :
 * 4096 laisse de la marge (jetons d'accès temporaires, project access tokens)
 * tout en refusant les corps démesurés.
 */
const MAX_TOKEN_LENGTH = 4096;

/** Segment d'URL réservé par une autre route (`/hosts`) : jamais un hôte. */
const RESERVED_HOSTS = new Set(["hosts"]);

function normalizeHost(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

/** Corps JSON (jamais un tableau/une chaîne : on retombe sur un objet vide). */
function bodyOf(req: Request): Record<string, unknown> {
  const body = req.body;
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/**
 * Enregistre un jeton pour `host` et répond.
 * Factorisé : `POST /:host` et `POST /` ne diffèrent QUE par la façon de
 * trouver l'hôte (paramètre d'URL vs dérivation du remote).
 */
function saveTokenForHost(res: Response, host: string, body: Record<string, unknown>): void {
  const rawToken = body.token;
  const token = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    res.status(400).json({
      error: `'token' is required and must be a non-empty string of at most ${MAX_TOKEN_LENGTH} characters`,
      code: "GIT_CREDENTIALS_INVALID",
    });
    return;
  }

  // Nom d'utilisateur : facultatif (défaut choisi depuis l'hôte). Un jeton
  // d'accès n'a pas de nom d'utilisateur — l'exiger bloquait tout le parcours.
  const rawUsername = body.username;
  if (rawUsername !== undefined && rawUsername !== null && typeof rawUsername !== "string") {
    res.status(400).json({
      error: "'username' must be a string when provided",
      code: "GIT_CREDENTIALS_INVALID",
    });
    return;
  }
  const username =
    (typeof rawUsername === "string" ? rawUsername.trim() : "") || defaultUsernameForHost(host);

  const exists = credentialStore.has(host);
  // Écrasement EXPLICITE seulement : sans `overwrite: true`, un jeton déjà
  // enregistré pour cet hôte n'est JAMAIS remplacé en silence (il vaut pour
  // tous les dépôts de l'hôte). `set()` n'est alors même pas appelé.
  if (exists && body.overwrite !== true) {
    res.status(409).json({
      error: `A token is already stored for host "${host}". Send "overwrite": true to replace it (it applies to every repository of this host).`,
      code: "GIT_CREDENTIALS_EXISTS",
    });
    return;
  }

  try {
    credentialStore.set(host, username, token);
  } catch (e: any) {
    // Le store REFUSE d'écrire quand `credentials.enc` n'a pas pu être relu au
    // démarrage (réécrire détruirait les jetons encore récupérables). Un 500
    // anonyme ne dirait pas quoi faire : message actionnable + code stable.
    res.status(503).json({
      error:
        "The credentials file could not be written, so the token was NOT saved. " +
        "Move away (or restore) .data/credentials.enc in the Pi-Web data directory, " +
        "then restart Pi-Web and save the token again. " +
        `(${e?.message || String(e)})`,
      code: "CREDENTIALS_STORE_UNREADABLE",
    });
    return;
  }

  // ⚠️ JAMAIS le jeton dans la réponse.
  res.json({ success: true, host, replaced: exists });
}

// GET /api/git-credentials/hosts → hôtes ayant un jeton enregistré.
router.get("/hosts", (_req: Request, res: Response) => {
  res.json({ hosts: credentialStore.listHosts() });
});

// POST /api/git-credentials → jeton pour l'hôte DÉRIVÉ du remote (variante
// utilisée par le formulaire « Ajouter un projet », avant le clone).
router.post("/", (req: Request, res: Response) => {
  const body = bodyOf(req);
  const remote = typeof body.remote === "string" ? body.remote : "";
  // SOURCE UNIQUE de la clé d'hôte : la même fonction que `gitClone` et
  // `setGitCredentials`. Deux implémentations divergeraient (c'est déjà arrivé :
  // une URL encore porteuse d'un jeton donnait « user:token@host »).
  const host = normalizeHost(hostFromRemoteUrl(remote));
  if (!host || !HOST_PATTERN.test(host)) {
    res.status(409).json({
      error:
        "Cannot determine the host from this remote URL, so the token was not saved. " +
        "Use an HTTPS/SSH URL such as https://gitlab.example.com/group/project.git.",
      code: "GIT_REMOTE_HOST_UNKNOWN",
    });
    return;
  }
  saveTokenForHost(res, host, body);
});

// POST /api/git-credentials/:host → jeton pour un hôte EXPLICITE.
router.post("/:host", (req: Request, res: Response) => {
  const host = normalizeHost(req.params.host);
  if (!HOST_PATTERN.test(host) || RESERVED_HOSTS.has(host)) {
    res.status(400).json({ error: "Invalid host", code: "GIT_CREDENTIALS_INVALID_HOST" });
    return;
  }
  saveTokenForHost(res, host, bodyOf(req));
});

// DELETE /api/git-credentials/:host → efface le jeton de TOUS les dépôts de l'hôte.
router.delete("/:host", (req: Request, res: Response) => {
  const host = normalizeHost(req.params.host);
  if (!HOST_PATTERN.test(host)) {
    return res.status(400).json({ error: "Invalid host", code: "GIT_CREDENTIALS_INVALID_HOST" });
  }
  const removed = credentialStore.has(host);
  credentialStore.delete(host);
  // `removed: false` = il n'y avait rien à oublier (l'appelant peut le dire
  // honnêtement à l'utilisateur au lieu d'afficher un faux succès).
  res.json({ success: true, host, removed });
});

export default router;
