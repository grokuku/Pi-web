import { useState } from "react";
import { HolafIcon } from "../icons/HolafIcon";
import { ModalDialog } from "../common/ModalDialog";
import { useTranslation } from "../../i18n";
import type { Project } from "../../types";
import { looksLikeSshRemote, suggestedHttpsRemote } from "../../utils/git-errors";
import { hostFromRemoteUrl } from "../../utils/git-host";

interface Props {
  project: Project;
  onClose: () => void;
  /** Identifiants enregistrés : le parent NE relance PAS l'action automatiquement. */
  onConfigured: () => void;
  /**
   * Message d'erreur RÉEL qui a déclenché l'ouverture (ex. « authentication
   * failed », « timed out »). Affiché tel quel : avant, il était perdu et
   * l'utilisateur ne voyait qu'un formulaire qui revenait en boucle.
   */
  initialError?: string;
}

export function GitAuthModal({ project, onClose, onConfigured, initialError }: Props) {
  const { t } = useTranslation();
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError ?? "");

  const handleSave = async () => {
    // ⚠️ Seul le JETON est obligatoire : un jeton d'accès personnel n'a pas de
    // nom d'utilisateur (le serveur applique le défaut de l'hôte : `oauth2`
    // pour GitLab, `x-access-token` pour GitHub). Exiger le nom d'utilisateur
    // bloquait l'enregistrement du jeton.
    if (!token.trim()) {
      setError(t("git.auth.tokenRequired"));
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${project.id}/git/credentials`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim() || undefined, password: token.trim() }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t("git.auth.saveFailed"));
      }
      onConfigured();
    } catch (err: any) {
      setError(err.message);
      setLoading(false);
    }
  };

  const remote = project.git?.remote;
  const sshRemote = looksLikeSshRemote(remote);
  const httpsEquiv = sshRemote ? suggestedHttpsRemote(remote) : null;

  const provider = project.git?.provider;
  const isGitHub = provider === "github";
  const isGitLab = provider === "gitlab";
  // Lien d'aide des jetons : l'instance RÉELLE de l'hôte du dépôt (un GitLab
  // d'entreprise n'a rien à voir avec gitlab.com) — repli sur le service public
  // quand l'hôte n'est pas lisible.
  const remoteHost = hostFromRemoteUrl(remote);
  const gitlabHost = remoteHost && remoteHost.includes("gitlab") ? remoteHost : "gitlab.com";
  const githubHost = remoteHost && remoteHost.includes("github") ? remoteHost : "github.com";
  const gitlabTokensUrl =
    gitlabHost === "gitlab.com"
      ? "https://gitlab.com/-/user_settings/personal_access_tokens"
      : `https://${gitlabHost}/-/user_settings/personal_access_tokens`;
  const githubTokensUrl = `https://${githubHost}/settings/tokens/new?scopes=repo`;

  return (
    <ModalDialog id="git-auth" onClose={onClose}>
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <HolafIcon name="key" size={16} className="text-hacker-warn" />
            <span className="text-hacker-warn font-bold text-sm tracking-wider">
              {t("git.auth.title")}
            </span>
          </div>
          <button onClick={onClose} className="text-hacker-text-dim hover:text-hacker-text">
            <HolafIcon name="x" size={16} />
          </button>
        </div>

        {/* Explanation */}
        <div className="text-hacker-text-dim text-xs mb-4 bg-hacker-bg/30 border border-hacker-border p-3 space-y-2">
          <p>
            {t("git.auth.intro")}
          </p>
          {isGitHub && (
            <p className="flex items-start gap-1.5">
              <HolafIcon name="alert-triangle" size={12} className="text-hacker-warn shrink-0 mt-0.5" />
              <span>
                {t("git.auth.githubHint1")}{" "}
                <strong className="text-hacker-accent">{t("git.auth.githubPat")}</strong>{" "}
                {t("git.auth.githubHint2")}{" "}
                <a
                  href={githubTokensUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-hacker-info underline inline-flex items-center gap-0.5"
                >
                  {githubHost}/settings/tokens <HolafIcon name="external-link" size={10} />
                </a>
                {" "}{t("git.auth.githubHint3")} <em>{t("git.auth.githubScopeRepo")}</em>{" "}
                {t("git.auth.githubHint4")}
              </span>
            </p>
          )}
          {isGitLab && (
            <p className="flex items-start gap-1.5">
              <HolafIcon name="alert-triangle" size={12} className="text-hacker-warn shrink-0 mt-0.5" />
              <span>
                {t("git.auth.gitlabHint1")}{" "}
                <strong className="text-hacker-accent">{t("git.auth.gitlabToken")}</strong>{" "}
                {t("git.auth.gitlabHint2")}{" "}
                <a
                  href={gitlabTokensUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-hacker-info underline inline-flex items-center gap-0.5"
                >
                  {gitlabHost === "gitlab.com"
                    ? "gitlab.com/user_settings/personal_access_tokens"
                    : `${gitlabHost}/-/user_settings/personal_access_tokens`}{" "}
                  <HolafIcon name="external-link" size={10} />
                </a>
                {" "}{t("git.auth.gitlabHint3")} <em>{t("git.auth.gitlabScope")}</em>{" "}
                {t("git.auth.gitlabHint4")}
              </span>
            </p>
          )}
          {!isGitHub && !isGitLab && (
            <p className="flex items-start gap-1.5">
              <HolafIcon name="alert-triangle" size={12} className="text-hacker-warn shrink-0 mt-0.5" />
              <span>
                {t("git.auth.otherHint1")}{" "}
                <strong className="text-hacker-accent">{t("git.auth.otherToken")}</strong>{" "}
                {t("git.auth.otherHint2")}
              </span>
            </p>
          )}
          <p className="text-hacker-text-dim/70 text-[10px]">
            {t("git.auth.credsHint1")}
            <span className="font-mono">{t("git.auth.credsFile")}</span>
            {t("git.auth.credsHint2")}
          </p>
        </div>

        {/* Origin en SSH : prévenir AVANT la saisie (le backend refusera avec
            GIT_REMOTE_SCHEME — on ne réécrit pas le remote en silence). */}
        {sshRemote && (
          <div className="text-hacker-warn text-xs mb-3 border border-hacker-warn/40 bg-hacker-warn/5 p-2 space-y-1">
            <div className="flex items-center gap-1.5">
              <HolafIcon name="alert-triangle" size={12} />
              {t("git.auth.sshRemote1")} <strong>{t("git.auth.sshRemoteSsh")}</strong> {t("git.auth.sshRemote2")}
              <span className="font-mono">{remote}</span>{t("git.auth.sshRemote3")}
            </div>
            <div className="text-hacker-text-dim text-[10px]">
              {t("git.auth.sshTokenHint")}
            </div>
            <code className="block text-[10px] font-mono text-hacker-info break-all">
              {httpsEquiv
                ? `git remote set-url origin ${httpsEquiv}`
                : "git remote set-url origin https://<host>/<owner>/<repo>.git"}
            </code>
          </div>
        )}

        {error && (
          <div className="text-hacker-error text-xs mb-3 border border-hacker-error/30 p-2 flex items-center gap-1.5">
            <HolafIcon name="alert-triangle" size={12} />
            {error}
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="text-hacker-text-dim text-[10px] block mb-1 flex items-center gap-1.5">
              <HolafIcon name="user" size={10} />
              {t("git.auth.usernameOptional")}
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="input-hacker w-full text-xs"
              placeholder={isGitHub ? t("git.auth.placeholderGithubUser") : isGitLab ? t("git.auth.placeholderGitlabUser") : t("git.auth.placeholderUser")}
              autoFocus
              onKeyDown={(e) => { if (e.key === "Enter") handleSave(); }}
            />
            <div className="text-hacker-text-dim/60 text-[9px] mt-1">
              {t("git.auth.usernameOptionalHint")}
            </div>
          </div>

          <div>
            <label className="text-hacker-text-dim text-[10px] block mb-1 flex items-center gap-1.5">
              <HolafIcon name="key" size={10} />
              {t("git.auth.passwordLabel")}
            </label>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="input-hacker w-full text-xs font-mono"
              placeholder={isGitHub ? "ghp_xxxxxxxxxxxxxxxxxxxx" : isGitLab ? "glpat-xxxxxxxxxxxxxxxxxxxx" : t("git.auth.placeholderToken")}
              onKeyDown={(e) => { if (e.key === "Enter") handleSave(); }}
            />
            {isGitHub && (
              <div className="text-hacker-text-dim/60 text-[9px] mt-1">
                {t("git.auth.patHint1")}{" "}
                <span className="text-hacker-accent">{t("git.auth.patScopeRepo")}</span>{" "}
                {t("git.auth.patHint2")}
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-2 justify-end pt-4">
          <button onClick={onClose} className="btn-hacker text-xs" disabled={loading}>
            {t("git.auth.cancel")}
          </button>
          <button
            onClick={handleSave}
            className="btn-hacker text-xs flex items-center gap-1.5"
            disabled={loading || !token.trim()}
          >
            {loading ? (
              <HolafIcon name="refresh" size={12} className="animate-spin" />
            ) : (
              <HolafIcon name="key" size={12} />
            )}
            {loading ? t("git.auth.saving") : t("git.auth.save")}
          </button>
        </div>
    </ModalDialog>
  );
}