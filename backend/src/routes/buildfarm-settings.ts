/**
 * buildfarm-settings.ts — RÉGLAGE du buildfarm (autotest en fond) : vue de
 * l'interface + VALIDATION du PUT. Fonctions PURES (aucune I/O) : la lecture /
 * écriture de `.data/buildfarm.json` reste dans `pi/buildfarm.ts`
 * (`loadBuildfarmConfig` / `saveBuildfarmConfig`), la détection de commandes
 * est INJECTÉE (`detectBuildfarmCommands`) — testable sans disque.
 *
 * Pourquoi ici : les routes de réglages (`routes/settings.ts`) restent minces
 * et la validation est réutilisable/testable seule (même patron que
 * `routes/concurrency-validation.ts`).
 *
 * Contrat d'erreur (docs/api-errors.md) : texte ANGLAIS + `code` stable
 * `SETTINGS_BUILDFARM_*` (traduit côté interface via i18n/error-codes.ts).
 */
import {
  BUILDFARM_STEP_TIMEOUT_DEFAULT_S,
  BUILDFARM_STEP_TIMEOUT_MAX_S,
  BUILDFARM_STEP_TIMEOUT_MIN_S,
  BUILDFARM_TIMEOUT_DEFAULT_S,
  BUILDFARM_TIMEOUT_MAX_S,
  BUILDFARM_TIMEOUT_MIN_S,
  DEFAULT_EXCLUSIONS,
  MAX_STEPS,
  buildfarmTimeoutEnvOverride,
  normalizeBuildfarmConfig,
  resolveBuildfarmTimeouts,
  resolveProjectBuildfarmConfig,
  type BuildfarmConfig,
  type BuildfarmDetection,
  type BuildfarmProjectConfig,
  type BuildfarmStep,
  type BuildfarmStepConfig,
} from "../pi/buildfarm.js";

/** Nombre maximum d'exclusions tar acceptées par projet. */
export const BUILDFARM_MAX_EXCLUSIONS = 32;
/** Longueur maximum d'une commande (caractères). */
export const BUILDFARM_MAX_COMMAND_LENGTH = 500;
/** Longueur maximum d'un libellé d'étape (caractères). */
export const BUILDFARM_MAX_NAME_LENGTH = 120;

// ── Vue renvoyée par GET/PUT /api/settings/buildfarm ─────

export interface BuildfarmProjectView {
  id: string;
  name: string;
  storage: string;
  /** true pour un projet LIÉ (workspace de symlinks) — l'autotest couvre tout. */
  linked: boolean;
  /** Interrupteur EFFECTIF du projet (global ∧ projet). */
  enabled: boolean;
  /** Commandes configurées à la main (null ⇒ détection automatique). */
  commandes: BuildfarmStepConfig[] | null;
  /** Exclusions tar EFFECTIVES (configurées, sinon défauts). */
  exclusions: string[];
  /** true si les exclusions viennent du projet (false ⇒ défauts). */
  exclusionsCustom: boolean;
  /**
   * Délai max PROPRE au projet (secondes). `null` ⇒ le délai global s'applique.
   */
  timeoutSec: number | null;
  /** Limite par étape PROPRE au projet (secondes). `null` ⇒ le global. */
  stepTimeoutSec: number | null;
  /** Délai max EFFECTIF du projet (project, sinon global, sinon défaut). */
  effectiveTimeoutSec: number;
  /** Limite par étape EFFECTIVE du projet. */
  effectiveStepTimeoutSec: number;
  /** Ce que la détection automatique a trouvé (null si elle a échoué). */
  detection: BuildfarmDetection | null;
  /** Étapes qui seront RÉELLEMENT exécutées au prochain job. */
  effectiveSteps: BuildfarmStep[];
  /** Message anglais si la détection a échoué (diagnostic). */
  detectionError: string | null;
}

