// ── ProjectSwitcher ──────────────────────────────────
// Bloc « projet actuel » en tête de sidebar : icône + nom du projet courant +
// chevron ▾. Le clic ouvre un dropdown listant TOUS les projets, avec :
//   - champ de recherche (filtrage par nom — indispensable au-delà de ~20
//     projets) ;
//   - case « Masquer les projets déjà liés à un groupe » sous le champ :
//     cochée par défaut à chaque ouverture, elle retire les projets membres
//     d'un groupe lié — les projets liés eux-mêmes et le projet actif restent
//     toujours listés (cf. buildSwitcherCandidates) ;
//   - l'actuel marqué ✓ ;
//   - une dot d'état par projet (délégation en cours / diffusion en cours /
//     bloquée, session active) issue de `projectSessions` ET du store isolé
//     subagentRuns (useHasActiveSubAgentRun) : sans cette seconde source, une
//     délégation non bloquante (session principale déjà settled) n'apparaissait
//     nulle part dans la liste alors que « Délégation en cours… » s'affiche en
//     bas à droite — aucun impact backend/WS ;
//   - suppression à la volée (poubelle au survol, confirmation portée par la
//     DeleteProjectModal de la Sidebar).
// Le clic sur un projet bascule via onSelectProject (mécanisme existant :
// les sessions des autres projets continuent de tourner en parallèle — ce
// composant ne change que le projet AFFICHÉ).
//
// Pattern dropdown : ModelQuickSwitch (createPortal(document.body) en
// position FIXED via useAnchorPosition, fermeture au clic extérieur et à
// Escape). Particularité : ancrage à GAUCHE du bloc — la sidebar est étroite,
// un ancrage à droite ferait sortir le menu de l'écran (même logique que
// LinkedProjectMenu) ; on borne donc la largeur et on clampe le bord gauche.

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HolafIcon } from "../icons/HolafIcon";
import { useTranslation } from "../../i18n";
import { useAnchorPosition } from "../../hooks/useAnchorPosition";
import { useHasActiveSubAgentRun } from "../../stores/subagentRuns";
import { buildSwitcherCandidates } from "../../utils/linked-projects";
import { sortProjectsByName } from "../../utils/project-sort";
import type { Project } from "../../types";

const MENU_WIDTH = 260;

// Sous-ensemble de l'état de session par projet (remonté par App.tsx via la
// prop projectSessions de la Sidebar) lu pour les indicateurs.
export interface ProjectSessionInfo {
  isStreaming: boolean;
  session: any;
  stats: any;
  lastEventAt: number;
  // Canal STATUT serveur (`project_activity`, cf. stores/projectActivity.ts) :
  // true = le serveur voit un run en cours, false = il n'en voit aucun,
  // undefined = inconnu (aucune frame reçue). Seule source encore EXACTE pour
  // un projet qu'on ne regarde plus : depuis l'`unsubscribe` de départ de
  // projet, ses pi_event ne lui parviennent plus (état local figé).
  serverActive?: boolean;
}

