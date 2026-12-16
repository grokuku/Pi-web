import { ModalDialog } from "../common/ModalDialog";
import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { HolafIcon } from "../icons/HolafIcon";
import { PiLogo } from "../common/PiLogo";
import { useTranslation } from "../../i18n";
import { useAnchorPosition } from "../../hooks/useAnchorPosition";
import { RoutingConfigModal } from "../Modals/RoutingConfigModal";
import { toast } from "../../utils/holaf-toast";
import { onOpenModelSelectorRequest } from "../../utils/open-model-selector";
import { thinkingLevelsForModel, clampThinkingLevel, resolveModelCapability, DEFAULT_ROUTING_CONFIG } from "../../types";
import type { ModelLibrary, RegisteredModel, AgentMode, ProjectModeConfig, ProjectModeState, ProviderConfig, RoutingConfig } from "../../types";

/**
 * UN SEUL contrôle dans la barre du haut : interrupteur ROUTING + sélecteur de
 * modèle (les deux anciens chips « Modèle par défaut » et « ROUTING » ont été
 * fusionnés).
 *
 * | Interrupteur | Mode du projet | Qui décide du modèle |
 * |---|---|---|
 * | OFF (défaut) | `code` | le SÉLECTEUR (actif) |
 * | ON | `harness` | le ROUTAGE seul — le sélecteur est GRISÉ (visible, non cliquable) |
 *
 * Source de vérité de l'interrupteur : l'ÉTAT EFFECTIF du routage — les TROIS
 * conditions que le moteur applique réellement, calculées par le backend
 * (`GET /api/model-library/projects/:id/mode` → `routingState`) :
 *   1. `harness.routing.enabled` du projet (écrit par CET interrupteur) ;
 *   2. kill switch serveur (`ROUTING_ENABLED`) ;
 *   3. mode effectif `harness` (le moteur n'applique rien hors harness).
 * L'interrupteur affiche « ROUTING · actif » UNIQUEMENT si les trois sont vrais :
 * il ne peut donc jamais annoncer un routage qui ne route pas.
 *
 * Il écrit les DEUX réglages : `routing.enabled` (route de configuration du
 * routage) PUIS le mode (bascule WebSocket).
 */

/** Mode « le sélecteur décide » (modèle par défaut du projet). */
const SELECTOR_MODE: AgentMode = "code";
/** Mode « le routage décide » (les 4 catégories s'appliquent). */
const ROUTING_MODE: AgentMode = "harness";

interface Props {
  activeMode?: string;
  activeProjectId?: string;
  modelChangeVersion?: number;
  onModeSwitch?: (mode: AgentMode) => void;
  onModelApplied?: () => void;
  /** Current session info (for context usage checks) */
  session?: any;
}

