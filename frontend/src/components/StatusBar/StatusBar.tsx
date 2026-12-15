import type { Project, Activity } from "../../types";
import { PiLogo } from "../common/PiLogo";
import { useTranslation } from "../../i18n";
import { resolveActivityDisplay } from "../../utils/activity-label";
import { EMPTY_CONTEXT_STATS, hasKnownContextSize, type ContextStats } from "../../utils/context-usage";
import { requestOpenModelSelector } from "../../utils/open-model-selector";

interface Props {
  activeProject: Project | null;
  isStreaming: boolean;
  streamingStalled?: boolean;
  stats: ContextStats | null;
  session: any;
  connected: boolean;
  activeMode?: string;
  activity?: Activity | null;
  // Sous-agent (`delegate`) encore actif pour ce projet : travail réel pendant
  // le silence de la session principale (évite un faux « stalled »).
  subAgentActive?: boolean;
  onOpenUsage?: () => void;
}

export function StatusBar({
  activeProject,
  isStreaming,
  streamingStalled,
  stats,
  session,
  connected,
  activeMode = "code",
  activity = null,
  subAgentActive = false,
  onOpenUsage,
}: Props) {
  const { t } = useTranslation();
  // Show zero stats when a session exists but stats haven't been populated yet
  const displayStats = stats || (session ? EMPTY_CONTEXT_STATS : null);
  // Taille du contexte CONNUE ? Après une compaction le SDK renvoie
  // `tokens: null` (valeur exacte au prochain message) : on affiche alors un
  // état explicite au lieu d'un nombre périmé — cf. utils/context-usage.ts.
  const ctxKnown = hasKnownContextSize(displayStats);
  const ctxWindowLabel = session?.model?.contextWindow
    ? session.model.contextWindow >= 1000000
      ? `${(session.model.contextWindow / 1000000).toFixed(0)}M`
      : `${(session.model.contextWindow / 1000).toFixed(0)}K`
    : null;

  // ── Libellé d'activité dynamique ──
  // Affiche CE QUE l'agent fait (routage, réflexion, outil, réponse) et couvre
  // les délégations actives (subAgentActive) — décision partagée avec la ligne
  // d'état du composer (utils/activity-label).
  const activityDisplay = resolveActivityDisplay(
    { activity, isStreaming, streamingStalled, subAgentActive },
    t,
  );

  // ── Modèle de la session : jamais un état muet ni un nom opaque ──
  // Trois cas de « modèle fantôme » — exactement ceux qui mènent au « No API key
  // found for the selected model » du SDK :
  //   1. `session.model` absent ;
  //   2. `provider === "unknown"` (sentinelle du SDK ET de `migrateModel`) ;
  //   3. modèle introuvable dans la bibliothèque ⇒ le backend l'annonce via
  //      `modelResolved: false` (champ additif de `getSessionInfo`).
  // Avant : la barre n'affichait RIEN (le nom n'existait pas) et l'utilisateur
  // ne comprenait pas l'erreur qui suivait. Maintenant : état EXPLICITE, cliquable
  // → il ouvre le sélecteur de modèle.
  const modelUnresolved =
    !!session &&
    (!session.model || session.model.provider === "unknown" || session.modelResolved === false);
  // Identifiant brut : affiché SEULEMENT s'il est lisible (jamais un nom inventé,
  // jamais la sentinelle « unknown »).
  const rawModelId = session?.model
    ? session.model.id || session.model.modelId || null
    : null;
  const readableModelId =
    typeof rawModelId === "string" && rawModelId && rawModelId !== "unknown" && rawModelId.length <= 48
      ? rawModelId
      : null;

  return (
    <div className="h-8 status-glow bg-hacker-surface flex items-center px-3 gap-3 text-[11px] shrink-0">
      {/* Project info */}
      {activeProject ? (
        <>
          <span className="text-hacker-accent">
            {activeProject.storage === "ssh" ? "🔗" : activeProject.storage === "smb" ? "💾" : "📁"}{" "}
            {activeProject.name}
          </span>
          <span className="text-hacker-border-bright">│</span>
          <span className="text-hacker-text-dim truncate max-w-[250px]" title={activeProject.cwd}>
            {activeProject.cwd}
          </span>
          {activeProject.git?.branch && (
            <>
              <span className="text-hacker-border-bright">│</span>
              <span className="text-hacker-info">
                {activeProject.git.branch}
              </span>
            </>
          )}
        </>
      ) : (
        <span className="text-hacker-text-dim">{t('statusBar.noProject')}</span>
      )}

      <div className="flex-1" />

      {/* État connexion WS (Lot B) : la prop connected était reçue mais jamais
          affichée. Pastille discrète « Hors ligne » uniquement en cas de perte
          de connexion ; rien n'est affiché quand tout est nominal. */}
      {!connected && (
        <>
          <span className="text-hacker-warn flex items-center gap-1" title={t('header.offline')}>
            <span className="w-1.5 h-1.5 rounded-full bg-hacker-error animate-pulse" />
            {t('header.offline')}
          </span>
          <span className="text-hacker-border-bright">│</span>
        </>
      )}

      {/* Model */}
      {modelUnresolved ? (
        <>
          <button
            type="button"
            data-testid="status-model-missing"
            onClick={() => requestOpenModelSelector()}
            title={session?.modelError || t('statusBar.modelMissingTooltip')}
            className="text-hacker-warn hover:text-hacker-accent cursor-pointer underline decoration-dotted whitespace-nowrap"
          >
            ⚠ {t('statusBar.modelMissing')}
            {readableModelId && <span className="ml-1 opacity-70">({readableModelId})</span>}
          </button>
          <span className="text-hacker-border-bright">│</span>
        </>
      ) : session?.model?.name ? (
        <>
          <span className="text-hacker-text-dim">
            {session.model.name}
          </span>
          <span className="text-hacker-border-bright">│</span>
        </>
      ) : null}

      {/* Active mode */}
      {activeMode && activeMode !== "code" && (
        <>
          <span className="text-hacker-accent">
            <PiLogo className="w-3 h-3 inline" /> {activeMode.toUpperCase()}
          </span>
          <span className="text-hacker-border-bright">│</span>
        </>
      )}

      {/* Thinking level */}
      {session?.thinkingLevel && session.thinkingLevel !== "off" && (
        <>
          <span className="text-hacker-warn/70">
            🧠 {session.thinkingLevel}
          </span>
          <span className="text-hacker-border-bright">│</span>
        </>
      )}

      {/* Streaming / délégation en cours / run principal silencieux */}
      {activityDisplay.visible && (
        <>
          {activityDisplay.kind === "busy" ? (
            <span className="text-hacker-accent flex items-center gap-1" title={activityDisplay.tooltip}>
              <span className="pulse-dot w-1.5 h-1.5" /> {activityDisplay.label}
            </span>
          ) : (
            <span className="text-hacker-warn flex items-center gap-1" title={activityDisplay.tooltip}>
              <span className="w-1.5 h-1.5 rounded-full bg-hacker-warn" /> {activityDisplay.label}
            </span>
          )}
          <span className="text-hacker-border-bright">│</span>
        </>
      )}

      {/* Stats */}
      {displayStats && (
        <>
          {/* Current context: last prompt size (ou état honnête si inconnue) */}
          {ctxKnown ? (
            <span className="text-hacker-text-dim" title={t('statusBar.contextTooltip', displayStats.tokens!.toLocaleString(), displayStats.totalTokens.toLocaleString())}>
              {t('statusBar.ctx', (displayStats.tokens! / 1000).toFixed(1))}
            </span>
          ) : (
            <span className="text-hacker-warn" title={t('statusBar.contextCompactedTooltip', displayStats.totalTokens.toLocaleString())}>
              {t('statusBar.ctxCompacted')}
            </span>
          )}
          <span className="text-hacker-border-bright">│</span>
          <div className="flex items-center gap-1.5">
            <div className="w-16 h-1.5 bg-hacker-border rounded-sm overflow-hidden">
              <div
                className={`h-full transition-all ${
                  (displayStats.contextPercent ?? 0) > 80
                    ? "bg-hacker-warn"
                    : (displayStats.contextPercent ?? 0) > 60
                    ? "bg-hacker-info"
                    : "bg-hacker-accent"
                }`}
                style={{ width: `${Math.min(displayStats.contextPercent ?? 0, 100)}%` }}
              />
            </div>
            <span className="text-hacker-text-dim min-w-[27px]">
              {displayStats.contextPercent === null ? t('statusBar.contextPercentUnknown') : `${displayStats.contextPercent}%`}
            </span>
            {ctxWindowLabel && (
              <span className="text-hacker-text-dim" title={t('statusBar.contextWindow')}>
                /{ctxWindowLabel}
              </span>
            )}
          </div>
          <span className="text-hacker-border-bright">│</span>
          {onOpenUsage && (
            <button onClick={onOpenUsage} className="text-hacker-text-dim hover:text-hacker-accent flex items-center gap-0.5" title={t('usage.title')} aria-label={t('usage.title')}>
              📊
            </button>
          )}
          <span className="text-hacker-border-bright">│</span>
        </>
      )}
    </div>
  );
}