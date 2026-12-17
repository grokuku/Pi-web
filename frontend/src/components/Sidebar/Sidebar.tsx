import { HolafIcon } from "../icons/HolafIcon";
import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { GitPanel } from "./GitPanel";
import { LinkedProjectMenu } from "./LinkedProjectMenu";
import { ProjectSwitcher, type ProjectSessionInfo } from "./ProjectSwitcher";
import { PastConversations } from "./PastConversations";
import { sortProjectsByName } from "../../utils/project-sort";
import { PastConversationViewer } from "../Chat/PastConversationViewer";
import { usePastSessions } from "../../hooks/usePastSessions";
import { DeleteProjectModal } from "../Modals/DeleteProjectModal";
import { NewChatConfirmModal } from "../Modals/NewChatConfirmModal";
import { UpdateAgentModal } from "../Modals/UpdateAgentModal";
import type { SdkBreakingChange } from "../../utils/sdk-update";
import type { Project } from "../../types";
import type { PastSession } from "../../types";
import { useTranslation } from "../../i18n";

interface Props {
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (p: Project) => void;
  onAddProject: () => void;
  onDeleteProject: (p: Project, deleteFiles: boolean) => void;
  session: any;
  projectSessions?: Map<string, ProjectSessionInfo>;
  onSendCommand: (cmd: string) => void;
  onRefreshGit?: () => void;
  // LOT E1 : WS (liste + lecture REST des conversations passées). Fournis par
  // App afin que l'état « conversations » vive ICI (Sidebar) et ne re-rende
  // PAS le chat courant lors de ses mises à jour.
  on: (type: string, cb: (msg: any) => void) => () => void;
  send: (msg: any) => boolean;
  // Rechargement de la liste des projets (après link/unlink d'un sous-projet).
  onProjectsChanged: () => void | Promise<void>;
}