export interface BuildfarmSettingsView {
  /** Interrupteur GLOBAL. */
  enabled: boolean;
  /** Nombre maximum d'étapes exécutées par job (plafond du module). */
  maxSteps: number;
  /** Délai max EFFECTIF d'un job (secondes) — réglage, sinon défaut. */
  timeoutSec: number;
  /** Limite EFFECTIVE par étape (secondes) — réglage, sinon défaut. */
  stepTimeoutSec: number;
  /** Défauts et bornes (affichés dans l'aide de l'interface). */
  timeoutDefaults: { timeoutSec: number; stepTimeoutSec: number };
  timeoutBounds: {
    timeoutMinSec: number;
    timeoutMaxSec: number;
    stepTimeoutMinSec: number;
    stepTimeoutMaxSec: number;
  };
  /** true : la variable d'env `PIWEB_BUILDFARM_TIMEOUT_MS` impose le délai max. */
  timeoutEnvOverride: boolean;
  /** Exclusions tar proposées par défaut. */
  defaultExclusions: string[];
  /** Projets (ordre du registre), filtrables par `projectId`. */
  projects: BuildfarmProjectView[];
}

/** Projet minimal attendu de l'appelant (registre `projects/manager.ts`). */
export interface BuildfarmProjectRef {
  id: string;
  name: string;
  cwd: string;
  storage?: string;
  linkedProjectIds?: string[];
}

/**
 * Vue de réglage : config effective + détection proposée par projet. La
 * détection est INJECTÉE (`detect`) : un échec de détection sur un projet ne
 * fait jamais échouer la réponse (l'UI doit pouvoir éditer le reste).
 */
export function serializeBuildfarmSettings(
  config: BuildfarmConfig,
  projects: BuildfarmProjectRef[],
  detect: (cwd: string) => BuildfarmDetection,
): BuildfarmSettingsView {
  const out: BuildfarmProjectView[] = [];
  for (const project of projects) {
    const resolved = resolveProjectBuildfarmConfig(config, project.id);
    const projectCfg: BuildfarmProjectConfig = config.projets?.[project.id] ?? {};
    let detection: BuildfarmDetection | null = null;
    let detectionError: string | null = null;
    try {
      const found = detect(project.cwd);
      detection = {
        steps: Array.isArray(found?.steps) ? found.steps : [],
        nodeModulesDirs: Array.isArray(found?.nodeModulesDirs) ? found.nodeModulesDirs : [],
      };
    } catch (e: any) {
      detectionError = String(e?.message || e || "detection failed");
    }
    const effectiveSteps: BuildfarmStep[] = resolved.commandes
      ? resolved.commandes.slice(0, MAX_STEPS).map((c) => ({
          name: c.nom || c.commande,
          cwd: c.dossier || ".",
          cmd: c.commande,
        }))
      : (detection?.steps ?? []);
    out.push({
      id: project.id,
      name: project.name,
      storage: project.storage || "local",
      linked:
        project.storage === "linked" ||
        (Array.isArray(project.linkedProjectIds) && project.linkedProjectIds.length > 0),
      enabled: resolved.enabled,
      commandes: resolved.commandes ? resolved.commandes.map((c) => ({ ...c })) : null,
      exclusions: [...resolved.exclusions],
      exclusionsCustom: Array.isArray(projectCfg.exclusions) && projectCfg.exclusions.length > 0,
      // Réglage PROPRE au projet (null ⇒ héritage du global) + valeur effective.
      timeoutSec: typeof projectCfg.timeoutSec === "number" ? projectCfg.timeoutSec : null,
      stepTimeoutSec:
        typeof projectCfg.stepTimeoutSec === "number" ? projectCfg.stepTimeoutSec : null,
      effectiveTimeoutSec: resolved.timeoutSec,
      effectiveStepTimeoutSec: resolved.stepTimeoutSec,
      detection,
      effectiveSteps,
      detectionError,
    });
  }
  return {
    enabled: config.enabled !== false,
    maxSteps: MAX_STEPS,
    ...resolveBuildfarmTimeouts(config),
    timeoutDefaults: {
      timeoutSec: BUILDFARM_TIMEOUT_DEFAULT_S,
      stepTimeoutSec: BUILDFARM_STEP_TIMEOUT_DEFAULT_S,
    },
    timeoutBounds: {
      timeoutMinSec: BUILDFARM_TIMEOUT_MIN_S,
      timeoutMaxSec: BUILDFARM_TIMEOUT_MAX_S,
      stepTimeoutMinSec: BUILDFARM_STEP_TIMEOUT_MIN_S,
      stepTimeoutMaxSec: BUILDFARM_STEP_TIMEOUT_MAX_S,
    },
    timeoutEnvOverride: buildfarmTimeoutEnvOverride(),
    defaultExclusions: [...DEFAULT_EXCLUSIONS],
    projects: out,
  };
}

