/**
 * Hostname d'une URL de remote git, côté frontend.
 *
 * Le backend stocke les identifiants PAR HÔTE (`credentials.enc`, clé =
 * « github.com ») : un seul jeton couvre donc TOUS les dépôts du même hôte.
 * Le panneau Git s'en sert pour prévenir que « Oublier les identifiants »
 * concerne tout l'hôte, et pour nommer l'action globale.
 *
 * Aucune commande réseau : simple analyse de chaîne, symétrique de
 * `hostFromRemoteUrl` (backend/src/projects/git.ts).
 */
export function hostFromRemoteUrl(remote: string | null | undefined): string | null {
  const url = (remote ?? "").trim();
  if (!url) return null;
  // HTTPS / git:// / file:// … : URL standard (SSH traité à part).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^ssh:\/\//i.test(url)) {
    try {
      const hostname = new URL(url).hostname;
      return hostname ? hostname.toLowerCase() : null;
    } catch {
      return null;
    }
  }
  // ssh://git@host/path ou git@host:path
  const sshMatch = url.match(/^(?:ssh:\/\/)?(?:[^@/:]+@)?([^:/]+)[:/]/);
  return sshMatch ? sshMatch[1].toLowerCase() : null;
}

/**
 * Retire les identifiants embarqués d'une URL de remote git.
 *
 * Pourquoi c'est INDISPENSABLE côté client : un utilisateur colle parfois une
 * URL complète (« https://user:glpat-xxx@gitlab.exemple.fr/g/p.git »). Sans
 * nettoyage, ce jeton part dans le champ « URL distante » du projet — donc
 * dans `projects.json`, dans l'historique du navigateur et dans les logs.
 *
 * Symétrique de `backend/src/projects/remote-url.ts`. Ancre sur le DERNIER `@`
 * de l'autorité (un mot de passe peut contenir un `@`).
 *
 *   https://user:token@host/path → https://host/path
 *   https://user@host/path       → https://host/path
 *   git@host:path (SSH)          → inchangé
 */
export function sanitizeRemoteUrl(url: string): string {
  if (!url) return url;
  const match = /^(https?:\/\/)([^/?#]*)([\s\S]*)$/i.exec(url);
  if (!match) return url;
  const [, protocol, authority, rest] = match;
  const at = authority.lastIndexOf("@");
  if (at === -1) return url;
  return `${protocol}${authority.slice(at + 1)}${rest}`;
}
