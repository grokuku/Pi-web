import { Router, type Response } from "express";
import type { Request } from "../utils/http-types.js";
import {
  getAllProjects,
  getProject,
  createProject,
  updateProject,
  deleteProject,
  reorderProjects,
  addLinkedProject,
  removeLinkedProject,
  resolvePushRepos,
} from "../projects/manager.js";
import { detectGit, getGitHistory, gitPull, gitPush, gitCheckout, syncGitInfo, getGitStatus, gitClone, gitInit, gitCommitAndPush, gitCommitPushPreview, getGitIdentity, setGitIdentity, GitIdentityError, GitAuthError, GitRemoteSchemeError, GitUnreachableError, GitPushRejectedError, GitTimeoutError, GitRemoteHostUnknownError, setGitCredentials, getRemoteHost, hostFromRemoteUrl, getGitDiff, gitFetch, getLastFetchAt } from "../projects/git.js";
// Expurgation des messages git : importée du module PUR `remote-url.js` (et non
// de `git.js`) pour rester la VRAIE fonction même quand `git.js` est mocké par
// un test de route.
import { redactSecretsInMessage, defaultUsernameForHost } from "../projects/remote-url.js";

/**
 * Longueur maximale d'un identifiant git (username ou token). Un PAT GitHub
 * fait ~40–90 caractères, un token d'accès générique < 200 : 512 laisse de la
 * marge tout en refusant les corps de requête démesurés (DoS mémoire, corps
 * d'erreur illisible).
 */
const MAX_GIT_CREDENTIAL_LENGTH = 512;
import { credentialStore } from "../projects/credential-store.js";
import { StorageCorruptError } from "../utils/atomic-store.js";
import { generateAiCommitMessage, generateCleanCommitMessage, getCommitModelInfo, injectSessionNotification, listSessions } from "../pi/session.js";
import { readSessionHistoryFile, selectSessionFile } from "../pi/session-history.js";
import { getDraft, getCleanedCommit, saveCleanedCommit, clearDraft } from "../pi/commit-draft.js";
import { buildPushNotification } from "../projects/push-notification.js";

const router = Router();

/**
 * Réponse d'erreur git UNIFORME : un code par CAUSE, pour que le frontend
 * n'ouvre la modale d'identifiants que sur une vraie erreur d'authentification.
 *
 *   GIT_AUTH_REQUIRED  (401) token absent/refusé → modale d'identifiants
 *   GIT_REMOTE_SCHEME  (409) origin en SSH → message actionnable, PAS de modale
 *   GIT_UNREACHABLE    (503) distant injoignable → message, PAS de modale
 *   GIT_TIMEOUT        (504) git n'a rien répondu (attente d'identifiants) → message, PAS de modale
 *   GIT_PUSH_REJECTED  (409) non-fast-forward → message « pull --rebase » d'abord
 *   GIT_IDENTITY_REQUIRED (400) nom/e-mail git non configurés
 *   GIT_LOCKED         (409) index.lock d'une autre opération
 */
function sendGitErrorResponse(res: Response, error: any): void {
  // ⚠️ DERNIÈRE BARRIÈRE avant l'écran : tout message git (brut ou déjà
  // classé) repasse par `redactSecretsInMessage`. Le message peut recopier
  // l'URL temporaire d'authentification (`https://user:token@host/…`) et finir
  // dans l'infobulle de l'UI, puis dans un rapport de bug. Le CODE d'erreur,
  // lui, est déterminé par le TYPE de l'erreur (inchangé par l'expurgation).
  const msg = redactSecretsInMessage(error?.message || String(error || "Unknown error"));
  if (error instanceof GitIdentityError) {
    res.status(400).json({ error: msg, code: "GIT_IDENTITY_REQUIRED" });
    return;
  }
  if (error instanceof GitAuthError) {
    res.status(401).json({ error: msg, code: "GIT_AUTH_REQUIRED" });
    return;
  }
  if (error instanceof GitRemoteSchemeError) {
    // `remoteUrl` n'est PAS renvoyé tel quel : une URL de remote peut contenir
    // des identifiants embarqués. Seule la conversion HTTPS est utile au client.
    res.status(409).json({
      error: msg,
      code: "GIT_REMOTE_SCHEME",
      httpsUrl: error.httpsUrl,
    });
    return;
  }
  if (error instanceof GitTimeoutError) {
    // Timeout RÉEL du process git : le message explique qu'il attendait
    // probablement des identifiants (ne jamais accuser le réseau).
    res.status(504).json({ error: msg, code: "GIT_TIMEOUT" });
    return;
  }
  if (error instanceof GitUnreachableError) {
    res.status(503).json({ error: msg, code: "GIT_UNREACHABLE" });
    return;
  }
  if (error instanceof GitPushRejectedError) {
    res.status(409).json({ error: msg, code: "GIT_PUSH_REJECTED" });
    return;
  }
  if (msg.includes("index.lock") || msg.includes("lock persisted")) {
    res.status(409).json({
      error: "Git is locked. Another operation may be in progress. Wait a moment and try again, or run: rm -f .git/index.lock",
      code: "GIT_LOCKED",
    });
    return;
  }
  res.status(400).json({ error: msg });
}

