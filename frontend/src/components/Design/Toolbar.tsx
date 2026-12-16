import { HolafIcon } from "../icons/HolafIcon";
import { useTranslation } from "../../i18n";

interface ToolbarProps {
  onSave?: () => void;
  onExport?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onPreview?: () => void;
  onSendToChat?: () => void;
  isDirty?: boolean;
  /** Called to navigate back to the design selector */
  onBack?: () => void;
}

export function Toolbar({
  onSave,
  onExport,
  onUndo,
  onRedo,
  onPreview,
  onSendToChat,
  isDirty = false,
  onBack,
}: ToolbarProps) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1 px-2 h-10 border-b border-hacker-accent/20 bg-hacker-surface shrink-0">
      {/* Back button */}
      {onBack && (
        <button
          onClick={onBack}
          className="btn-hacker text-xs px-2 py-1 mr-1"
          title={t("design.toolbar.backTitle")}
        >
          {t("design.toolbar.back")}
        </button>
      )}

      {/* Undo / Redo */}
      <button
        onClick={onUndo}
        className="p-1.5 text-hacker-text-dim hover:text-hacker-accent transition-colors disabled:opacity-30"
        title={t("design.toolbar.undo")}
        disabled={!onUndo}
      >
        <HolafIcon name="undo-2" size={16} />
      </button>
      <button
        onClick={onRedo}
        className="p-1.5 text-hacker-text-dim hover:text-hacker-accent transition-colors disabled:opacity-30"
        title={t("design.toolbar.redo")}
        disabled={!onRedo}
      >
        <HolafIcon name="redo-2" size={16} />
      </button>

      <div className="w-px h-5 bg-hacker-border/40 mx-1" />

      {/* Save */}
      <button
        onClick={onSave}
        className={`btn-hacker text-xs px-2 py-1 flex items-center gap-1 ${
          isDirty ? "text-hacker-accent" : "text-hacker-text-dim"
        }`}
        title={t("design.toolbar.save")}
        disabled={!onSave || !isDirty}
      >
        <HolafIcon name="save" size={14} />
        {isDirty && <span className="text-[10px]">●</span>}
      </button>

      {/* Preview */}
      {onPreview && (
        <button
          onClick={onPreview}
          className="btn-hacker text-xs px-2 py-1 flex items-center gap-1 text-hacker-text-dim hover:text-hacker-accent"
          title={t("design.toolbar.preview")}
        >
          <HolafIcon name="eye" size={14} />
        </button>
      )}

      {/* Send to Chat */}
      {onSendToChat && (
        <button
          onClick={onSendToChat}
          className="text-xs px-2 py-1 text-hacker-accent hover:bg-hacker-accent/10 rounded transition-colors"
          title={t("design.toolbar.sendToChat")}
        >
          💬 Chat
        </button>
      )}

      <div className="flex-1" />

      {/* Export */}
      <button
        onClick={onExport}
        className="btn-hacker text-xs px-2 py-1 flex items-center gap-1 text-hacker-text-dim hover:text-hacker-accent"
        title={t("design.toolbar.exportTitle")}
      >
        <HolafIcon name="file-down" size={14} />
        <span>{t("design.toolbar.export")}</span>
      </button>
    </div>
  );
}