export function ModelQuickSwitch({ activeMode, activeProjectId, modelChangeVersion, onModeSwitch, onModelApplied, session }: Props) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [library, setLibrary] = useState<ModelLibrary | null>(null);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [showRoutingConfig, setShowRoutingConfig] = useState(false);
  /** État EFFECTIF du routage pour le projet actif (route existante GET .../mode). */
  const [modeState, setModeState] = useState<ProjectModeState | null>(null);
  /** Bascule en cours : évite un double envoi (aller-retour réseau). */
  const [switching, setSwitching] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Position « fixed » du menu porté — recalculée au clic, au scroll et au
  // resize tant que le menu est ouvert (pattern useAnchorPosition).
  const pos = useAnchorPosition(() => ref.current, menuOpen, 4, menuOpen ? "default-model" : "none");

  const loadLibrary = useCallback(async () => {
    try {
      const res = await fetch("/api/model-library");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setLibrary(data && typeof data === "object" && !Array.isArray(data) ? data : null);
    } catch (e) { console.error("[ModelQuickSwitch] Failed to load model library:", e); }
  }, []);

  const loadProviders = useCallback(async () => {
    try {
      const res = await fetch("/api/providers");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setProviders(Array.isArray(data) ? data : []);
    } catch (e) { console.error("[ModelQuickSwitch] Failed to load providers:", e); }
  }, []);

  useEffect(() => { loadLibrary(); loadProviders(); }, [loadLibrary, loadProviders]);
  // Reload when models change externally (e.g. from ModelLibraryModal)
  useEffect(() => { loadLibrary(); }, [modelChangeVersion, loadLibrary]);

  /**
   * Relit l'état EFFECTIF du routage du projet actif : route EXISTANTE
   * `GET /api/model-library/projects/:id/mode`, qui renvoie `routingState`
   * (les 3 conditions + `active`, calculé par le backend — aucune duplication de
   * logique ici). En cas d'échec, l'état est remis à `null` : l'interrupteur
   * n'affirme alors PAS être actif (jamais un état inventé).
   */
  const loadModeState = useCallback(async () => {
    if (!activeProjectId) { setModeState(null); return; }
    try {
      const res = await fetch(`/api/model-library/projects/${activeProjectId}/mode`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setModeState(data && typeof data === "object" ? (data as ProjectModeState) : null);
    } catch (e) {
      console.error("[ModelQuickSwitch] Failed to load routing state:", e);
      setModeState(null);
    }
  }, [activeProjectId]);

  // Relecture au changement de projet, après une modification de modèles, et
  // quand le mode effectif bouge (bascule WebSocket) : l'affichage suit l'état
  // réel, jamais l'intention.
  useEffect(() => { loadModeState(); }, [loadModeState, modelChangeVersion, activeMode]);

  // Close on click outside — vérifie à la fois le groupe (ref) et le dropdown
  // porté dans <body> (pattern MobileHeaderMenu).
  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inside =
        (ref.current && ref.current.contains(target)) ||
        (dropdownRef.current && dropdownRef.current.contains(target));
      if (!inside) setMenuOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [menuOpen]);

  // État de l'interrupteur = ÉTAT EFFECTIF calculé par le backend (les 3
  // conditions). `harness.enabled` n'y entre pas : ce n'est pas ce que lit le
  // moteur. Tant que l'état n'est pas connu (chargement, erreur réseau),
  // l'interrupteur n'est PAS allumé : on n'annonce jamais « actif » à l'aveugle.
  const routingState = modeState?.routingState ?? null;
  const routingOn = routingState?.active === true;
  /** Kill switch GLOBAL coupé côté serveur : l'interrupteur n'a aucun effet. */
  const routingBlocked = routingState?.globalEnabled === false;
  // Sélecteur grisé : décidé par le MODE (harnais = le routage ou les catégories
  // choisissent le modèle, jamais le sélecteur « modèle par défaut »).
  const selectorLocked = activeMode === ROUTING_MODE;

  // Get project mode config
  const pm: ProjectModeConfig = activeProjectId
    ? (library?.projectModes?.[activeProjectId] || defaultProjectMode())
    : defaultProjectMode();

  const getModelForMode = (mode: AgentMode): RegisteredModel | null => {
    const modelId = (pm as any)[mode]?.modelId;
    if (modelId && library) {
      const m = library.models.find(m => m.id === modelId);
      if (m) return m;
    }
    // Fall back to default model
    if (library?.defaultModelId) {
      return library.models.find(m => m.id === library.defaultModelId) || null;
    }
    return library?.models[0] || null;
  };

  /**
   * `modelId` du mode + modèle RETENU, en SIGNALANT le repli :
   * quand le `modelId` enregistré pour le mode n'existe plus dans la
   * bibliothèque (fournisseur ou modèle supprimé, ou `modelId` invalide écrit
   * avant la validation de `PUT /mode`), la résolution retombait
   * SILENCIEUSEMENT sur le modèle par défaut : l'utilisateur croyait avoir
   * choisi un modèle et en obtenait un autre (puis « No API key found for the
   * selected model » côté SDK). Le repli reste (il évite une session sans
   * modèle), mais il est désormais AFFICHÉ.
   */
  const resolveModeModel = (
    mode: AgentMode,
  ): { model: RegisteredModel | null; orphanedModelId: string | null } => {
    const configuredId = (pm as any)[mode]?.modelId as string | null | undefined;
    const model = getModelForMode(mode);
    const orphaned =
      configuredId && library && !library.models.some(m => m.id === configuredId)
        ? configuredId
        : null;
    return { model, orphanedModelId: orphaned };
  };

  // Modèle affiché par le sélecteur = MODÈLE PAR DÉFAUT du projet (mode code).
  // C'est aussi le repli explicite d'une catégorie de routage vide (backend :
  // pickRoutingDefaultModel → projectModes[<id>].code.modelId).
  const { model: defaultModel, orphanedModelId: orphanedSelectorModelId } =
    resolveModeModel(SELECTOR_MODE);

  const [compactConfirm, setCompactConfirm] = useState<{ modelId: string; currentTokens: number; newWindow: number } | null>(null);

  /**
   * Lit la configuration de mode COMPLÈTE du projet (route existante).
   * Lève en cas d'échec : on refuse alors d'écrire plutôt que d'envoyer une
   * config partielle (la route REMPLACE le bloc `harness.routing` entier — un
   * objet incomplet effacerait les 4 catégories).
   */
  const fetchModeState = useCallback(async (projectId: string): Promise<ProjectModeState | null> => {
    const res = await fetch(`/api/model-library/projects/${projectId}/mode`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data && typeof data === "object" ? (data as ProjectModeState) : null;
  }, []);

  /**
   * Interrupteur ROUTING = SEUL contrôle de l'état du routage.
   *
   * Il écrit les TROIS réglages, par deux chemins EXISTANTS (aucune route neuve) :
   *   1. `harness.routing.enabled` ET le VERROU `harness.enabled` via
   *      `PUT /api/model-library/projects/:id/mode` (la route que la modale
   *      « Configuration du routage » utilise déjà), corps
   *      `{ mode: "harness", enabled, routing: { ...config, enabled } }` — ici
   *      `mode: "harness"` n'est QUE le garde d'acceptation de
   *      `enabled`/`routing` par la route (400 sinon) : elle ne persiste pas le
   *      mode actif ;
   *   2. le MODE effectif via le `mode_switch` WebSocket (`applyModeToSession` →
   *      `setProjectActiveMode`) : c'est lui qui fait ROUTER, le moteur
   *      n'appliquant le routage qu'en mode `harness`.
   *
   * POURQUOI `enabled` : `switchMode` (backend/src/pi/session.ts) refuse tout
   * mode ≠ `code` dont `[mode].enabled` est faux (« Mode harness is not
   * enabled »). Un projet NEUF naît avec `harness.enabled: false`
   * (`createDefaultProjectMode`) : sans ce champ, l'interrupteur écrivait la
   * config de routage puis voyait sa bascule de mode REFUSÉE. `enabled` ne
   * conditionne que cette garde et un défaut rétro-compatible d'`activeMode` :
   * l'écrire n'active aucune fonctionnalité (l'activation réelle est indexée sur
   * le MODE).
   *
   * ORDRE (config AVANT mode, dans les deux sens) : en ON, le mode ne devient
   * `harness` qu'une fois la config armée → aucune fenêtre où le mode route
   * alors que `routing.enabled` est encore faux (le moteur ne peut donc jamais
   * router « à moitié ») ; en OFF, on coupe d'abord la config puis on quitte le
   * mode harness, donc on ne peut pas non plus afficher « actif » entre-temps.
   *
   * ÉCHEC : si la lecture ou l'écriture de config échoue, le MODE n'est PAS
   * basculé et l'état est relu du backend — l'interrupteur affiche l'état RÉEL,
   * pas l'intention. Si c'est la bascule de mode qui n'aboutit pas alors que
   * l'écriture de config a réussi (état « à moitié appliqué » : `enabled` et
   * `routing.enabled` écrits, `activeMode` inchangé), `routingState.active` —
   * conjonction calculée par le backend, dont `activeMode === "harness"` — reste
   * faux : l'interrupteur ne s'allume pas. Sémantique inchangée : on ne
   * « répare » pas l'état, on l'affiche.
   */
  const handleToggleRouting = async () => {
    if (!activeProjectId || switching) return;
    // Kill switch serveur : l'interrupteur est désactivé, rien à envoyer.
    if (routingBlocked) return;
    const nextOn = !routingOn;
    setSwitching(true);
    try {
      // 1) `routing.enabled` D'ABORD, sur la config COMPLÈTE (relue juste avant).
      const current = await fetchModeState(activeProjectId);
      const baseRouting: RoutingConfig = current?.harness?.routing ?? DEFAULT_ROUTING_CONFIG;
      const res = await fetch(`/api/model-library/projects/${activeProjectId}/mode`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: ROUTING_MODE,
          // Verrou du mode : MÊME valeur que l'état visé, dans les deux sens.
          // ON  → on l'ouvre AVANT de router (sinon `switchMode` refuse) ;
          // OFF → on le referme en même temps qu'on coupe le routage.
          enabled: nextOn,
          routing: { ...baseRouting, enabled: nextOn },
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      // 2) PUIS le mode effectif (WebSocket) — jamais l'inverse.
      onModeSwitch?.(nextOn ? ROUTING_MODE : SELECTOR_MODE);
      await loadLibrary();
      await loadModeState();
      onModelApplied?.();
    } catch (e: any) {
      console.error("[ModelQuickSwitch] Failed to toggle routing:", e);
      toast(t('modelSwitch.routingToggleError'), "error");
      // Aucune bascule partielle : on relit l'état réel (l'écriture a pu aboutir
      // côté serveur avant une erreur réseau).
      await loadModeState();
    } finally {
      setSwitching(false);
    }
  };

  const handleSelectModel = async (modelId: string) => {
    if (!activeProjectId) return;
    // Check context window size
    const targetModel = library?.models.find(m => m.id === modelId);
    const currentTokens = session?.contextUsage?.tokens;
    if (targetModel?.contextWindow && currentTokens && currentTokens > targetModel.contextWindow) {
      // Show confirmation dialog
      setCompactConfirm({ modelId, currentTokens, newWindow: targetModel.contextWindow });
      return;
    }
    // No conflict — switch immediately
    await doSwitchModel(modelId, false);
    setMenuOpen(false);
  };

  /** Actually perform the model switch, optionally with compactToFit */
  const doSwitchModel = async (modelId: string, compactToFit: boolean) => {
    if (!activeProjectId) return;
    try {
      const res = await fetch(`/api/model-library/projects/${activeProjectId}/mode`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: SELECTOR_MODE, modelId, compactToFit }),
      });
      // La route refuse désormais un `modelId` inconnu (400) : sans ce contrôle,
      // l'échec serait muet et l'écran continuerait d'afficher l'ancien modèle.
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      await loadLibrary();
      onModelApplied?.();
    } catch (e: any) {
      console.error("[ModelQuickSwitch] Failed to switch model:", e);
      toast(t('modelSwitch.modelSwitchError', e?.message || ""), "error");
    }
  };

  /**
   * Persiste le niveau de réflexion DÉFAUT d'un modèle (RegisteredModel.thinkingLevel).
   * Chemin d'API existant des réglages de modèles (PUT /api/model-library/models/:id).
   * `level === null` = option « défaut » → suppression de la clé (niveau du mode).
   */
  const handleSetModelThinking = async (modelId: string, level: string | null) => {
    try {
      await fetch(`/api/model-library/models/${encodeURIComponent(modelId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thinkingLevel: level }),
      });
      await loadLibrary();
      onModelApplied?.();
    } catch (e) { console.error("[ModelQuickSwitch] Failed to set model thinking:", e); }
  };

  const handleOpenMenu = () => {
    // Mode harness ⇒ sélecteur GRISÉ : le clic n'ouvre rien (le routage ou les
    // catégories décident, jamais le sélecteur).
    if (selectorLocked) return;
    if (menuOpen) { setMenuOpen(false); return; }
    // Re-fetch des providers à l'ouverture du dropdown : la liste n'est chargée
    // qu'au mount du composant, donc sans ce refresh elle resterait obsolète
    // après un renommage de provider.
    loadProviders();
    setMenuOpen(true);
  };

  // Ouverture demandée depuis l'extérieur (barre de statut : « Modèle introuvable
  // — choisir un modèle »). Même garde que le clic : sélecteur grisé en mode
  // harness ⇒ on n'ouvre rien (le routage décide).
  useEffect(() => {
    return onOpenModelSelectorRequest(() => {
      if (selectorLocked) return;
      loadProviders();
      setMenuOpen(true);
    });
  }, [selectorLocked, loadProviders]);

  const getShortModelName = (model: RegisteredModel | null): string => {
    if (!model) return "—";
    return model.name || model.id;
  };

  const getProviderName = (providerId: string): string => {
    const p = providers.find(p => p.id === providerId);
    // Jamais de label vide : si le provider est introuvable (liste pas encore
    // chargée, provider orphelin…), on retombe sur l'identifiant brut plutôt
    // que sur une chaîne vide (même convention que les autres modales).
    if (!p) return providerId;
    const name = p.name || p.type || providerId;
    if (name.length <= 15) return name;
    return name.slice(0, 12) + "…";
  };

  return (
    <>
    {/* UN SEUL groupe : interrupteur ROUTING + sélecteur de modèle (+ accès à la
        configuration du routage, toujours atteignable même sélecteur grisé). */}
    <div
      ref={ref}
      data-testid="model-routing-control"
      className={`flex items-center min-w-0 border rounded transition-all ${
        routingOn
          ? "border-hacker-accent bg-hacker-accent/15"
          : "border-hacker-border bg-hacker-bg"
      }`}
    >
      {/* ── Interrupteur ROUTING ────────────────────────────────────────────
          VRAI <button role="switch" aria-checked> (jamais un <div> cliquable :
          état exposé aux lecteurs d'écran + pilotable au clavier).
          `aria-checked` = ÉTAT EFFECTIF : « actif » seulement si la config du
          projet est armée ET le kill switch serveur ouvert ET le mode harness.
          Kill switch global coupé ⇒ `disabled` + explication (seul cas où
          l'utilisateur ne peut rien faire : il doit le savoir). */}
      <button
        type="button"
        data-testid="routing-switch"
        role="switch"
        aria-checked={routingOn}
        aria-label={t('modelSwitch.routingSwitchAria')}
        disabled={routingBlocked}
        aria-disabled={routingBlocked}
        title={
          routingBlocked
            ? t('modelSwitch.routingBlockedGlobal')
            : routingOn
            ? t('modelSwitch.routingDisable')
            : t('modelSwitch.routingEnable')
        }
        onClick={handleToggleRouting}
        className={`flex items-center gap-1.5 pl-1.5 pr-2 py-1 border-r transition-colors ${
          routingBlocked
            ? "border-hacker-border/60 text-hacker-text-dim opacity-50 cursor-not-allowed"
            : routingOn
            ? "border-hacker-accent/60 text-hacker-accent cursor-pointer"
            : "border-hacker-border/60 text-hacker-text-dim hover:text-hacker-text cursor-pointer"
        }`}
      >
        {/* Piste + bouton : état visuel net (allumé = accent, éteint = gris). */}
        <span
          aria-hidden="true"
          className={`relative inline-block w-6 h-3 rounded-full border transition-colors shrink-0 ${
            routingOn ? "bg-hacker-accent/30 border-hacker-accent" : "bg-hacker-bg border-hacker-border"
          }`}
        >
          <span
            className={`absolute top-0.5 w-2 h-2 rounded-full transition-all ${
              routingOn ? "left-[calc(100%-0.625rem)] bg-hacker-accent" : "left-0.5 bg-hacker-text-dim"
            }`}
          />
        </span>
        <span className={`text-xs font-bold tracking-wide whitespace-nowrap ${routingOn ? "text-hacker-accent" : "text-hacker-text-dim"}`}>
          {routingOn ? t('modelSwitch.routingOn') : t('modelSwitch.routingOff')}
        </span>
      </button>

      {/* Marqueur VISIBLE du kill switch serveur : l'explication ne peut pas
          vivre uniquement dans une info-bulle (l'utilisateur ne doit pas avoir à
          survoler un interrupteur grisé pour comprendre qu'il ne peut rien). */}
      {routingBlocked && (
        <span
          data-testid="routing-blocked-hint"
          title={t('modelSwitch.routingBlockedGlobal')}
          className="px-1.5 py-1 text-[10px] whitespace-nowrap text-hacker-warn border-r border-hacker-border/60"
        >
          ⚠ {t('modelSwitch.routingBlockedShort')}
        </span>
      )}

      {/* ── Sélecteur de modèle (modèle par défaut) ────────────────────────
          Grisé en mode harness : le routage (ou les catégories) décide, le
          sélecteur « modèle par défaut » ne s'applique qu'en mode code.
          VISIBLE, mais disabled + aria-disabled + curseur interdit + aspect
          estompé (lisible) + info-bulle. */}
      <button
        type="button"
        data-testid="model-selector"
        onClick={handleOpenMenu}
        disabled={selectorLocked}
        aria-disabled={selectorLocked}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-label={t('modelSwitch.code')}
        title={
          selectorLocked
            ? t('modelSwitch.selectorLockedByRouting')
            : orphanedSelectorModelId
            ? t('modelSwitch.modeModelFallback', getShortModelName(defaultModel))
            : t('modelSwitch.selectorHint')
        }
        className={`flex items-center gap-1.5 px-2 py-1 min-w-0 transition-opacity ${
          selectorLocked
            ? "opacity-50 cursor-not-allowed text-hacker-text-dim"
            : "cursor-pointer text-hacker-text"
        }`}
      >
        <PiLogo className="w-3.5 h-3.5 shrink-0" />
        <span className="text-xs font-bold tracking-wide text-hacker-text-dim shrink-0 hidden lg:inline">
          {t('modelSwitch.code')}
        </span>
        <span className="text-xs max-w-[9rem] truncate">{getShortModelName(defaultModel)}</span>
        {/* Repli SIGNALÉ (visible, pas seulement en info-bulle) : le modèle
            enregistré pour le mode n'existe plus dans la bibliothèque. */}
        {orphanedSelectorModelId && (
          <span
            data-testid="mode-model-fallback-hint"
            title={t('modelSwitch.modeModelFallback', getShortModelName(defaultModel))}
            className="text-hacker-warn text-[10px] shrink-0 whitespace-nowrap"
          >
            ⚠ {t('modelSwitch.modeModelFallbackShort')}
          </span>
        )}
        <HolafIcon
          name="chevron-down"
          size={10}
          className={`text-hacker-text-dim shrink-0 transition-transform ${menuOpen ? "rotate-180" : ""}`}
        />
      </button>

      {/* ── Configuration du routage : toujours atteignable (le sélecteur grisé
          ne doit pas rendre les réglages inaccessibles). ── */}
      <button
        type="button"
        data-testid="routing-config-button"
        onClick={() => setShowRoutingConfig(true)}
        aria-label={t('modelSwitch.routingConfig')}
        title={t('modelSwitch.routingConfig')}
        className="px-1.5 py-1 border-l border-hacker-border/60 text-hacker-text-dim hover:text-hacker-accent cursor-pointer"
      >
        <HolafIcon name="gear" size={10} />
      </button>
    </div>

    {/* Dropdown — porté dans <body> en position FIXED (calculée depuis le
        groupe) pour éviter le clipping par le header (h-10 +
        overflow-x-auto). z-index 60 au-dessus du drawer z-50 / overlay z-40. */}
    {menuOpen && pos && !selectorLocked && createPortal(
      <div
        ref={dropdownRef}
        style={{ position: "fixed", top: pos.top, right: pos.right, zIndex: 60 }}
        className="w-[350px] bg-hacker-surface border border-hacker-border-bright shadow-lg"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-3 py-1.5 bg-hacker-bg/50 border-b border-hacker-border/50">
          <span className="text-xs font-bold tracking-wider text-hacker-accent flex items-center gap-1.5">
            <PiLogo className="w-3 h-3 inline" /> {t('modelSwitch.code')}
          </span>
          <span className="text-[10px] text-hacker-text-dim">{t('modelSwitch.selectorHint')}</span>
        </div>

        {library && library.models.length > 0 ? (
          <div className="max-h-[300px] overflow-y-auto">
            {[...library.models].sort((a, b) => a.name.localeCompare(b.name)).map((m) => {
              const isModelSelected = m.id === (pm as any)[SELECTOR_MODE]?.modelId;
              const isDefault = m.id === library.defaultModelId;
              // Niveaux PROPOSÉS limités à ceux déclarés par le provider (info
              // inconnue = tous les niveaux). Voir thinkingLevelsForModel.
              const levels = thinkingLevelsForModel(m);
              // Niveau enregistré devenu indisponible → ramené à « défaut » (clamp).
              const selectedThinking = clampThinkingLevel(m.thinkingLevel, levels) ?? "";
              return (
                <div
                  key={m.id}
                  className={`flex items-center gap-1 pr-2 ${isModelSelected ? "bg-hacker-accent/10" : "hover:bg-hacker-border/30"}`}
                >
                  <button
                    onClick={() => handleSelectModel(m.id)}
                    className={`flex-1 min-w-0 text-left pl-3 py-1 text-xs flex items-center gap-1.5 ${
                      isModelSelected
                        ? "text-hacker-accent"
                        : "text-hacker-text-dim hover:text-hacker-text"
                    }`}>
                    <HolafIcon name="star" size={8} className={isDefault ? "text-hacker-accent fill-hacker-accent shrink-0" : "text-transparent shrink-0"} />
                    <span className="truncate flex-1">{m.name}</span>
                    {m.providerId && getProviderName(m.providerId) && <span className="text-[10px] text-hacker-text-dim shrink-0 hidden sm:inline">({getProviderName(m.providerId)})</span>}
                    <span className="flex items-center gap-1 shrink-0">{resolveModelCapability(m, "vision") && <span className="text-[10px]" title={t('modelSwitch.visionTitle')}>👁️</span>}{resolveModelCapability(m, "reasoning") && <span className="text-[10px]" title={t('modelSwitch.reasoningTitle')}>🧠</span>}<span className="text-[8px] text-hacker-text-dim/60" title={t('modelSwitch.contextWindowTitle')}>{fmtCtx(m.contextWindow)}</span></span>
                    {isModelSelected && <span className="text-hacker-accent text-[10px] shrink-0">●</span>}
                  </button>
                  {/* Niveau de réflexion DÉFAUT du modèle (les catégories de
                      routage peuvent le surcharger). */}
                  <select
                    value={selectedThinking}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => handleSetModelThinking(m.id, e.target.value || null)}
                    aria-label={`${t('modelSwitch.thinkingByModel')} — ${m.name}`}
                    title={t('modelSwitch.thinkingByModel')}
                    className="w-[86px] shrink-0 bg-hacker-bg border border-hacker-border text-hacker-text-bright text-[10px] px-1 py-0.5 rounded focus:border-hacker-accent outline-none"
                  >
                    <option value="">{t('modelSwitch.thinkingDefault')}</option>
                    {levels.map(level => (
                      <option key={level} value={level}>{t(`routingModal.thinkingLevels.${level}`)}</option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="px-3 py-1.5 text-[11px] text-hacker-text-dim italic">
            {t('modelSwitch.noModels')}
          </div>
        )}

        {/* Bouton de configuration du routage */}
        <button
          onClick={() => { setShowRoutingConfig(true); setMenuOpen(false); }}
          className="w-full text-left px-3 py-1.5 text-xs text-hacker-text-dim border-t border-hacker-border/30 hover:bg-hacker-accent/5 flex items-center gap-1.5"
        >
          <HolafIcon name="gear" size={10} />
          ⚙ {t('modelSwitch.routingConfig')}
        </button>
      </div>,
      document.body
    )}

      {showRoutingConfig && (
        <RoutingConfigModal
          onClose={() => setShowRoutingConfig(false)}
          onSave={async (routing: RoutingConfig) => {
            if (!activeProjectId) throw new Error(t('modelSwitch.noActiveProject'));
            const res = await fetch(`/api/model-library/projects/${activeProjectId}/mode`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ mode: "harness", routing }),
            });
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.error || `HTTP ${res.status}`);
            }
            await loadLibrary();
            await loadModeState();
            onModelApplied?.();
          }}
          models={library?.models || []}
          providers={providers}
          config={(pm as any)?.harness?.routing || null}
          projectId={activeProjectId || null}
          // État EFFECTIF affiché par l'interrupteur de la barre du haut : la
          // modale le montre en lecture seule (elle ne peut plus le contredire).
          routingActive={routingOn}
          // Nom RÉEL du modèle par défaut (repli des catégories vides) —
          // `code.modelId`, à défaut le défaut de la bibliothèque.
          defaultModelId={defaultModel?.id ?? null}
          onApplied={async () => {
            // Les routages des AUTRES projets ont changé sur disque : on relit
            // la bibliothèque pour que l'écran reflète l'état réel.
            await loadLibrary();
            await loadModeState();
            onModelApplied?.();
          }}
        />
      )}

      {/* Compact confirmation modal */}
      {compactConfirm && (
        <ModalDialog id="compact-confirm" onClose={() => setCompactConfirm(null)}>
          <div className="p-4">
            <div className="flex items-center gap-2 mb-4">
              <span className="text-xl">📦</span>
              <span className="text-hacker-warn font-bold text-sm tracking-wider">
                {t('modelSwitch.compactTitle')}
              </span>
            </div>

            <div className="text-sm space-y-2 mb-6">
              <p className="text-hacker-text">
                {t('modelSwitch.compactTooLarge1')}{" "}<strong className="text-hacker-error">{t('modelSwitch.compactTooLarge2')}</strong>{" "}{t('modelSwitch.compactTooLarge3')}
              </p>
              <div className="bg-hacker-bg/50 border border-hacker-border p-3 text-xs space-y-1">
                <div className="text-hacker-text-dim">
                  {t('modelSwitch.currentContext')} <span className="text-hacker-accent">{fmtCtx(compactConfirm.currentTokens)}</span>
                </div>
                <div className="text-hacker-text-dim">
                  {t('modelSwitch.newWindow')} <span className="text-hacker-error">{fmtCtx(compactConfirm.newWindow)}</span>
                </div>
              </div>
              <p className="text-hacker-text-dim text-xs">
                {t('modelSwitch.compactAdvice')}
              </p>
            </div>

            <div className="flex gap-2 justify-end">
              <button onClick={() => setCompactConfirm(null)} className="btn-hacker text-xs">
                {t('common.cancel').toUpperCase()}
              </button>
              <button
                onClick={async () => {
                  const { modelId } = compactConfirm;
                  setCompactConfirm(null);
                  await doSwitchModel(modelId, true);
                  setMenuOpen(false);
                }}
                className="btn-hacker danger text-xs"
              >
                {t('modelSwitch.compactAndSwitch')}
              </button>
            </div>
          </div>
        </ModalDialog>
      )}
    </>
  );
}

function defaultProjectMode(): ProjectModeConfig {
  return {
    code: { modelId: null },
    harness: { modelId: null, enabled: false,
      config: { agents: [], synthesize: true } },
  };
}

function fmtCtx(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return `${tokens}`;
}
