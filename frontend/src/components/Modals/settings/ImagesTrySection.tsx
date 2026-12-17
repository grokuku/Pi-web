import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import { resolveServerError } from "../../../i18n/error-codes";
import { toast } from "../../../utils/holaf-toast";
import {
  HolafImagegen,
  type HolafImagegenHandle,
} from "../../../vendor/holaf/holaf-imagegen.js";

// ── « Essayer un workflow » — brique HolafImagegen (holaf-lib) ──────────
// Le panneau (scène, format, style, bouton, états) est la BRIQUE
// `holaf-imagegen` (copie pinnée dans vendor/holaf) ; ce composant n'est que
// le pont avec Pi-Web : liste des workflows du PROJET courant
// (GET /api/images/projects/:projectId/workflows) et préparation de la demande.
//
// ⚠️ Il n'existe AUCUNE route HTTP de génération d'image : la génération passe
// par l'OUTIL de l'agent (`generer_image`, extension image-generation), qui
// tourne dans le chat et écrit le PNG dans le projet. Ce panneau ne lance donc
// rien : il compose la demande (« Génère une image : … »), la COPIE dans le
// presse-papiers et l'affiche à coller dans le chat. Le clic rend `false` à la
// brique → elle revient immédiatement à l'état neutre (aucun état « en cours »
// mensonger).

/** Option de workflow (résumé renvoyé par la route des workflows du projet). */
interface WorkflowOption {
  id: string;
  name: string;
  description?: string;
}

interface Props {
  /** Projet courant (session) : `undefined` = aucun projet sélectionné. */
  projectId?: string;
}

/** Copie un texte : Clipboard API puis repli `execCommand('copy')`. */
async function copyText(text: string): Promise<boolean> {
  try {
    const nav = typeof navigator === "undefined" ? null : navigator;
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* repli ci-dessous */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.left = "0";
    area.style.top = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function ImagesTrySection({ projectId }: Props) {
  const { t, lang } = useTranslation();
  // `t` est recréé à chaque rendu du fournisseur : on le lit par référence pour
  // ne PAS recréer la brique (elle perdrait la scène en cours de saisie).
  const tRef = useRef(t);
  tRef.current = t;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const brickRef = useRef<HolafImagegenHandle | null>(null);

  const [workflows, setWorkflows] = useState<WorkflowOption[]>([]);
  const [loadError, setLoadError] = useState("");
  const [prepared, setPrepared] = useState("");

  const base = projectId ? `/api/images/projects/${encodeURIComponent(projectId)}/workflows` : "";

  const loadWorkflows = useCallback(async () => {
    if (!base) return;
    try {
      const res = await fetch(base);
      const data: any = await res.json().catch(() => null);
      if (!res.ok) {
        setWorkflows([]);
        setLoadError(resolveServerError(tRef.current, data, tRef.current("settings.images.try.loadError")));
        return;
      }
      const list = Array.isArray(data?.workflows) ? data.workflows : [];
      setWorkflows(
        list.map((w: any) => ({
          id: String(w?.id ?? ""),
          name: String(w?.name ?? ""),
          description: typeof w?.description === "string" ? w.description : "",
        })),
      );
      setLoadError("");
    } catch {
      setWorkflows([]);
      setLoadError(tRef.current("settings.images.try.loadError"));
    }
  }, [base]);

  useEffect(() => {
    // Changement de projet : liste vide, demande préparée effacée.
    setWorkflows([]);
    setPrepared("");
    setLoadError("");
    loadWorkflows();
  }, [loadWorkflows]);

  // ── Montage de la brique (recréée si le projet, la langue ou la liste change) ──
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !projectId) return;
    const tr = tRef.current;

    const inst = HolafImagegen.create(host, {
      scene: "",
      formats: [
        { id: "square", label: tr("settings.images.try.formatSquare"), width: 1024, height: 1024 },
        { id: "landscape", label: tr("settings.images.try.formatLandscape"), width: 1536, height: 1024 },
        { id: "portrait", label: tr("settings.images.try.formatPortrait"), width: 1024, height: 1536 },
      ],
      workflows: workflows.map((w) => ({ id: w.id, label: w.name, description: w.description })),
      labels: {
        scene: tr("settings.images.try.scene"),
        scenePlaceholder: tr("settings.images.try.scenePlaceholder"),
        format: tr("settings.images.try.format"),
        workflow: tr("settings.images.try.workflow"),
        generate: tr("settings.images.try.prepare"),
        cancel: tr("settings.images.try.cancel"),
        running: tr("settings.images.try.running"),
        ready: tr("settings.images.try.ready"),
        open: tr("settings.images.try.open"),
        error: tr("settings.images.try.error"),
        imageAlt: tr("settings.images.try.imageAlt"),
      },
      maxSceneChars: 1000,
      compose: ({ scene, workflow, format }) =>
        tr("settings.images.try.request", scene, workflow?.label ?? "", format?.label ?? ""),
      // Pas de route de génération : on PRÉPARE la demande et on rend `false`
      // (la brique revient à l'état neutre — jamais d'état « en cours »).
      onGenerate: (request) => {
        setPrepared(request);
        void copyText(request).then((ok) => {
          toast(
            ok ? tRef.current("settings.images.try.copied") : tRef.current("settings.images.try.copyFailed"),
            ok ? "success" : "info",
            3000,
          );
        });
        return false;
      },
    });
    brickRef.current = inst;
    return () => {
      brickRef.current = null;
      inst.destroy();
    };
  }, [projectId, workflows, lang]);

  return (
    <div className="mt-3 pt-3 border-t border-hacker-border" data-testid="images-try-section">
      <div className="text-xs font-bold text-hacker-text-bright flex items-center gap-1.5">
        <span>✨</span> {t("settings.images.try.title")}
      </div>
      <div className="text-[10px] text-hacker-text-dim mt-0.5 mb-2">
        {t("settings.images.try.description")}
      </div>

      {!projectId ? (
        <div className="text-[10px] text-hacker-text-dim" data-testid="images-try-no-project">
          {t("settings.images.try.noProject")}
        </div>
      ) : (
        <>
          {loadError && (
            <div className="text-[10px] text-hacker-error mb-1" data-testid="images-try-load-error">
              {loadError}
            </div>
          )}
          {!loadError && workflows.length === 0 && (
            <div className="text-[10px] text-hacker-text-dim mb-1" data-testid="images-try-no-workflow">
              {t("settings.images.try.noWorkflows")}
            </div>
          )}
          <div ref={hostRef} className="w-full" data-testid="images-try-host" />
          <div className="text-[10px] text-hacker-text-dim mt-2" data-testid="images-try-hint">
            {t("settings.images.try.hint")}
          </div>
          {prepared && (
            <div className="mt-2">
              <div className="text-[10px] text-hacker-text-dim mb-0.5">
                {t("settings.images.try.requestLabel")}
              </div>
              <pre
                data-testid="images-try-request"
                className="text-xs text-hacker-text-bright bg-hacker-bg border border-hacker-border rounded p-2 whitespace-pre-wrap break-words font-mono"
              >
                {prepared}
              </pre>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default ImagesTrySection;
