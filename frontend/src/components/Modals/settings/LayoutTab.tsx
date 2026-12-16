import { useState } from "react";
import { useTranslation } from "../../../i18n";
import { loadPersistedLayout, savePersistedLayout } from "../../Layout/LayoutRenderer";
import type { LayoutType, PanelId } from "../../../types";
import { PANEL_LABEL_KEYS } from "../../../types";

// ── Layout Tab ──────────────────────────────────────────

// Clés i18n des libellés de disposition (les libellés vivent dans
// settings.layout.layouts.*).
const LAYOUT_LABEL_KEYS_2: Record<string, string> = {
  "horizontal-2": "settings.layout.layouts.horizontal2",
  "vertical-2": "settings.layout.layouts.vertical2",
};

const LAYOUT_LABEL_KEYS_3: Record<string, string> = {
  "horizontal-3": "settings.layout.layouts.horizontal3",
  "vertical-3": "settings.layout.layouts.vertical3",
  "top-2-bottom-1": "settings.layout.layouts.top2Bottom1",
  "top-1-bottom-2": "settings.layout.layouts.top1Bottom2",
  "left-2-right-1": "settings.layout.layouts.left2Right1",
  "left-1-right-2": "settings.layout.layouts.left1Right2",
};

function LayoutTab({ onLayoutChange }: { onLayoutChange: () => void }) {
  const { t } = useTranslation();
  const [cfg, setCfg] = useState(() => {
    const saved = loadPersistedLayout();
    return saved || {
      layout2: "horizontal-2" as const,
      layout3: "horizontal-3" as LayoutType,
      slotOrder: ["pi" as PanelId, "terminal" as PanelId, "files" as PanelId, "skills" as PanelId],
      sizes: {} as Record<string, number[]>,
    };
  });

  const save = (updates: Partial<typeof cfg>) => {
    setCfg(prev => {
      const next = { ...prev, ...updates };
      savePersistedLayout(next);
      return next;
    });
    onLayoutChange();
  };

  return (
    <div className="p-3 space-y-4">
      <div className="text-[11px] text-hacker-text-dim">
        {t('settings.layout.intro')}
      </div>

      {/* 2-panel layout */}
      <div className="border border-hacker-border bg-hacker-surface/50">
        <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50">
          <span className="text-xs font-bold text-hacker-accent tracking-wider">{t('settings.layout.panels2')}</span>
        </div>
        <div className="p-2 flex gap-2">
          {Object.entries(LAYOUT_LABEL_KEYS_2).map(([type, labelKey]) => (
            <button
              key={type}
              onClick={() => save({ layout2: type as "horizontal-2" | "vertical-2" })}
              className={`flex-1 text-left px-3 py-2 text-xs border transition-colors ${
                cfg.layout2 === type
                  ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10"
                  : "border-hacker-border text-hacker-text-dim hover:border-hacker-accent/50 hover:text-hacker-text"
              }`}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* 3-panel layout */}
      <div className="border border-hacker-border bg-hacker-surface/50">
        <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50">
          <span className="text-xs font-bold text-hacker-accent tracking-wider">{t('settings.layout.panels3')}</span>
        </div>
        <div className="p-2 grid grid-cols-2 gap-2">
          {Object.entries(LAYOUT_LABEL_KEYS_3).map(([type, labelKey]) => (
            <button
              key={type}
              onClick={() => save({ layout3: type as LayoutType })}
              className={`text-left px-3 py-2 text-xs border transition-colors ${
                cfg.layout3 === type
                  ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10"
                  : "border-hacker-border text-hacker-text-dim hover:border-hacker-accent/50 hover:text-hacker-text"
              }`}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Slot order */}
      <div className="border border-hacker-border bg-hacker-surface/50">
        <div className="px-3 py-2 border-b border-hacker-border bg-hacker-bg/50">
          <span className="text-xs font-bold text-hacker-accent tracking-wider">{t('settings.layout.defaultSlotOrder')}</span>
        </div>
        <div className="p-2">
          <div className="text-[10px] text-hacker-text-dim mb-2">
            {t('settings.layout.slotOrderHint')}
          </div>
          <div className="flex items-center gap-1 text-xs">
            {cfg.slotOrder.map((id, i) => (
              <span key={i} className="flex items-center gap-1">
                {i > 0 && <span className="text-hacker-text-dim">→</span>}
                <span className="text-hacker-accent px-2 py-0.5 border border-hacker-border bg-hacker-bg/50">
                  {t(PANEL_LABEL_KEYS[id])}
                </span>
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="text-[10px] text-hacker-text-dim italic">
        {t('settings.layout.resizeHint')}
      </div>
    </div>
  );
}

export default LayoutTab;