export function Sidebar({
  projects,
  activeProject,
  onSelectProject,
  onAddProject,
  onDeleteProject,
  session,
  projectSessions,
  onSendCommand,
  onRefreshGit,
  onProjectsChanged,
  on,
  send,
}: Props) {
  // ── Conversations passées (LOT E1) ──
  // État local à la Sidebar : ouvrir/rafraîchir la liste ne re-rend que ce
  // sous-arbre, jamais ChatView. Le viewer est une modale portée dans <body>.
  const { sessions: pastSessions, loading: pastSessionsLoading, refresh: refreshPastSessions } = usePastSessions(
    activeProject?.id || "",
    on,
    send,
  );
  const [openPastSession, setOpenPastSession] = useState<PastSession | null>(null);
  // Changer de projet ferme la visionneuse (la session sélectionnée appartient
  // au projet précédent — le sessionId n'a de sens que dans son projet).
  useEffect(() => { setOpenPastSession(null); }, [activeProject?.id]);
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);
  const [confirmNewChat, setConfirmNewChat] = useState(false);
  const [updateAvailable, setUpdataAvailable] = useState(false);
  const [piWebVersion, setPiWebVersion] = useState("?");
  const [piAgentVersion, setPiAgentVersion] = useState("?");
  const [piAgentLatest, setPiAgentLatest] = useState("");
  const [piAgentCurrent, setPiAgentCurrent] = useState("");
  // Garde-fou de mise à jour : ruptures connues + acquittement requis (saut
  // mineur/majeur), renvoyés par GET /api/settings/update-check.
  const [piAgentBreaking, setPiAgentBreaking] = useState<SdkBreakingChange[]>([]);
  const [piAgentRequiresAck, setPiAgentRequiresAck] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [cbmVersion, setCbmVersion] = useState<string | null>(null);
  const [cbmInstalled, setCbmInstalled] = useState(false);
  const { t } = useTranslation();

  // Check for updates on mount
  useEffect(() => {
    fetch("/api/settings/version").then(r => r.json()).then(data => {
      setPiWebVersion(data.piWeb || "?");
      setPiAgentVersion(data.piAgent || "?");
    }).catch(() => {});
    fetch("/api/settings/update-check").then(r => r.json()).then(data => {
      setUpdataAvailable(!!data.updateAvailable);
      if (data.latest) setPiAgentLatest(data.latest);
      if (data.current) setPiAgentCurrent(data.current);
      if (Array.isArray(data.breakingChanges)) setPiAgentBreaking(data.breakingChanges);
      setPiAgentRequiresAck(!!data.requiresAck);
    }).catch(() => {});
    // Check CBM status (version livrée par l'image — plus de bouton de mise à
    // jour : elle passe par une nouvelle image, voir Dockerfile).
    fetch("/api/cbm/status").then(r => r.json()).then(data => {
      setCbmInstalled(data.installed);
      setCbmVersion(data.version);
    }).catch(() => {});
  }, []);

  // Menu contextuel du placeholder lié (projet + ligne ancre du menu porté).
  const [linkedMenuProject, setLinkedMenuProject] = useState<Project | null>(null);
  const linkedMenuAnchorRef = useRef<HTMLElement | null>(null);

  // Ouverture du menu de gestion lié depuis le ProjectSwitcher (bouton lien
  // du projet LIÉ actif) — remplace l'ancien clic sur la ligne du placeholder.
  const handleOpenLinkedMenu = useCallback((p: Project, anchor: HTMLElement) => {
    linkedMenuAnchorRef.current = anchor;
    setLinkedMenuProject(p);
  }, []);

  // ── Sous-projets du placeholder LIÉ actif ──
  // Source UNIQUE de la liste des sous-projets d'un projet lié : la section
  // « Projets liés » du GitPanel (branche + état + « Tout pousser »). La
  // sidebar n'affiche PAS de seconde liste sous le sélecteur (doublon d'UI
  // signalé le 2026-12-17) ; les sous-projets restent sélectionnables via le
  // dropdown du ProjectSwitcher (case « Masquer les projets déjà liés »
  // décochable).
  const linkedSubProjects = useMemo(() => {
    if (!activeProject || activeProject.storage !== "linked" || !Array.isArray(activeProject.linkedProjectIds)) return [];
    const subs = activeProject.linkedProjectIds
      .map((id) => projects.find((p) => p.id === id))
      .filter((p): p is Project => !!p);
    // Même ordre alphabétique que les autres listes de projets (casse/accents
    // ignorés) — appliqué après résolution des sous-projets.
    return sortProjectsByName(subs);
  }, [activeProject, projects]);

  const handleDeleteConfirm = (deleteFiles: boolean) => {
    if (projectToDelete) {
      onDeleteProject(projectToDelete, deleteFiles);
      setProjectToDelete(null);
    }
  };

  return (
    <aside className="h-full border-r border-hacker-border-bright sidebar-zone flex flex-col shrink-0 text-xs">
      {/* ── Projet actuel + sélecteur ── */}
      <div className="p-2 pb-0">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-hacker-accent text-[10px] tracking-widest">{t('sidebar.projects')}</span>
          <button
            onClick={onAddProject}
            className="text-hacker-text-dim hover:text-hacker-accent text-[10px] leading-none"
            title={t('addProject.title')}
            aria-label={t('addProject.title')}
          >
            <HolafIcon name="plus" size={10} />
          </button>
        </div>

        {/* Bloc « projet actuel » + dropdown de sélection (tous les projets).
            Les sessions des autres projets continuent de tourner en parallèle :
            ce sélecteur ne change que le projet affiché (backend/WS inchangés). */}
        <ProjectSwitcher
          projects={projects}
          activeProject={activeProject}
          projectSessions={projectSessions}
          onSelectProject={onSelectProject}
          onDeleteProject={setProjectToDelete}
          onOpenLinkedMenu={handleOpenLinkedMenu}
        />

        {/* ── Conversations passées (LOT E1 — consultation lecture seule) ── */}
        {activeProject && (
          <PastConversations
            sessions={pastSessions}
            loading={pastSessionsLoading}
            onRefresh={refreshPastSessions}
            onOpen={setOpenPastSession}
          />
        )}
      </div>

      {/* ── Git panel ── */}
      {activeProject && (activeProject.git?.remote || activeProject.storage === "linked") && (
        <GitPanel project={activeProject} linkedProjects={linkedSubProjects} onRefresh={onRefreshGit} on={on} />
      )}

      {/* ── Commands ── */}
      <div className="p-2 mt-auto border-t border-hacker-border-bright">
        <div className="text-hacker-accent text-[10px] tracking-widest mb-1.5">{t('sidebar.commands')}</div>
        <div className="flex flex-wrap gap-1">
          {[
            { cmd: "/new", tip: t('sidebar.commandTips.newSession') },
            { cmd: "/compact", tip: t('sidebar.commandTips.compactContext') },
            { cmd: "/clear", tip: t('sidebar.commandTips.clearScreen') },
            { cmd: "/review", tip: t('sidebar.commandTips.reviewMode') },
            { cmd: "/quit", tip: t('sidebar.commandTips.returnToHome') },
            { cmd: "/help", tip: t('sidebar.commandTips.showHelp') },
          ].map(({ cmd, tip }) => (
            <button
              key={cmd}
              onClick={() => cmd === "/new" ? setConfirmNewChat(true) : onSendCommand(cmd)}
              className="text-xs font-bold tracking-wider px-2 py-1 border border-hacker-border text-hacker-text-dim hover:border-hacker-accent/50 hover:text-hacker-accent hover:bg-hacker-accent/5 transition-colors rounded"
              title={tip}
            >
              {cmd}
            </button>
          ))}
        </div>
      </div>

      {/* ── Version footer ── */}
      <div className="border-t border-hacker-border-bright bg-hacker-surface/50 flex flex-col shrink-0">
        <div className="flex items-center justify-between px-2 py-1 text-[10px] text-hacker-text-dim">
          <span>pi-web</span>
          <span className="text-hacker-text-dim/50">v{piWebVersion}</span>
        </div>
        <div className="flex items-center justify-between px-2 py-1 text-[10px] text-hacker-text-dim border-t border-hacker-border/30">
          <span>pi-agent</span>
          {updateAvailable ? (
            /* Mise à jour à chaud : clic → modale de confirmation (audit préalable
               recommandé). Le backend persiste le pin puis redémarre le container. */
            <button
              onClick={() => setUpdateModalOpen(true)}
              className="text-hacker-warn hover:text-hacker-warn/80 flex items-center gap-0.5 font-bold cursor-pointer"
            >
              <HolafIcon name="arrow-up-circle" size={10} />
              {piAgentLatest ? `→${piAgentLatest}` : t('sidebar.updateBadge')}
            </button>
          ) : (
            <span className="text-hacker-text-dim/50">v{piAgentVersion}</span>
          )}
        </div>
        {cbmInstalled && (
          <div className="flex items-center justify-between px-2 py-1 text-[10px] text-hacker-text-dim border-t border-hacker-border/30">
            <span>cbm</span>
            {/* Version FIGÉE par l'image : pas de bouton de mise à jour (elle
                écraserait le binaire de l'image — une mise à jour de CBM =
                une nouvelle image). Version seule, informative. */}
            <span className="text-hacker-text-dim/50">{cbmVersion ? `v${cbmVersion}` : "..."}</span>
          </div>
        )}
      </div>

      {/* ── Menu contextuel du placeholder lié (lier/délier + toggle origines) ── */}
      {linkedMenuProject && (
        <LinkedProjectMenu
          key={linkedMenuProject.id}
          project={linkedMenuProject}
          projects={projects}
          anchor={linkedMenuAnchorRef.current}
          onClose={() => setLinkedMenuProject(null)}
          onProjectsChanged={onProjectsChanged}
        />
      )}

      {/* ── Delete project modal ── */}
      <DeleteProjectModal
        project={projectToDelete}
        onClose={() => setProjectToDelete(null)}
        onConfirm={handleDeleteConfirm}
      />

      {/* ── New conversation confirmation modal (/new) ── */}
      <NewChatConfirmModal
        open={confirmNewChat}
        onClose={() => setConfirmNewChat(false)}
        onConfirm={() => { setConfirmNewChat(false); onSendCommand("/new"); }}
      />

      {/* ── Mise à jour à chaud du SDK pi-agent ── */}
      <UpdateAgentModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        latestVersion={piAgentLatest}
        currentVersion={piAgentCurrent || piAgentVersion}
        breakingChanges={piAgentBreaking}
        requiresAck={piAgentRequiresAck}
      />

      {/* ── Conversation passée en lecture seule (LOT E1) ── */}
      {openPastSession && activeProject && (
        <PastConversationViewer
          projectId={activeProject.id}
          session={openPastSession}
          onClose={() => setOpenPastSession(null)}
        />
      )}
    </aside>
  );
}