// ── Validation du PUT ───────────────────────────────────

export interface BuildfarmValidationFailure {
  /** Texte anglais (doctrine docs/api-errors.md). */
  error: string;
  /** Code stable `SETTINGS_BUILDFARM_*`. */
  code: string;
  details?: unknown;
}

export type BuildfarmValidationResult =
  | { ok: true; config: BuildfarmConfig }
  | ({ ok: false } & BuildfarmValidationFailure);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Un champ texte « une ligne » (jamais de saut de ligne ni de caractère de contrôle). */
function cleanLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim();
}

/**
 * Un sous-dossier RELATIF et sûr : pas de chemin absolu, pas de `..`, pas de
 * `~`. Vide ⇒ la racine (« . »).
 */
export function isSafeStepFolder(value: string): boolean {
  const v = value.trim();
  if (!v || v === ".") return true;
  if (v.startsWith("/") || v.startsWith("~") || v.includes("\\") || /^[a-zA-Z]:/.test(v)) return false;
  return v.split("/").every((seg) => seg !== ".." && seg !== "");
}

/**
 * Valide le corps du PUT `/api/settings/buildfarm` et renvoie la config
 * NORMALISÉE (celle qui sera écrite dans `.data/buildfarm.json`).
 *
 * `knownProjectIds` : ids du registre — un id inconnu est REFUSÉ (jamais de
 * configuration écrite pour un projet qui n'existe pas).
 */