// Dots d'état d'un projet (même convention qu'avant la refonte) :
//   - DÉLÉGATION en cours : dot pulsée accent (même source que la ligne d'état
//     du composer — store isolé subagentRuns, lue PAR PROJET). C'est ce dot qui
//     manquait : `projectSessions` ne connaît que le run principal, or une
//     délégation non bloquante continue après `agent_settled` (isStreaming
//     false) et ses events ne touchent jamais projectSessions ;
//   - diffusion en cours : dot pulsée accent (verte dans le thème hacker) ;
//   - diffusion bloquée : dot ambre (BUG-72 : seuil 60s, cf. App.tsx) ;
//   - session active sans diffusion : dot info atténuée.
// PRÉCÉDENCE (alignée sur resolveActivityDisplay / ChatStatusLine) : la
// délégation active l'emporte sur les dots du run principal (un seul dot
// « ça travaille », jamais deux pastilles empilées) et en supprime le « stalled »
// (le silence du run principal est normal pendant une délégation).
//
// `projectId` : projet de la ligne. L'appartenance d'un run est STRICTE (son
// projet de session, étanchéité du store) — en workspace LIÉ, un run du
// composite est marqué du PLACEHOLDER (cwd de la session résolu par le pont
// backend `__piWebResolveProjectIdByCwd__`), donc il allume la ligne du
// placeholder et jamais les lignes des sous-projets : on n'allume PAS un
// sous-projet précis, impossible de savoir lequel le sous-agent vise ; et on
// n'allume PAS le placeholder pour un run d'un sous-projet (session distincte,
// aucune activité de la conversation composite). Sans `projectId`, aucun
// indicateur de délégation n'est lu (repli global du hook interdit ici).
//
// `serverActive` (canal STATUT serveur) : quand il vaut `false`, le projet ne
// travaille PAS — le point s'éteint même si l'état local est resté « actif »
// (projet quitté : ses pi_event ne lui arrivent plus depuis l'unsubscribe, sa
// délégation terminée restait donc à pulser jusqu'à STUCK_RUN_TIMEOUT_MS, 20
// min). Quand il vaut `true` sans que l'état local le sache, un point pulsé
// s'allume (même signification que « diffusion en cours »). `undefined` =
// inconnu → comportement purement local (inchangé).
export function SessionDots({ state, projectId }: { state?: ProjectSessionInfo; projectId?: string }) {
  const { t } = useTranslation();
  const serverActive = state?.serverActive;
  const serverSaysActive = serverActive === true;
  const activeRunForProject = useHasActiveSubAgentRun(projectId);
  const subAgentActive = !!projectId && activeRunForProject && serverActive !== false;
  if (!state && !subAgentActive && !serverSaysActive) return null;
  const isStreaming = (state?.isStreaming ?? false) && serverActive !== false;
  const hasSession = !!state?.session;
  const streamingStalled = isStreaming && state?.lastEventAt
    ? Date.now() - state.lastEventAt > 60_000
    : false;
  // États du run principal, neutralisés quand une délégation travaille.
  const showStalled = !subAgentActive && isStreaming && streamingStalled;
  const showStreaming = !subAgentActive && isStreaming && !streamingStalled;
  // Travail signalé par le serveur mais ignoré de l'état local (projet non
  // affiché) : un seul point pulsé, jamais deux pastilles empilées.
  const showServerActive = !subAgentActive && !showStreaming && !showStalled && serverSaysActive;
  const showIdleSession = hasSession && !isStreaming && !subAgentActive && !serverSaysActive;
  return (
    <>
      {subAgentActive && (
        <span className="pulse-dot w-1.5 h-1.5 rounded-full bg-hacker-accent shrink-0" title={t('activity.delegating')} />
      )}
      {showStreaming && (
        <span className="pulse-dot w-1.5 h-1.5 rounded-full bg-hacker-accent shrink-0" title={t('sidebar.streaming')} />
      )}
      {showServerActive && (
        <span className="pulse-dot w-1.5 h-1.5 rounded-full bg-hacker-accent shrink-0" title={t('sidebar.streaming')} />
      )}
      {showStalled && (
        <span className="w-1.5 h-1.5 rounded-full bg-hacker-warn shrink-0" title={t('sidebar.streamingStalled')} />
      )}
      {showIdleSession && (
        <span className="w-1.5 h-1.5 rounded-full bg-hacker-info/50 shrink-0" title={t('sidebar.sessionActive')} />
      )}
    </>
  );
}

interface Props {
  projects: Project[];
  activeProject: Project | null;
  projectSessions?: Map<string, ProjectSessionInfo>;
  onSelectProject: (p: Project) => void;
  // Suppression : ouvre la modale de confirmation (détenue par Sidebar).
  onDeleteProject: (p: Project) => void;
  // Menu de gestion du placeholder LIÉ courant (lier/délier + toggle origines).
  onOpenLinkedMenu?: (p: Project, anchor: HTMLElement) => void;
}

