import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, symlinkSync, lstatSync, unlinkSync } from "fs";
import path from "path";
import { join, relative } from "path";
import { v4 as uuid } from "uuid";
import { fileURLToPath } from "url";
import { Mutex } from "../utils/mutex.js";
import { isCwdAllowed } from "../utils/path-security.js";
import { readStateJson, writeFileAtomicSync, StorageCorruptError } from "../utils/atomic-store.js";
import { encryptSmbPassword } from "./smb.js";
import { deleteAttachmentsForProject } from "../routes/attachments.js";
import { purgeProjectNotes } from "../pi/exploration-notes.js";
import { sanitizeRemoteUrl } from "./remote-url.js";
import { selectLinkedSubprojects } from "./linked-subprojects.js";
import type { LinkedSubprojectRef } from "../pi/cbm-project-resolution.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECTS_FILE = path.join(__dirname, "..", "..", "..", ".data", "projects.json");
const projectsMutex = new Mutex();

export type StorageType = "local" | "ssh" | "smb" | "linked";
export type VersioningType = "git" | "standalone";
export type GitProvider = "github" | "gitlab" | "other";

export interface GitInfo {
  remote: string;
  branch: string;
  provider?: GitProvider;
  autoSync?: boolean;
  lastSync: string | null;
}

export interface Project {
  id: string;
  name: string;
  storage: StorageType;
  versioning: VersioningType;
  cwd: string;
  // Projet LIÉ : ids des sous-projets regroupés (placeholder + symlinks).
  // Seulement pour storage === "linked" ; sous-projets locaux uniquement.
  linkedProjectIds?: string[];
  // SSH config
  ssh?: {
    host: string;
    port: number;
    username: string;
    keyPath?: string;
    remotePath: string;
  };
  // SMB config
  smb?: {
    share: string;
    mountPoint: string;
    username?: string;
    password?: string;
    domain?: string;
  };
  git?: GitInfo;
  // Session persistence
  lastSessionId?: string;  // Resume this Pi session on reconnect
  lastActiveAt?: string;    // When the project was last active
  createdAt: string;
  updatedAt: string;
}