export function validateBuildfarmSettingsPayload(
  raw: unknown,
  knownProjectIds: Iterable<string>,
): BuildfarmValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "invalid buildfarm setting", code: "SETTINGS_BUILDFARM_INVALID" };
  }
  if (typeof raw.enabled !== "boolean") {
    return {
      ok: false,
      error: "invalid buildfarm setting",
      code: "SETTINGS_BUILDFARM_INVALID",
      details: { field: "enabled" },
    };
  }
  const known = new Set(knownProjectIds);

  // Délais (globaux) : entiers en SECONDES, bornés. Absent ⇒ défaut du module.
  let timeoutSec: number | undefined;
  if (raw.timeoutSec !== undefined && raw.timeoutSec !== null) {
    if (
      typeof raw.timeoutSec !== "number" ||
      !Number.isInteger(raw.timeoutSec) ||
      raw.timeoutSec < BUILDFARM_TIMEOUT_MIN_S ||
      raw.timeoutSec > BUILDFARM_TIMEOUT_MAX_S
    ) {
      return {
        ok: false,
        error: "invalid buildfarm timeout",
        code: "SETTINGS_BUILDFARM_TIMEOUT_INVALID",
        details: {
          field: "timeoutSec",
          min: BUILDFARM_TIMEOUT_MIN_S,
          max: BUILDFARM_TIMEOUT_MAX_S,
        },
      };
    }
    timeoutSec = raw.timeoutSec;
  }
  let stepTimeoutSec: number | undefined;
  if (raw.stepTimeoutSec !== undefined && raw.stepTimeoutSec !== null) {
    if (
      typeof raw.stepTimeoutSec !== "number" ||
      !Number.isInteger(raw.stepTimeoutSec) ||
      raw.stepTimeoutSec < BUILDFARM_STEP_TIMEOUT_MIN_S ||
      raw.stepTimeoutSec > BUILDFARM_STEP_TIMEOUT_MAX_S
    ) {
      return {
        ok: false,
        error: "invalid buildfarm step timeout",
        code: "SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID",
        details: {
          field: "stepTimeoutSec",
          min: BUILDFARM_STEP_TIMEOUT_MIN_S,
          max: BUILDFARM_STEP_TIMEOUT_MAX_S,
        },
      };
    }
    stepTimeoutSec = raw.stepTimeoutSec;
  }

  const rawProjets = raw.projets === undefined ? {} : raw.projets;
  if (!isPlainObject(rawProjets)) {
    return {
      ok: false,
      error: "invalid buildfarm setting",
      code: "SETTINGS_BUILDFARM_INVALID",
      details: { field: "projets" },
    };
  }

  const projets: Record<string, BuildfarmProjectConfig> = {};
  for (const [projectId, value] of Object.entries(rawProjets)) {
    if (typeof projectId !== "string" || !projectId.trim() || !known.has(projectId)) {
      return {
        ok: false,
        error: "unknown project id",
        code: "SETTINGS_BUILDFARM_PROJECT_UNKNOWN",
        details: { projectId },
      };
    }
    if (!isPlainObject(value)) {
      return {
        ok: false,
        error: "invalid buildfarm setting",
        code: "SETTINGS_BUILDFARM_INVALID",
        details: { field: `projets.${projectId}` },
      };
    }
    const entry: BuildfarmProjectConfig = {};
    if (value.enabled !== undefined) {
      if (typeof value.enabled !== "boolean") {
        return {
          ok: false,
          error: "invalid buildfarm setting",
          code: "SETTINGS_BUILDFARM_INVALID",
          details: { field: `projets.${projectId}.enabled` },
        };
      }
      if (value.enabled === false) entry.enabled = false;
    }

    if (value.commandes !== undefined) {
      if (!Array.isArray(value.commandes)) {
        return {
          ok: false,
          error: "invalid buildfarm setting",
          code: "SETTINGS_BUILDFARM_INVALID",
          details: { field: `projets.${projectId}.commandes` },
        };
      }
      if (value.commandes.length > MAX_STEPS) {
        return {
          ok: false,
          error: "too many buildfarm commands",
          code: "SETTINGS_BUILDFARM_TOO_MANY_STEPS",
          details: { projectId, max: MAX_STEPS, count: value.commandes.length },
        };
      }
      const commandes: BuildfarmStepConfig[] = [];
      for (let index = 0; index < value.commandes.length; index++) {
        const item = value.commandes[index];
        if (!isPlainObject(item)) {
          return {
            ok: false,
            error: "invalid buildfarm command",
            code: "SETTINGS_BUILDFARM_COMMAND_INVALID",
            details: { projectId, index },
          };
        }
        const commande = typeof item.commande === "string" ? cleanLine(item.commande) : "";
        if (!commande || commande.length > BUILDFARM_MAX_COMMAND_LENGTH) {
          return {
            ok: false,
            error: "invalid buildfarm command",
            code: "SETTINGS_BUILDFARM_COMMAND_INVALID",
            details: { projectId, index },
          };
        }
        const step: BuildfarmStepConfig = { commande };
        if (item.nom !== undefined && item.nom !== null) {
          const nom = typeof item.nom === "string" ? cleanLine(item.nom) : null;
          if (nom === null || nom.length > BUILDFARM_MAX_NAME_LENGTH) {
            return {
              ok: false,
              error: "invalid buildfarm command",
              code: "SETTINGS_BUILDFARM_COMMAND_INVALID",
              details: { projectId, index, field: "nom" },
            };
          }
          if (nom) step.nom = nom;
        }
        if (item.dossier !== undefined && item.dossier !== null) {
          if (typeof item.dossier !== "string" || !isSafeStepFolder(item.dossier)) {
            return {
              ok: false,
              error: "invalid buildfarm step folder",
              code: "SETTINGS_BUILDFARM_DOSSIER_INVALID",
              details: { projectId, index },
            };
          }
          const dossier = cleanLine(item.dossier);
          if (dossier && dossier !== ".") step.dossier = dossier;
        }
        commandes.push(step);
      }
      if (commandes.length > 0) entry.commandes = commandes;
    }

    if (value.exclusions !== undefined) {
      if (!Array.isArray(value.exclusions)) {
        return {
          ok: false,
          error: "invalid buildfarm exclusions",
          code: "SETTINGS_BUILDFARM_EXCLUSIONS_INVALID",
          details: { projectId },
        };
      }
      if (value.exclusions.length > BUILDFARM_MAX_EXCLUSIONS) {
        return {
          ok: false,
          error: "invalid buildfarm exclusions",
          code: "SETTINGS_BUILDFARM_EXCLUSIONS_INVALID",
          details: { projectId, max: BUILDFARM_MAX_EXCLUSIONS },
        };
      }
      const exclusions: string[] = [];
      for (const item of value.exclusions) {
        if (typeof item !== "string") {
          return {
            ok: false,
            error: "invalid buildfarm exclusions",
            code: "SETTINGS_BUILDFARM_EXCLUSIONS_INVALID",
            details: { projectId },
          };
        }
        const cleaned = cleanLine(item);
        if (!cleaned) continue; // ligne vide (saisie en cours) : simplement ignorée
        if (cleaned.length > 200) {
          return {
            ok: false,
            error: "invalid buildfarm exclusions",
            code: "SETTINGS_BUILDFARM_EXCLUSIONS_INVALID",
            details: { projectId, maxLength: 200 },
          };
        }
        exclusions.push(cleaned);
      }
      if (exclusions.length > 0) entry.exclusions = exclusions;
    }

    // Délais par projet : mêmes bornes que les globaux, mais le refus est
    // DISTINGUÉ (détails `projectId` + `field`) et les codes d'erreur restent
    // ceux des délais (SETTINGS_BUILDFARM_TIMEOUT_INVALID / _STEP_TIMEOUT_INVALID).
    if (value.timeoutSec !== undefined && value.timeoutSec !== null) {
      if (
        typeof value.timeoutSec !== "number" ||
        !Number.isInteger(value.timeoutSec) ||
        value.timeoutSec < BUILDFARM_TIMEOUT_MIN_S ||
        value.timeoutSec > BUILDFARM_TIMEOUT_MAX_S
      ) {
        return {
          ok: false,
          error: "invalid buildfarm timeout",
          code: "SETTINGS_BUILDFARM_TIMEOUT_INVALID",
          details: {
            projectId,
            field: `projets.${projectId}.timeoutSec`,
            min: BUILDFARM_TIMEOUT_MIN_S,
            max: BUILDFARM_TIMEOUT_MAX_S,
          },
        };
      }
      entry.timeoutSec = value.timeoutSec;
    }
    if (value.stepTimeoutSec !== undefined && value.stepTimeoutSec !== null) {
      if (
        typeof value.stepTimeoutSec !== "number" ||
        !Number.isInteger(value.stepTimeoutSec) ||
        value.stepTimeoutSec < BUILDFARM_STEP_TIMEOUT_MIN_S ||
        value.stepTimeoutSec > BUILDFARM_STEP_TIMEOUT_MAX_S
      ) {
        return {
          ok: false,
          error: "invalid buildfarm step timeout",
          code: "SETTINGS_BUILDFARM_STEP_TIMEOUT_INVALID",
          details: {
            projectId,
            field: `projets.${projectId}.stepTimeoutSec`,
            min: BUILDFARM_STEP_TIMEOUT_MIN_S,
            max: BUILDFARM_STEP_TIMEOUT_MAX_S,
          },
        };
      }
      entry.stepTimeoutSec = value.stepTimeoutSec;
    }

    projets[projectId] = entry;
  }

  return {
    ok: true,
    config: normalizeBuildfarmConfig({
      enabled: raw.enabled,
      ...(timeoutSec !== undefined ? { timeoutSec } : {}),
      ...(stepTimeoutSec !== undefined ? { stepTimeoutSec } : {}),
      projets,
    }),
  };
}