/**
 * Erreur d'une route projet : mappe l'état stocké illisible sur un 503
 * `STORAGE_CORRUPT` (et non un 500 anonyme). Sans ce code, le front ne peut pas
 * distinguer « fichier d'état corrompu, n'écris surtout rien » d'une panne
 * quelconque — et le prochain enregistrement écraserait les données.
 */
function sendApiError(res: Response, error: any): void {
  if (error instanceof StorageCorruptError) {
    res.status(503).json({ error: error.message, code: "STORAGE_CORRUPT" });
    return;
  }
  res.status(500).json({ error: error?.message || String(error) });
}

// GET all projects
router.get("/", (_req: Request, res: Response) => {
  try {
    const projects = getAllProjects();
    // Strip SMB passwords from API response
    res.json(projects.map(p => {
      if (p.smb) return { ...p, smb: { ...p.smb, password: undefined } };
      return p;
    }));
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// GET single project
router.get("/:id", (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    // Strip SMB password
    const safe = project.smb ? { ...project, smb: { ...project.smb, password: undefined } } : project;
    res.json(safe);
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// POST create project
router.post("/", async (req: Request, res: Response) => {
  try {
    const { name, storage, cwd, ssh, smb, versioning, git, linkedProjectIds } = req.body;
    if (!name || !storage) {
      return res.status(400).json({ error: "name and storage are required" });
    }
    // Default cwd to /projects/{name} for local storage if not provided
    // For SMB: auto-generate mount point if not provided
    // For linked: placeholder directory always at /projects/{name}
    let effectiveCwd = storage === "local" || storage === "linked" ? (cwd || `/projects/${name}`) : cwd;
    if (storage === "smb" && smb?.share) {
      effectiveCwd = smb.mountPoint || `/mnt/smb/${name.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
      smb.mountPoint = effectiveCwd;
    }
    if (!effectiveCwd) {
      return res.status(400).json({ error: "cwd is required for non-local storage" });
    }
    const project = await createProject(name, storage, effectiveCwd, versioning || "standalone", git, ssh, smb, linkedProjectIds);

    // Auto-mount SMB share if applicable
    if (project.storage === "smb" && project.smb?.share) {
      const { mountSmb, getMountPoint } = await import("../projects/smb.js");
      const mountPoint = project.smb.mountPoint || getMountPoint(project.id);
      const mountResult = await mountSmb(project.smb.share, mountPoint, {
        username: project.smb.username,
        password: project.smb.password,
        domain: project.smb.domain,
      });
      if (!mountResult.ok) {
        // Project created but mount failed — still return project but with warning
        return res.status(201).json({ ...project, _warning: `SMB mount failed: ${mountResult.error}` });
      }
    }

    res.status(201).json(project);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// PUT reorder projects — DOIT être avant PUT /:id sinon Express matche /reorder avec :id=reorder (BUG-31)
router.put("/reorder", async (req: Request, res: Response) => {
  try {
    const { projectIds } = req.body;
    if (!Array.isArray(projectIds)) {
      return res.status(400).json({ error: "projectIds (string[]) required" });
    }
    const projects = await reorderProjects(projectIds);
    res.json(projects);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// POST add a linked sub-project to an existing linked project
router.post("/:id/linked", async (req: Request, res: Response) => {
  try {
    const { subProjectId } = req.body;
    if (!subProjectId) {
      return res.status(400).json({ error: "subProjectId is required" });
    }
    const project = await addLinkedProject(req.params.id, subProjectId);
    const safe = project.smb ? { ...project, smb: { ...project.smb, password: undefined } } : project;
    res.json(safe);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// DELETE remove a linked sub-project from an existing linked project
router.delete("/:id/linked/:subId", async (req: Request, res: Response) => {
  try {
    const project = await removeLinkedProject(req.params.id, req.params.subId);
    const safe = project.smb ? { ...project, smb: { ...project.smb, password: undefined } } : project;
    res.json(safe);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// PUT update project
router.put("/:id", async (req: Request, res: Response) => {
  try {
    const project = await updateProject(req.params.id, req.body);
    res.json(project);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// DELETE project
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const { deleteFiles } = req.query;
    const shouldDeleteFiles = deleteFiles === "true";
    await deleteProject(req.params.id, shouldDeleteFiles);
    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// GET detect git for project
router.get("/:id/git", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const gitInfo = await detectGit(project);
    res.json(gitInfo);
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// GET git history
router.get("/:id/git/history", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const history = await getGitHistory(project.cwd);
    res.json(history);
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// POST git pull
// POST sync git info (refresh remote status without pulling/pushing)
router.post("/:id/git/sync", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const updated = await syncGitInfo(project);
    res.json(updated);
  } catch (error: any) {
    res.status(400).json({ error: redactSecretsInMessage(error?.message || String(error)) });
  }
});

// POST git fetch — rafraîchit les RÉFÉRENCES DISTANTES (origin) sans toucher
// au travail local. Pi-Web ne faisait jamais de fetch : `git status` comparait
// donc la branche au DERNIER `origin/main` connu et annonçait « à jour » sur
// une photo potentiellement périmée (le distant avait pu avancer).
//
// ⚠️ Un fetch qui échoue (pas de réseau, pas d'identifiants, aucun remote)
// n'est PAS une erreur bloquante : la réponse reste 200 avec un résultat
// STRUCTURÉ { ok:false, reason }, pour que l'UI affiche « non vérifié » au lieu
// du mensonge « à jour ». Les codes d'erreur classiques (GIT_AUTH_REQUIRED, …)
// restent réservés aux erreurs inattendues, via `sendGitErrorResponse`.
router.post("/:id/git/fetch", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const fetch = await gitFetch(project.cwd);
    // `host`/`hasCredentials` renvoyés même en échec : le panneau met à jour son
    // état complet d'un seul coup (bouton « Oublier les identifiants »).
    const host = hostFromRemoteUrl(project.git?.remote);
    const hasCredentials = host ? credentialStore.has(host) : false;
    // Statut RELECTURE après le fetch : l'UI affiche immédiatement un
    // ahead/behind frais, sans attendre le prochain polling. Il porte les MÊMES
    // champs que `/git/status` (hôte, identifiants, dernier fetch), sinon le
    // panneau perdrait ces informations en le fusionnant.
    const status = fetch.ok
      ? { ...(await getGitStatus(project.cwd)), host, hasCredentials, lastFetchAt: fetch.fetchedAt }
      : null;
    res.json({ ...fetch, host, hasCredentials, status });
  } catch (error: any) {
    sendGitErrorResponse(res, error);
  }
});

router.post("/:id/git/pull", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const result = await gitPull(project.cwd);
    await syncGitInfo(project);
    res.json({ result });
  } catch (error: any) {
    sendGitErrorResponse(res, error);
  }
});

// POST git push (raw push, no staging/commit)
router.post("/:id/git/push", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const result = await gitPush(project.cwd);
    injectSessionNotification(project.id, "✅ Code pushed to remote repository. All local commits are now on the remote.");
    res.json({ result });
  } catch (error: any) {
    sendGitErrorResponse(res, error);
  }
});

// POST git commit and push (stage all → commit → push)
router.post("/:id/git/commit-push", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }

    // ── Session cible de la notification ──
    // Le GitPanel pousse parfois un SOUS-PROJET alors que la session AFFICHÉE
    // est celle du projet ACTIF (placeholder lié). Le frontend transmet donc
    // `notifyProjectId` (projet affiché) : le résumé doit atterrir dans cette
    // session-là, pas dans celle du sous-projet poussé (souvent inexistante).
    // Absent (push standard depuis son propre projet) → repli sur le projet poussé.
    const { subject: reqSubject, body: reqBody, notifyProjectId } = req.body || {};
    const notifyTarget =
      typeof notifyProjectId === "string" && notifyProjectId ? notifyProjectId : project.id;

    // ── Projet LIÉ : un commit + push PAR sous-projet (messages IA séparés) ──
    // Le placeholder (storage === "linked") agrège tous ses sous-projets locaux.
    if (project.storage === "linked") {
      const subs = resolvePushRepos(project);
      const commitModelInfo = await getCommitModelInfo();
      const repos: Array<Record<string, unknown>> = [];
      let anyCommitted = false;
      for (const sub of subs) {
        try {
          const preview = await gitCommitPushPreview(sub.cwd);
          const st = preview.status;
          const hasChanges = st.files.length > 0;
          if (!hasChanges && st.ahead === 0) {
            repos.push({ name: sub.name, projectId: sub.id, skipped: true, reason: "clean" });
            continue;
          }
          // Message IA séparaément par repo (choix utilisateur : jamais un message partagé)
          let subject: string | undefined;
          let body: string | undefined;
          if (commitModelInfo.source !== "none") {
            try {
              const diff = await getGitDiff(sub.cwd);
              const hasUntracked = st.created.length > 0;
              // Cas particulier : uniquement des fichiers untracked → git diff est
              // vide. Envoier un diff vide à l'IA produit des sujets aberrants
              // ("There are no changes…"). Fallback : laisser le heuristique de
              // gitCommitAndPush produire le message.
              if (diff.trim() || !hasUntracked) {
                const aiMsg = await generateAiCommitMessage(diff, project.id);
                if (aiMsg) { subject = aiMsg.subject; body = aiMsg.body; }
              }
            } catch (err: any) {
              console.error(`[commit-push:linked] AI generation failed for ${sub.name}:`, err?.message || err);
            }
          }
          // gitCommitAndPush ne masque plus les échecs de push : une erreur ici
          // signifie que le sous-repo n'a PAS été poussé (jamais de faux succès).
          const result = await gitCommitAndPush(sub.cwd, subject, body);
          await syncGitInfo(sub);
          anyCommitted = true;
          repos.push({ name: sub.name, projectId: sub.id, result });
          console.log(`[commit-push:linked] ${sub.name}: ${result.commitHash || "(no hash)"}`);
        } catch (err: any) {
          // Erreur ISOLÉE par repo : les autres sous-projets continuent.
          console.error(`[commit-push:linked] ${sub.name} failed:`, err?.message || err);
          repos.push({ name: sub.name, projectId: sub.id, error: err?.message || String(err) });
        }
      }
      // Notification SEULE agrégée (hash par repo) + reset du draft global.
      // Cible = session affichée (`notifyTarget`) : identique au placeholder ici.
      if (anyCommitted) {
        clearDraft(project.id);
        const repoLines = repos
          .filter((r: any) => r.result)
          .map((r: any) => `- ${r.name}: ${r.result?.commitHash || "(no hash)"} — ${r.result?.commitMessage?.subject || ""}`)
          .join("\n");
        const failed = repos.filter((r: any) => r.error);
        const notification = `✅ Linked project committed & pushed.
${repoLines}${failed.length ? `\n⚠️ Failed repos: ${failed.map((r: any) => r.name).join(", ")}` : ""}`;
        injectSessionNotification(notifyTarget, notification, { linkedRepos: repos });
      }
      return res.json({ linked: true, repos });
    }

    let subject = reqSubject;
    let body = reqBody;

    // If no custom message, try AI generation
    if (!subject) {
      try {
        const diff = await getGitDiff(project.cwd);
        console.log(`[commit-push] No subject, got diff (${diff.length} chars), calling AI...`);
        const aiMsg = await generateAiCommitMessage(diff, project.id);
        if (aiMsg) {
          console.log(`[commit-push] AI message: "${aiMsg.subject}"`);
          subject = aiMsg.subject;
          body = aiMsg.body;
        }
      } catch (err: any) {
        console.error("[commit-push] AI generation failed:", err?.message || err);
        // Fall back to heuristic inside gitCommitAndPush
      }
    }

    const result = await gitCommitAndPush(project.cwd, subject, body);
    const synced = await syncGitInfo(project);

    // Commit draft incrémental : reset du draft + cache nettoyé après succès.
    // Le prochain cycle de travail repart d'une feuille blanche.
    if (result.commitResult || result.pushResult) {
      clearDraft(project.id);

      // Notify the AI session that code was pushed to GitHub
      const commitHash = result.commitHash || "";
      const remoteUrl = result.remoteUrl || "";
      const branch = synced.git?.branch || project.git?.branch || "";

      // Push d'un SOUS-PROJET vers la session du projet ACTIF (GitPanel lié) :
      // le résumé doit identifier le sous-projet et ses stats, sinon on croirait
      // que c'est le projet affiché qui vient d'être poussé. Le push standard
      // (notifyTarget === project.id) garde un texte strictement inchangé.
      const isSubPush = notifyTarget !== project.id;
      const notification = buildPushNotification({
        isSubPush,
        projectName: project.name,
        subject,
        body,
        commitHash,
        remoteUrl,
        branch,
        files: result.staged,
      });
      injectSessionNotification(notifyTarget, notification, {
        commitHash,
        subject,
        remote: remoteUrl,
        ...(isSubPush ? { projectName: project.name, branch, files: result.staged } : {}),
      });
    }

    res.json(result);
  } catch (error: any) {
    sendGitErrorResponse(res, error);
  }
});

// Signature des fichiers modifiés d'un aperçu (path + statut, triée).
// Sert de clé de cache : tant qu'elle ne change pas, on réutilise le message
// nettoyé déjà généré pour ce draft (pas de rappel LLM à chaque ouverture).
function buildCommitSignature(files: Array<{ path: string; status: string }>): string {
  return files
    .map((f) => `${f.status} ${f.path}`)
    .sort()
    .join("\n");
}

// POST git commit-push preview (get changes + commit model info)
// Pass ?ai=true to also generate an AI commit message on demand
router.post("/:id/git/commit-push/preview", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }

    // ── Projet LIÉ : preview PAR sous-repo (pas de message commun) ──
    // Le placeholder (storage === "linked") agrège ses sous-projets locaux.
    if (project.storage === "linked") {
      const subs = resolvePushRepos(project);
      const repos: Array<Record<string, unknown>> = [];
      for (const sub of subs) {
        try {
          const preview = await gitCommitPushPreview(sub.cwd);
          repos.push({ projectId: sub.id, name: sub.name, cwd: sub.cwd, preview });
        } catch (e: any) {
          // Repo absent/mis en échec → signalé sans bloquer les autres.
          repos.push({ projectId: sub.id, name: sub.name, cwd: sub.cwd, error: e?.message || String(e) });
        }
      }
      const commitModelInfo = await getCommitModelInfo();
      return res.json({
        linked: true,
        projectId: project.id,
        projectName: project.name,
        repos,
        commitModelInfo,
        // Indication UX : les messages de commit seront générés par l'IA
        // séparaément pour chaque dépôt lors du push (jamais un message partagé).
      });
    }

    const preview = await gitCommitPushPreview(project.cwd);

    // Gather commit model info (shown in UI) without calling the AI yet
    const commitModelInfo = await getCommitModelInfo();

    // ── Commit draft incrémental : nettoyage LLM du draft à l'ouverture ──
    // Quand un modèle de commit existe, on nettoie le draft accumulé pendant
    // le travail (intentions LLM + fichiers modifiés capturés automatiquement)
    // pour pré-remplir la modale avec un message conventionnel propre.
    // Le cache {projectId}-clean.json est réutilisé tant que la signature des
    // fichiers modifiés n'a pas changé (pas de rappel LLM à chaque ouverture).
    let aiMessage: { subject: string; body: string } | null = null;
    if (commitModelInfo.source !== "none") {
      try {
        const signature = buildCommitSignature(preview.status.files);
        const cached = getCleanedCommit(project.id);
        if (cached && cached.signature === signature) {
          console.log("[commit-push] Using cached cleaned commit message (signature unchanged)");
          aiMessage = { subject: cached.subject, body: cached.body };
        } else {
          const draft = getDraft(project.id);
          const diff = await getGitDiff(project.cwd);
          console.log(`[commit-push] Draft (${draft.length} chars) + diff (${diff.length} chars), cleaning...`);
          const msg = await generateCleanCommitMessage(project.id, draft, diff);
          if (msg) {
            saveCleanedCommit(project.id, signature, msg.subject, msg.body);
            aiMessage = msg;
          }
        }
      } catch (err: any) {
        console.error("[commit-push] Clean commit generation failed:", err?.message || err);
      }
    }

    // On-demand generation (?ai=true) — overrides the draft-cleaned message
    if (req.query.ai === "true") {
      try {
        const diff = await getGitDiff(project.cwd);
        console.log(`[commit-push] Got diff for preview (${diff.length} chars), calling AI...`);
        aiMessage = await generateAiCommitMessage(diff, project.id);
        if (aiMessage) {
          console.log(`[commit-push] AI message: "${aiMessage.subject}"`);
        } else {
          console.warn("[commit-push] AI message generation returned null");
        }
      } catch (err: any) {
        console.error("[commit-push] AI generation failed:", err?.message || err);
      }
    }

    res.json({ ...preview, aiMessage, commitModelInfo, diff: undefined });
  } catch (error: any) {
    const msg = error?.message || String(error || "Unknown error");
    if (msg.includes("index.lock") || msg.includes("lock persisted")) {
      res.status(409).json({
        error: "Git is locked. Wait a moment then retry, or run: rm -f .git/index.lock",
        code: "GIT_LOCKED",
      });
    } else {
      // Un message git peut recopier l'URL authentifiée du remote.
      res.status(400).json({ error: redactSecretsInMessage(msg) });
    }
  }
});

// POST git checkout
router.post("/:id/git/checkout", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const { ref } = req.body;
    if (!ref) {
      return res.status(400).json({ error: "ref is required" });
    }
    const result = await gitCheckout(project.cwd, ref);
    await syncGitInfo(project);
    res.json({ result });
  } catch (error: any) {
    res.status(400).json({ error: redactSecretsInMessage(error?.message || String(error)) });
  }
});

// GET git status
router.get("/:id/git/status", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const status = await getGitStatus(project.cwd);
    // `host` + `hasCredentials` : le panneau Git peut ainsi afficher le bouton
    // « Oublier les identifiants » pour TOUT dépôt affiché, ACTIVÉ seulement
    // s'il y a réellement un jeton pour cet hôte. `hostFromRemoteUrl` ne lance
    // aucune commande git (l'origin du projet est déjà connue) : pas de coût
    // supplémentaire sur un endpoint déjà interrogé toutes les 30 s.
    // `lastFetchAt` : dernier fetch RÉUSSI de ce dépôt (mémoire du process).
    // L'UI distingue ainsi « à jour » (fetch récent) de « vérifié il y a X »
    // et de « non vérifié » — plus jamais « à jour » sur une photo périmée.
    const host = hostFromRemoteUrl(project.git?.remote);
    res.json({
      ...status,
      host,
      hasCredentials: host ? credentialStore.has(host) : false,
      lastFetchAt: getLastFetchAt(project.cwd),
    });
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// POST git clone
router.post("/:id/git/clone", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    if (!project.git?.remote) {
      return res.status(400).json({ error: "No git remote configured for this project" });
    }
    // `branch` n'est transmise que si elle est EXPLICITEMENT renseignée :
    // forcer « main » faisait échouer le clone des dépôts dont la branche par
    // défaut est `master`/`develop` (git choisit la branche par défaut du
    // dépôt quand on ne passe pas `--branch`).
    const branch = project.git.branch?.trim() || undefined;
    const result = await gitClone(project.cwd, project.git.remote, branch);
    await syncGitInfo(project);
    res.json({ result });
  } catch (error: any) {
    sendGitErrorResponse(res, error);
  }
});

// POST git init (init repo + add remote for non-empty dir)
router.post("/:id/git/init", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    if (!project.git?.remote) {
      return res.status(400).json({ error: "No git remote configured for this project" });
    }
    const branch = project.git.branch || "main";
    const result = await gitInit(project.cwd, project.git.remote, branch);
    await syncGitInfo(project);
    res.json({ result });
  } catch (error: any) {
    res.status(400).json({ error: redactSecretsInMessage(error?.message || String(error)) });
  }
});

// GET git identity
router.get("/:id/git/identity", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const identity = await getGitIdentity(project.cwd);
    res.json(identity || { name: "", email: "" });
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// POST set git identity
router.post("/:id/git/identity", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const { name, email } = req.body;
    if (!name || !email) {
      return res.status(400).json({ error: "name and email are required" });
    }
    await setGitIdentity(project.cwd, name, email);
    res.json({ name, email });
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// POST set git credentials (for HTTPS auth)
router.post("/:id/git/credentials", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const { username, password } = (req.body ?? {}) as Record<string, unknown>;
    // Validation RÉELLE : sans elle, `{username: {…}, password: […]}» finissait
    // dans le store chiffré, et la route répondait `{success:true}` quoi qu'il
    // arrive (y compris quand rien n'avait été enregistré).
    //
    // ⚠️ `username` est FACULTATIF : un jeton d'accès personnel n'a pas de nom
    // d'utilisateur (l'authentification HTTPS accepte n'importe quelle valeur
    // non vide : `oauth2` côté GitLab, `x-access-token` côté GitHub). On
    // l'exigeait auparavant, ce qui bloquait tout enregistrement de jeton.
    const invalid =
      typeof password !== "string" ||
      !password ||
      password.length > MAX_GIT_CREDENTIAL_LENGTH ||
      (username !== undefined &&
        username !== null &&
        (typeof username !== "string" || username.length > MAX_GIT_CREDENTIAL_LENGTH));
    if (invalid) {
      return res.status(400).json({
        error: `a password/token is required (non-empty string, at most ${MAX_GIT_CREDENTIAL_LENGTH} characters)`,
        code: "GIT_CREDENTIALS_INVALID",
      });
    }
    // Nom d'utilisateur : celui saisi, sinon le défaut de l'hôte du remote.
    let effectiveUsername = typeof username === "string" ? username.trim() : "";
    if (!effectiveUsername) {
      const remoteHost = await getRemoteHost(project.cwd);
      if (!remoteHost) {
        return res.status(409).json({
          error:
            "Cannot determine the remote host: the 'origin' remote is missing, is not an " +
            "HTTPS/SSH URL, or this directory is not a git repository. Nothing was saved.",
          code: "GIT_REMOTE_HOST_UNKNOWN",
        });
      }
      effectiveUsername = defaultUsernameForHost(remoteHost);
    }
    // `setGitCredentials` refuse (GitRemoteHostUnknownError) quand l'hôte du
    // remote est indéterminable : les identifiants seraient sinon écrits sous
    // une clé inventée, écrasant le jeton d'un AUTRE dépôt de cet hôte.
    const host = await setGitCredentials(project.cwd, effectiveUsername, password as string);
    res.json({ success: true, host });
  } catch (error: any) {
    if (error instanceof GitRemoteHostUnknownError) {
      return res.status(409).json({ error: error.message, code: "GIT_REMOTE_HOST_UNKNOWN" });
    }
    sendApiError(res, error);
  }
});

// DELETE git credentials (remove from memory)
router.delete("/:id/git/credentials", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }
    const host = await getRemoteHost(project.cwd);
    // ⚠️ Sans hôte identifié, `credentialStore.delete()` s'appliquerait à une
    // clé fabriquée (autrefois "github.com") : la route effacerait le jeton d'un
    // AUTRE dépôt. On refuse explicitement.
    if (!host) {
      return res.status(409).json({
        error:
          "Cannot determine the remote host of this repository (no 'origin' remote, unreadable URL). " +
          "Nothing was deleted — erase the token by host from the git credentials list instead.",
        code: "GIT_REMOTE_HOST_UNKNOWN",
      });
    }
    const removed = credentialStore.has(host);
    credentialStore.delete(host);
    // `host` + `removed` renvoyés : le front peut annoncer honnêtement ce qui a
    // été effacé (et rappeler que cela vaut pour TOUS les dépôts de cet hôte).
    res.json({ success: true, host, removed });
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// ── SMB mount/unmount endpoints ──
import { mountSmb, unmountSmb, getMountPoint, isMounted } from "../projects/smb.js";

// POST mount SMB share for a project
router.post("/:id/smb/mount", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    if (project.storage !== "smb" || !project.smb?.share) {
      return res.status(400).json({ error: "Project is not an SMB project" });
    }
    const mountPoint = project.smb.mountPoint || getMountPoint(project.id);
    const result = await mountSmb(project.smb.share, mountPoint, {
      username: project.smb.username,
      password: project.smb.password,
      domain: project.smb.domain,
    });
    if (result.ok) {
      res.json({ success: true, mountPoint });
    } else {
      res.status(500).json({ error: result.error });
    }
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// POST unmount SMB share for a project
router.post("/:id/smb/unmount", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    if (project.storage !== "smb") {
      return res.status(400).json({ error: "Project is not an SMB project" });
    }
    const mountPoint = project.smb?.mountPoint || getMountPoint(project.id);
    const result = await unmountSmb(mountPoint);
    if (result.ok) {
      res.json({ success: true });
    } else {
      res.status(500).json({ error: result.error });
    }
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// GET SMB mount status for a project
router.get("/:id/smb/status", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    if (project.storage !== "smb") {
      return res.json({ storage: "local", mounted: true });
    }
    const mountPoint = project.smb?.mountPoint || getMountPoint(project.id);
    const mounted = await isMounted(mountPoint);
    res.json({
      storage: "smb",
      share: project.smb?.share,
      mountPoint,
      mounted,
    });
  } catch (error: any) {
    sendApiError(res, error);
  }
});

// GET historique LECTURE-SEULE d'une session passée (LOT E1 — navigation).
// Route dédiée plutôt qu'un paramètre sessionId greffé sur pi_history_request :
// ces messages WS opèrent sur la session ACTIVE du projet et la (re)démarrent
// au besoin (auto-guérison), ce qui changerait la session courante — interdit
// par le périmètre E1. Ici, lecture passive du fichier .jsonl, pagination
// identique au chat (from/total/hasMore), aucun impact sur la session active.
router.get("/:id/sessions/:sessionId/history", async (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const sessions = await listSessions(project.cwd, project.id);
    const file = selectSessionFile(sessions, req.params.sessionId);
    if (!file) return res.status(404).json({ error: "Session not found" });
    const win = await readSessionHistoryFile(file, {
      before: req.query.before,
      beforeId: req.query.beforeId,
      count: req.query.count,
      all: req.query.all === "true",
    });
    res.json({
      sessionId: req.params.sessionId,
      messages: win.messages,
      from: win.from,
      total: win.total,
      hasMore: win.hasMore,
      // `end` = index EXCLUSIF de fin de la fenêtre renvoyée (premier message
      // NON envoyé), symétrique du champ interne UiHistoryWindow.end. Il ne
      // faut PAS le nommer `before` : `before` désigne déjà le PARAMÈTRE
      // D'ENTRÉE (index du premier message non chargé par le client), d'où
      // l'asymétrie trompeuse. Le frontend pilote sa pagination avec
      // `from`/`hasMore` ; `end` reste informatif.
      end: win.end,
    });
  } catch (error: any) {
    sendApiError(res, error);
  }
});

export default router;
