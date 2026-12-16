import { HolafIcon } from "../../icons/HolafIcon";
import { useTranslation } from "../../../i18n";

// ── Shortcuts Tab ────────────────────────────────────────────
function ShortcutsTab() {
  const { t } = useTranslation();
  // Each shortcut: label, keys (display strings), description, scope, icon
  type Shortcut = { keys: string[]; desc: string; scope: "global" | "chat" | "modal" };
  // La catégorie porte une clé i18n (les libellés vivent dans
  // settings.shortcuts.categories.*).
  type Category = { nameKey: string; icon: React.ReactNode; shortcuts: Shortcut[] };

  const CATEGORIES: Category[] = [
    {
      nameKey: "settings.shortcuts.categories.application",
      icon: <HolafIcon name="keyboard" size={12} />,
      shortcuts: [
        { keys: ["Ctrl", "L"], desc: t("settings.shortcuts.desc.openSettings"), scope: "global" },
        { keys: ["Ctrl", "Shift", "D"], desc: t("settings.shortcuts.desc.toggleDebug"), scope: "global" },
        { keys: ["Esc"], desc: t("settings.shortcuts.desc.closeModalViewer"), scope: "global" },
      ],
    },
    {
      nameKey: "settings.shortcuts.categories.chat",
      icon: <HolafIcon name="send" size={12} />,
      shortcuts: [
        { keys: ["Ctrl", "T"], desc: t("settings.shortcuts.desc.toggleDisplayDetail"), scope: "chat" },
        { keys: ["Shift", "Tab"], desc: t("settings.shortcuts.desc.cycleThinking"), scope: "chat" },
        { keys: ["Enter"], desc: t("settings.shortcuts.desc.sendMessage"), scope: "chat" },
        { keys: ["Shift", "Enter"], desc: t("settings.shortcuts.desc.newLine"), scope: "chat" },
      ],
    },
    {
      nameKey: "settings.shortcuts.categories.modals",
      icon: <HolafIcon name="wrench" size={12} />,
      shortcuts: [
        { keys: ["Enter"], desc: t("settings.shortcuts.desc.confirmSave"), scope: "modal" },
        { keys: ["Esc"], desc: t("settings.shortcuts.desc.closeModal"), scope: "modal" },
      ],
    },
  ];

  const renderKey = (k: string) => (
    <kbd
      key={k}
      className="inline-block px-1.5 py-0.5 text-[10px] font-mono bg-hacker-bg border border-hacker-border-bright rounded text-hacker-text-bright shadow-[inset_0_-1px_0_rgba(0,0,0,0.3)]"
    >
      {k}
    </kbd>
  );

  return (
    <div className="p-4 space-y-4 overflow-auto h-full">
      <div className="text-[11px] text-hacker-text-dim">
        {t('settings.shortcuts.intro')}
      </div>

      {CATEGORIES.map((cat) => (
        <div key={cat.nameKey} className="border border-hacker-border bg-hacker-surface/50">
          <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50 flex items-center gap-2">
            <span className="text-hacker-accent">{cat.icon}</span>
            <span className="text-xs font-bold text-hacker-accent tracking-wider">{t(cat.nameKey).toUpperCase()}</span>
          </div>
          <div className="p-2">
            <table className="w-full text-[11px] border-collapse">
              <tbody>
                {cat.shortcuts.map((s, i) => {
                  const conflict = s.keys.includes("Ctrl") && s.keys.length === 2 && (s.keys[1] === "L" || s.keys[1] === "T" || s.keys[1] === "O");
                  return (
                    <tr key={i} className="border-b border-hacker-border/20 last:border-0 hover:bg-hacker-bg/30">
                      <td className="py-1.5 pr-3 w-[180px]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {s.keys.map((k, j) => (
                            <span key={j} className="flex items-center gap-1">
                              {renderKey(k)}
                              {j < s.keys.length - 1 && <span className="text-hacker-text-dim/50 text-[10px]">+</span>}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-1.5 text-hacker-text-dim">
                        {s.desc}
                        {conflict && <span className="ml-2 text-hacker-warn" title={t('settings.shortcuts.browserConflict')}>⚠</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      <div className="text-[10px] text-hacker-text-dim/70 italic border-t border-hacker-border/30 pt-3">
        {t('settings.shortcuts.footer')}
      </div>
    </div>
  );
}

export default ShortcutsTab;