function ensureDataDir(): void {
  const dir = path.dirname(PROJECTS_FILE);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function migrateProject(p: any): Project {
  // Migrate from legacy "type" field to "storage"
  if (!p.storage && p.type) {
    p.storage = p.type;
    delete p.type;
  }
  // Add default versioning if missing
  if (!p.versioning) {
    p.versioning = p.git?.remote ? "git" : "standalone";
  }
  // Add default git provider if missing
  if (p.versioning === "git" && p.git && !p.git.provider) {
    const remote = p.git.remote || "";
    if (remote.includes("github.com")) p.git.provider = "github";
    else if (remote.includes("gitlab.com") || remote.includes("gitlab.")) p.git.provider = "gitlab";
    else p.git.provider = "other";
  }
  // Default autoSync
  if (p.git && p.git.autoSync === undefined) {
    p.git.autoSync = false;
  }
  return p as Project;
}

function loadProjects(): Project[] {
  ensureDataDir();
  // ⚠️ `readStateJson` lève `StorageCorruptError` si le fichier EXISTE sans
  // être lisible (au lieu de l'ancien « return [] » silencieux) : repartir
  // d'une liste vide faisait écraser l'original par le premier enregistrement
  // suivant. Un fichier ABSENT (premier démarrage) reste légitime.
  const raw = readStateJson(PROJECTS_FILE);
  if (raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new StorageCorruptError(PROJECTS_FILE, "expected a JSON array of projects");
  }
  return raw
    .map(migrateProject)
    .filter((p) => {
      // Sécurité : un projet dont le cwd est invalide (ex: /etc ou un
      // symlink sortant) ne doit jamais être utilisé par les routes.
      if (!p.cwd || !isCwdAllowed(p.cwd)) {
        console.error(
          `[Projects] Projet ignoré (cwd non autorisé) : ${p.name || p.id} -> ${p.cwd}`
        );
        return false;
      }
      return true;
    });
}

function saveProjects(projects: Project[]): void {
  ensureDataDir();
  // Écriture atomique (tmp + rename) : un crash en cours d'écriture ne peut
  // plus laisser un projects.json tronqué (= « aucun projet » au démarrage
  // suivant, puis écrasement définitif par le premier enregistrement).
  writeFileAtomicSync(PROJECTS_FILE, JSON.stringify(projects, null, 2));
}

export function getAllProjects(): Project[] {
  // BUG-36: lectures non protégées par le mutex — risque faible car saveProjects
  // écrit de façon atomique (tmp + rename) : un lecteur voit toujours un fichier complet.
  // Rendre ces fonctions async casserait trop d'appelants. Accepté tel quel.
  return loadProjects();
}

export function getProject(id: string): Project | undefined {
  return loadProjects().find((p) => p.id === id);
}

export function getProjectByName(name: string): Project | undefined {
  return loadProjects().find((p) => p.name === name);
}

// ── Pont global : sous-projets ORDONNÉS d'un workspace lié ─────────────────
// L'extension codebase-memory (chargée par jiti, MÊME process) doit énumérer
// les sous-projets d'un composite de façon DÉTERMINISTE (ordre linkedProjectIds)
// pour la fédération, l'indexation et la carte du repo. Le fichier
// projects.json vit dans /app/.data (hors repo) et l'extension ne doit PAS le
// lire directement : elle consomme ce pont publié au chargement du module, dans
// le même style que `__piWebResolveProjectIdByCwd__` (backend/src/pi/session.ts).
// Repli de l'extension si le pont est absent : énumération triée des symlinks.
const LINKED_SUBPROJECTS_KEY = "__piWebGetLinkedSubprojects__";

/** Sous-projets ordonnés du projet lié dont le cwd correspond exactement. */
export function getLinkedSubprojectsByCwd(cwd: string): LinkedSubprojectRef[] {
  if (!cwd) return [];
  let target = cwd;
  try {
    target = path.resolve(cwd);
  } catch {}
  const projects = loadProjects();
  const project = projects.find((p) => {
    let pc = p.cwd;
    try {
      pc = path.resolve(p.cwd);
    } catch {}
    return pc === target;
  });
  return selectLinkedSubprojects(project, projects);
}

(globalThis as any)[LINKED_SUBPROJECTS_KEY] = getLinkedSubprojectsByCwd;

/**
 * Résout les cibles d'un commit+push à partir d'un projet.
 *
 * Contrat clé du GitPanel : pousser un SOUS-PROJET ≠ pousser le GROUPE.
 *  - projet normal / sous-projet local : → [project] (push SEUL ce dépôt) ;
 *  - placeholder LIÉ (storage === "linked") : → la liste des sous-projets
 *    locaux (mode agrégateur = le bouton « Push All »).
 *
 * Permet de tester unitairement cette résolution sans toucher au disque.
 */
export function resolvePushRepos(project: Project): Project[] {
  if (project.storage !== "linked") return [project];
  return (project.linkedProjectIds || [])
    .map((id) => getProject(id))
    .filter((p): p is NonNullable<typeof p> => !!p && p.storage === "local");
}

/**
 * Valide la création d'un projet LIÉ : minimum 2 sous-projets, tous locaux,
 * existants, pas eux-mêmes des projets liés (1 niveau maximum).
 */
function validateLinkedProject(projects: Project[], name: string, linkedProjectIds?: string[]): void {
  if (!Array.isArray(linkedProjectIds) || linkedProjectIds.length < 2) {
    throw new Error("A linked project requires at least 2 existing local projects");
  }
  if (new Set(linkedProjectIds).size !== linkedProjectIds.length) {
    throw new Error("Duplicate project in linked project list");
  }
  for (const id of linkedProjectIds) {
    const sub = projects.find((p) => p.id === id);
    if (!sub) {
      throw new Error(`Linked project not found: ${id}`);
    }
    if (sub.storage === "linked") {
      throw new Error(`Project "${sub.name}" is itself a linked project (nested linked projects are not supported)`);
    }
    if (sub.storage !== "local" && sub.storage !== "smb") {
      throw new Error(`Project "${sub.name}" is a ${sub.storage} project — linked projects only support local and SMB (mounted) sub-projects`);
    }
  }
}

/**
 * Crée le placeholder du projet lié : un dossier contenant un symlink par
 * sous-projet (niveau 1, liens RELATIFS pour survivre aux déplacements de
 * volume). Le nom du symlink = nom du sous-projet (lisible pour le LLM).
 * rm -rf sur ce dossier défait les symlinks sans toucher aux sous-projets
 * (comportement POSIX confirmé par prototype).
 */
function createLinkedPlaceholder(cwd: string, projects: Project[], linkedProjectIds: string[]): void {
  if (existsSync(cwd)) {
    const entries = readdirSync(cwd);
    if (entries.length > 0) {
      throw new Error(`Linked project directory already exists and is not empty: ${cwd}`);
    }
  } else {
    mkdirSync(cwd, { recursive: true });
  }
  for (const id of linkedProjectIds) {
    const sub = projects.find((p) => p.id === id)!;
    const linkPath = join(cwd, sub.name);
    const target = relative(cwd, sub.cwd); // RELATIF — le placeholder suit si /projects est déplacé
    symlinkSync(join(target, "/"), linkPath, "dir");
    console.log(`[Projects] Linked placeholder: ${linkPath} -> ${target}/`);
  }
  // Fichier marqueur : (a) exclut le placeholder du CBM (l'indexation suivrait
  // les symlinks et mélangerait 2 dépôts), (b) documente le groupe sur disque.
  writeFileSync(
    join(cwd, ".pi-web-linked"),
    JSON.stringify({ linked: true, linkedProjectIds, createdAt: new Date().toISOString() }, null, 2),
    "utf-8"
  );
}

export async function createProject(
  name: string,
  storage: StorageType,
  cwd: string,
  versioning: VersioningType = "standalone",
  git?: Partial<GitInfo>,
  ssh?: Project["ssh"],
  smb?: Project["smb"],
  linkedProjectIds?: string[]
): Promise<Project> {
  return projectsMutex.run(() => {
    const projects = loadProjects();

  if (!storage || !cwd) {
    throw new Error("name, storage, and cwd are required");
  }
  if (!name) {
    throw new Error("name, storage, and cwd are required");
  }
  if (!/^[a-zA-Z0-9_\-. ]+$/.test(name)) {
    throw new Error("Project name can only contain letters, numbers, spaces, hyphens, underscores, and dots");
  }
  if (!["local", "ssh", "smb", "linked"].includes(storage)) {
    throw new Error(`Invalid storage type: ${storage}`);
  }
  if (!["git", "standalone"].includes(versioning)) {
    throw new Error(`Invalid versioning type: ${versioning}`);
  }
  if (projects.some((p) => p.name === name)) {
    throw new Error(`Project "${name}" already exists`);
  }
  if (projects.some((p) => p.cwd === cwd)) {
    throw new Error(`A project already uses working directory: ${cwd}`);
  }

  // Sécurité : refuser les cwd hors des racines de travail autorisées.
  // Sinon un appelant authentifié pourrait créer un projet avec cwd=/etc
  // puis lire des fichiers sensibles via les endpoints de fichiers.
  if (!isCwdAllowed(cwd)) {
    throw new Error("Working directory must be within an allowed root (/projects, /mnt/smb)");
  }

  // Projet LIÉ : un placeholder contenant des symlinks vers plusieurs projets
  // locaux existants, pour travailler dessus comme un projet unique.
  if (storage === "linked") {
    validateLinkedProject(projects, name, linkedProjectIds);
    createLinkedPlaceholder(cwd, projects, linkedProjectIds!);
  }

  // cwd is the full path (frontend already includes the project name as subfolder)
  if (!existsSync(cwd)) {
    mkdirSync(cwd, { recursive: true });
    console.log(`[Projects] Created project directory: ${cwd}`);
  }
  let gitProvider: GitProvider | undefined;
  if (git?.remote) {
    const r = sanitizeRemoteUrl(git.remote).toLowerCase();
    if (r.includes("github.com")) gitProvider = "github";
    else if (r.includes("gitlab.com") || r.includes("gitlab.")) gitProvider = "gitlab";
    else gitProvider = git?.provider || "other";
  }

  const now = new Date().toISOString();
  const project: Project = {
    id: uuid(),
    name,
    storage,
    versioning,
    cwd,
    linkedProjectIds: storage === "linked" ? linkedProjectIds : undefined,
    ssh,
    smb: smb ? { ...smb, password: smb.password ? encryptSmbPassword(smb.password) : undefined } : undefined,
    git: versioning === "git" ? {
      remote: git?.remote ? sanitizeRemoteUrl(git.remote) : "",
      // ⚠️ PAS de repli « main » : une branche vide = « branche par défaut du
      // dépôt distant ». Ce défaut-là forçait `git clone --branch main` et
      // faisait échouer le clone des dépôts en `master`/`develop`. La vraie
      // branche est renseignée ensuite par `syncGitInfo` (git status).
      branch: git?.branch?.trim() || "",
      provider: gitProvider,
      autoSync: git?.autoSync ?? false,
      lastSync: git?.lastSync || null,
    } : undefined,
    createdAt: now,
    updatedAt: now,
  };

  projects.push(project);
  saveProjects(projects);
  return project;
  });
}

/**
 * Reconstruit les symlinks du placeholder d'un projet LIÉ selon la liste
 * fournie : crée les symlinks manquants et retire ceux des sous-projets qui
 * ne sont plus liés. Met aussi à jour le marqueur `.pi-web-linked`.
 * Helper partagé par l'ajout et le retrait de liens (cohérence disque/métadonnées).
 */
function syncPlaceholderLinks(cwd: string, projects: Project[], linkedProjectIds: string[]): void {
  if (!existsSync(cwd)) {
    mkdirSync(cwd, { recursive: true });
  }
  const idSet = new Set(linkedProjectIds);

  // Retire les symlinks obsolètes (sous-projets retirés) sans toucher au marqueur.
  for (const entry of readdirSync(cwd)) {
    const entryPath = join(cwd, entry);
    let isLink = false;
    try {
      isLink = lstatSync(entryPath).isSymbolicLink();
    } catch {
      continue; // entrée supprimée entre-temps
    }
    if (!isLink) continue;
    // Un symlink correspond à un sous-projet : on le retire s'il n'est plus lié.
    const sub = projects.find((p) => p.name === entry);
    if (sub && !idSet.has(sub.id)) {
      unlinkSync(entryPath);
      console.log(`[Projects] Linked placeholder: removed ${entryPath}`);
    }
  }

  // Crée les symlinks manquants pour les sous-projets liés.
  for (const id of linkedProjectIds) {
    const sub = projects.find((p) => p.id === id);
    if (!sub) continue;
    const linkPath = join(cwd, sub.name);
    if (existsSync(linkPath)) continue; // déjà présent
    const target = relative(cwd, sub.cwd); // RELATIF — le placeholder suit si /projects est déplacé
    symlinkSync(join(target, "/"), linkPath, "dir");
    console.log(`[Projects] Linked placeholder: ${linkPath} -> ${target}/`);
  }

  // Met à jour le marqueur en préservant la date de création d'origine.
  const markerPath = join(cwd, ".pi-web-linked");
  let createdAt = new Date().toISOString();
  if (existsSync(markerPath)) {
    try {
      const existing = JSON.parse(readFileSync(markerPath, "utf-8"));
      if (existing.createdAt) createdAt = existing.createdAt;
    } catch {
      // marqueur illisible → on repart sur la date courante
    }
  }
  writeFileSync(
    markerPath,
    JSON.stringify({ linked: true, linkedProjectIds, createdAt }, null, 2),
    "utf-8"
  );
}

/**
 * Ajoute un sous-projet lié à un projet LIÉ existant, puis resynchronise les
 * symlinks du placeholder sur disque.
 */
export async function addLinkedProject(id: string, subProjectId: string): Promise<Project> {
  return projectsMutex.run(() => {
    const projects = loadProjects();
    const project = projects.find((p) => p.id === id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (project.storage !== "linked") throw new Error("Project is not a linked project");
    if (subProjectId === id) throw new Error("Cannot link a project to itself");

    const current = project.linkedProjectIds || [];
    if (current.includes(subProjectId)) throw new Error("Project is already linked");

    const newList = [...current, subProjectId];
    // Réutilise validateLinkedProject : existence, local/SMB (pas ssh), pas
    // imbriqué (pas un placeholder), pas de doublon, minimum de sous-projets.
    validateLinkedProject(projects, project.name, newList);

    project.linkedProjectIds = newList;
    project.updatedAt = new Date().toISOString();
    syncPlaceholderLinks(project.cwd, projects, newList);
    saveProjects(projects);
    return project;
  });
}

/**
 * Retire un sous-projet lié d'un projet LIÉ existant, puis resynchronise les
 * symlinks du placeholder sur disque. Refuse de descendre sous 1 sous-projet.
 */
export async function removeLinkedProject(id: string, subId: string): Promise<Project> {
  return projectsMutex.run(() => {
    const projects = loadProjects();
    const project = projects.find((p) => p.id === id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (project.storage !== "linked") throw new Error("Project is not a linked project");

    const current = project.linkedProjectIds || [];
    if (!current.includes(subId)) throw new Error("Linked project not found in this project");
    if (current.length <= 1) throw new Error("A linked project requires at least 1 sub-project");

    const newList = current.filter((x) => x !== subId);
    project.linkedProjectIds = newList;
    project.updatedAt = new Date().toISOString();
    syncPlaceholderLinks(project.cwd, projects, newList);
    saveProjects(projects);
    return project;
  });
}

// Fusionne un patch dans un projet existant : champs non modifiables (id,
// createdAt) préservés, `updatedAt` horodaté. Pure et exportée pour être
// testable — garantit notamment qu'un RENOMMAGE (patch { name }) ne touche ni
// le cwd ni les linkedProjectIds (ils sont recopiés tels quels via le spread).
// Aucune restriction de type de stockage : un projet `linked` peut être
// renommé comme n'importe quel autre.
export function mergeProjectUpdate(
  current: Project,
  updates: Partial<Omit<Project, "id" | "createdAt">>,
  updatedAt: string
): Project {
  return {
    ...current,
    ...updates,
    id: current.id,
    createdAt: current.createdAt,
    updatedAt,
  };
}

export async function updateProject(
  id: string,
  updates: Partial<Omit<Project, "id" | "createdAt">>
): Promise<Project> {
  return projectsMutex.run(() => {
    const projects = loadProjects();
    const index = projects.findIndex((p) => p.id === id);

    if (index === -1) throw new Error(`Project not found: ${id}`);

    // Sécurité : un cwd mis à jour doit aussi rester sous une racine autorisée.
    if (updates.cwd !== undefined && !isCwdAllowed(updates.cwd)) {
      throw new Error("Working directory must be within an allowed root (/projects, /mnt/smb)");
    }

    projects[index] = mergeProjectUpdate(projects[index], updates, new Date().toISOString());

    // Sécurité : ne jamais persister de credentials dans le remote stocké.
    if (projects[index].git?.remote) {
      projects[index].git.remote = sanitizeRemoteUrl(projects[index].git.remote);
    }

    saveProjects(projects);
    return projects[index];
  });
}

export async function deleteProject(id: string, deleteFiles: boolean = false): Promise<void> {
  return projectsMutex.run(() => {
    const projects = loadProjects();
    const project = projects.find((p) => p.id === id);
    if (!project) {
      throw new Error(`Project not found: ${id}`);
    }

    const cwd = project.cwd;
    const storage = project.storage;

    // Sécurité : refuser la suppression d'un projet référencé par un projet
    // LIÉ (sinon les symlinks du placeholder deviendraient des dangling links).
    for (const other of projects) {
      if (other.storage === "linked" && Array.isArray(other.linkedProjectIds) && other.linkedProjectIds.includes(id)) {
        throw new Error(`Cannot delete: project is linked in "${other.name}" — remove it from that linked project first`);
      }
    }

    // Remove from projects list
    const filtered = projects.filter((p) => p.id !== id);
    saveProjects(filtered);

    // Delete associated attachments
    deleteAttachmentsForProject(id);

    // Purge du Carnet d'exploration (P2) : les notes sont un stockage hors repo
    // indexé par projectId (.data/harness-notes/<projectId>/). Best-effort : une
    // purge ratée ne doit JAMAIS faire échouer la suppression du projet.
    try {
      if (purgeProjectNotes(id)) {
        console.log(`[Projects] Carnet d'exploration purgé pour le projet ${project.name}`);
      }
    } catch (e: any) {
      console.error(`[Projects] Purge du carnet d'exploration impossible pour ${project.name}:`, e?.message || e);
    }

    // Delete files only if requested AND it's a local project
    if (deleteFiles && storage === "local" && cwd) {
      try {
        // Check if directory exists and is a project directory (safety check)
        if (existsSync(cwd)) {
          console.log(`[Projects] Deleting project directory: ${cwd}`);
          rmSync(cwd, { recursive: true, force: true });
        }
      } catch (e: any) {
        console.error(`[Projects] Failed to delete directory ${cwd}:`, e.message);
        // Don't throw - project is already removed from list
      }
    }

    // For remote projects (ssh/smb), we NEVER delete remote content
    if (deleteFiles && (storage === "ssh" || storage === "smb")) {
      console.log(`[Projects] Skipping remote file deletion for ${storage} project: ${project.name}`);
    }
  });
}

export async function updateProjectGit(
  id: string,
  gitInfo: Partial<GitInfo>
): Promise<Project> {
  return projectsMutex.run(() => {
    const projects = loadProjects();
    const index = projects.findIndex((p) => p.id === id);
    if (index === -1) throw new Error(`Project not found: ${id}`);

    projects[index].git = {
      ...projects[index].git,
      ...gitInfo,
      remote: gitInfo.remote ? sanitizeRemoteUrl(gitInfo.remote) : projects[index].git?.remote || "",
      branch: gitInfo.branch?.trim() || projects[index].git?.branch || "",
      lastSync: gitInfo.lastSync !== undefined ? gitInfo.lastSync : projects[index].git?.lastSync || null,
    };
    projects[index].updatedAt = new Date().toISOString();

    saveProjects(projects);
    return projects[index];
  });
}

/** Reorder projects — takes an array of project IDs in the desired order */
export async function reorderProjects(orderedIds: string[]): Promise<Project[]> {
  return projectsMutex.run(() => {
    const projects = loadProjects();
    const idSet = new Set(orderedIds);

    // Validate all IDs exist
    for (const id of orderedIds) {
      if (!projects.find((p) => p.id === id)) {
        throw new Error(`Project not found: ${id}`);
      }
    }

    // Build reordered array: ordered IDs first, then any not mentioned (appended at end)
    const reordered: Project[] = orderedIds.map(id => projects.find((p) => p.id === id)!);
    for (const p of projects) {
      if (!idSet.has(p.id)) reordered.push(p);
    }

    saveProjects(reordered);
    return reordered;
  });
}