export function ProjectSwitcher({
  projects,
  activeProject,
  projectSessions,
  onSelectProject,
  onDeleteProject,
  onOpenLinkedMenu,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  // Case « Masquer les projets déjà liés à un groupe » : état par défaut
  // COCHÉ, recréé à chaque ouverture (cf. useEffect ci-dessous) — le dropdown
  // n'est pas démonté, l'état ne doit donc pas persister d'une ouverture à
  // l'autre (même règle que le menu « Lier un projet… », lui démonté).
  const [hideAlreadyLinked, setHideAlreadyLinked] = useState(true);
  const wrapperRef = useRef<HTMLDivElement>(null);   // bloc (pour clic extérieur)
  const buttonRef = useRef<HTMLButtonElement>(null); // zone cliquable ancre
  const dropdownRef = useRef<HTMLDivElement>(null);  // dropdown porté dans <body>
  const searchRef = useRef<HTMLInputElement>(null);

  // Position « fixed » du dropdown porté — recalculée à l'ouverture, au scroll
  // (capture) et au resize tant que le menu est ouvert (pattern ModelQuickSwitch).
  const pos = useAnchorPosition(() => buttonRef.current, open, 4, "project-switcher");
  // pos.right = clientWidth - rect.right → on en déduit le bord droit du bloc
  // (lecture de clientWidth au render : dérivée de pos, déjà ré-émise par le
  // hook au scroll/resize, donc re-render à chaque changement pertinent).
  const vw = pos ? document.documentElement.clientWidth : 0;
  const left = pos
    ? Math.max(8, Math.min(vw - pos.right - MENU_WIDTH, vw - MENU_WIDTH - 8))
    : 0;

  // Fermeture : clic extérieur (hors bloc ET hors dropdown porté) + Escape
  // (pattern ModelQuickSwitch/MobileHeaderMenu).
  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inside =
        (wrapperRef.current && wrapperRef.current.contains(target)) ||
        (dropdownRef.current && dropdownRef.current.contains(target));
      if (!inside) setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  // À l'ouverture : recherche et case réinitialisées (état par défaut coché,
  // recréé à chaque ouverture) + focus du champ (après montage du portail) —
  // le clavier est immédiatement opérationnel.
  useEffect(() => {
    if (!open) return;
    setSearch("");
    setHideAlreadyLinked(true);
    const raf = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Liste affichée = filtre de la case (membres de groupes liés) PUIS recherche
  // par nom ; les deux se cumulent. `hiddenCount` ne compte que les retraits
  // de la case. Le tri alphabétique (insensible casse/accents, numérique
  // naturel) s'applique EN DERNIER — après tous les filtres — et porte aussi
  // sur le projet actif : celui-ci n'est PAS épinglé en tête, il reste
  // identifiable par son marqueur (✓ + couleur accent).
  const { projects: candidates, hiddenCount } = useMemo(
    () => buildSwitcherCandidates(projects, activeProject?.id, hideAlreadyLinked),
    [projects, activeProject?.id, hideAlreadyLinked]
  );
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const visible = q
      ? candidates.filter((p) => p.name.toLowerCase().includes(q))
      : candidates;
    return sortProjectsByName(visible);
  }, [candidates, search]);

  return (
    <div ref={wrapperRef} className="relative">
      {/* Bloc compact : icône + nom + [lien] + chevron */}
      <div
        className={`flex items-center gap-1 border rounded px-1 py-1 transition-colors ${
          open
            ? "border-hacker-accent/50 bg-hacker-accent/5"
            : "border-hacker-border bg-hacker-surface/40 hover:border-hacker-accent/40"
        }`}
      >
        <button
          ref={buttonRef}
          onClick={() => setOpen((o) => !o)}
          className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
          title={t('sidebar.switchProject')}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          <HolafIcon name="folder" size={12} className="text-hacker-accent shrink-0" />
          <span className="truncate text-xs font-bold text-hacker-text">
            {activeProject?.name ?? t('sidebar.noProjects')}
          </span>
        </button>

        {/* Projet LIÉ actif : accès direct au menu de gestion (lier/délier +
            toggle origines) — remplace l'ancien clic sur la ligne du placeholder.
            On ferme le dropdown pour éviter deux portails z-60 superposés. */}
        {activeProject?.storage === "linked" && onOpenLinkedMenu && (
          <button
            onClick={(e) => { setOpen(false); onOpenLinkedMenu(activeProject, e.currentTarget); }}
            className="p-0.5 text-hacker-text-dim/70 hover:text-hacker-accent shrink-0"
            title={t('sidebar.linkedMenu.menuHint')}
            aria-label={t('sidebar.linkedMenu.menuHint')}
          >
            <HolafIcon name="link" size={11} />
          </button>
        )}

        <HolafIcon name="chevron-down"
          size={12}
          className={`text-hacker-text-dim shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </div>

      {/* Dropdown — porté dans <body> en position FIXED pour éviter tout
          clipping par la sidebar (overflow-y-auto) ; z-index 60 au-dessus du
          drawer mobile z-50 / overlay z-40. Ancrage à gauche (cf. en-tête). */}
      {open && pos && createPortal(
        <div
          ref={dropdownRef}
          style={{
            position: "fixed",
            top: pos.top,
            left,
            zIndex: 60,
            width: MENU_WIDTH,
            maxHeight: `calc(100vh - ${pos.top}px - 8px)`,
          }}
          className="flex flex-col bg-hacker-surface border border-hacker-border-bright shadow-lg"
        >
          {/* Recherche (filtre par nom) + case de masquage juste en dessous */}
          <div className="p-1.5 border-b border-hacker-border/50 shrink-0">
            <input
              ref={searchRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('sidebar.searchProject')}
              className="w-full bg-hacker-bg border border-hacker-border px-2 py-1 text-xs text-hacker-text placeholder:text-hacker-text-dim/50 focus:outline-none focus:border-hacker-accent/50"
              aria-label={t('sidebar.searchProject')}
            />
            {/* Case cochée par défaut : retire les membres de groupes liés. Le
                libellé (partagé avec le menu « Lier un projet… ») décrit
                l'effet de l'état coché ; le compteur n'apparaît que si des
                projets sont effectivement masqués. */}
            <label className="mt-1.5 flex items-start gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={hideAlreadyLinked}
                onChange={(e) => setHideAlreadyLinked(e.target.checked)}
                className="mt-px accent-hacker-accent shrink-0"
                data-testid="switcher-hide-already-linked"
              />
              <span className="text-[10px] leading-tight text-hacker-text-dim">
                {t('sidebar.linkedMenu.hideAlreadyLinked')}
                {hideAlreadyLinked && hiddenCount > 0 && (
                  <span className="text-hacker-warn/80">
                    {" · "}
                    {t('sidebar.linkedMenu.hiddenCount', hiddenCount)}
                  </span>
                )}
              </span>
            </label>
          </div>

          {/* Liste de TOUS les projets, triés par nom (casse/accents ignorés) */}
          <div className="flex-1 min-h-0 overflow-y-auto" role="listbox">
            {filtered.map((p) => {
              const isCurrent = activeProject?.id === p.id;
              return (
                <div key={p.id} className="flex items-center group">
                  <button
                    onClick={() => { onSelectProject(p); setOpen(false); }}
                    className={`flex-1 min-w-0 text-left pl-3 pr-1 py-1 flex items-center gap-1.5 text-xs ${
                      isCurrent
                        ? "text-hacker-accent"
                        : "text-hacker-text-dim hover:bg-hacker-border/30 hover:text-hacker-text"
                    }`}
                    role="option"
                    aria-selected={isCurrent}
                  >
                    {p.storage === "linked" && (
                      <HolafIcon name="link" size={10} className="shrink-0 opacity-60" />
                    )}
                    <span className="truncate flex-1">{p.name}</span>
                    <SessionDots state={projectSessions?.get(p.id)} projectId={p.id} />
                    {isCurrent && <HolafIcon name="check" size={12} className="shrink-0" />}
                  </button>
                  {/* Suppression (au survol) — la confirmation reste dans la
                      Sidebar via DeleteProjectModal ; on ferme le dropdown, la
                      modale prenant le focus. */}
                  <button
                    onClick={(e) => { e.stopPropagation(); setOpen(false); onDeleteProject(p); }}
                    className="px-1.5 py-1 text-hacker-text-dim/0 group-hover:text-hacker-error/70 hover:!text-hacker-error transition-colors shrink-0"
                    title={t('sidebar.deleteProject')}
                    aria-label={t('sidebar.deleteProject')}
                  >
                    <HolafIcon name="trash" size={10} />
                  </button>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="px-3 py-2 text-[11px] italic text-hacker-text-dim">
                {/* État vide NON trompeur : la recherche primant sur la case,
                    on distingue « aucun résultat » de « tout est masqué » et
                    du vrai « aucun projet ». */}
                {search.trim()
                  ? t('sidebar.linkedMenu.noMatch')
                  : hideAlreadyLinked && hiddenCount > 0
                    ? t('sidebar.linkedMenu.allHidden')
                    : t('sidebar.noProjects')}
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}