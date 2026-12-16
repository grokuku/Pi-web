import { HolafIcon } from "../icons/HolafIcon";
import { ModalDialog } from "../common/ModalDialog";
import { useTranslation } from "../../i18n";
import type { Project } from "../../types";

interface Props {
  project: Project | null;
  onClose: () => void;
  onConfirm: (deleteFiles: boolean) => void;
}

export function DeleteProjectModal({ project, onClose, onConfirm }: Props) {
  const { t } = useTranslation();
  if (!project) return null;

  const isLocal = project.storage === "local";
  const isRemote = project.storage === "ssh" || project.storage === "smb";

  return (
    <ModalDialog id="delete-project" onClose={onClose}>
        {/* Header */}
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2 bg-hacker-warn/10 border border-hacker-warn/30">
            <HolafIcon name="alert-triangle" size={20} className="text-hacker-warn" />
          </div>
          <div>
            <span className="text-hacker-warn font-bold text-sm tracking-wider">
              {t("deleteProject.title")}
            </span>
            <div className="text-hacker-text-dim text-xs">
              {isLocal
                ? t("deleteProject.localProject")
                : isRemote
                  ? t("deleteProject.remoteProject")
                  : t("deleteProject.project")}
            </div>
          </div>
        </div>

        {/* Project info */}
        <div className="bg-hacker-surface/50 border border-hacker-border p-3 mb-4">
          <div className="text-hacker-text font-bold text-sm mb-1">
            {project.name}
          </div>
          <div className="text-hacker-text-dim text-xs truncate font-mono">
            {project.cwd}
          </div>
          {project.git?.remote && (
            <div className="text-hacker-info text-[10px] mt-1 truncate">
              git: {project.git.remote}
            </div>
          )}
        </div>

        {/* Warning text */}
        <div className="text-hacker-text text-xs mb-4 leading-relaxed">
          {t("deleteProject.intro")}
          {isLocal && (
            <>
              {" "}
              <span className="text-hacker-warn">{t("deleteProject.chooseCarefully")}</span>{" "}
              {t("deleteProject.chooseCarefullyRest")}
            </>
          )}
          {isRemote && (
            <>
              {" "}
              <span className="text-hacker-accent">{t("deleteProject.remoteNotAffected")}</span>
              {" "}{t("deleteProject.remoteNotAffectedRest")}
            </>
          )}
        </div>

        {/* Buttons */}
        <div className="flex flex-col gap-2">
          {/* Cancel */}
          <button
            onClick={onClose}
            className="btn-hacker w-full py-2 text-xs flex items-center justify-center gap-2"
          >
            {t("deleteProject.cancel")}
          </button>

          <div className="h-px bg-hacker-border my-1" />

          {/* Soft delete - keep files */}
          <button
            onClick={() => onConfirm(false)}
            className="w-full py-2 text-xs flex items-center justify-center gap-2 border border-hacker-border-bright hover:bg-hacker-surface/50 transition-colors"
          >
            <HolafIcon name="trash" size={14} />
            <span className="text-hacker-text">
              {t("deleteProject.deleteKeepFiles")}
            </span>
            <span className="text-hacker-text-dim">
              {t("deleteProject.keepFilesSuffix")}
            </span>
          </button>

          {/* Hard delete - remove files (only for local) */}
          {isLocal && (
            <button
              onClick={() => onConfirm(true)}
              className="w-full py-2 text-xs flex items-center justify-center gap-2 border border-hacker-warn/50 text-hacker-warn hover:bg-hacker-warn/10 transition-colors"
            >
              <HolafIcon name="folder-x" size={14} />
              <span>
                {t("deleteProject.deleteWithFiles")}
              </span>
              <span className="opacity-70">
                {t("deleteProject.permanentSuffix")}
              </span>
            </button>
          )}
        </div>

        {/* Safety note for remote */}
        {isRemote && (
          <div className="mt-3 text-[10px] text-hacker-text-dim text-center">
            {t("deleteProject.remoteSafetyNote")}
          </div>
        )}
    </ModalDialog>
  );
}
