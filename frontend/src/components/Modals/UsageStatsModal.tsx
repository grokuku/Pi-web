import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { HolafIcon } from "../icons/HolafIcon";
// ── Graphiques : brique HolafCharts (holaf-lib 0.5.0) ───────────────────────
// chart.js / react-chartjs-2 ont été RETIRÉS du projet (étape ②) : ce composant
// n'en importe plus rien depuis la migration vers la brique.
// La brique rend du SVG natif : barres empilées (`barsStacked`), courbes
// (`lines`), camembert (`pie`), avec légende HTML, infobulle au survol et
// graduations formatées par `format`.
import {
  HolafCharts,
  type HolafChartHandle,
  type HolafChartOptions,
  type HolafChartType,
} from "../../vendor/holaf/holaf-charts.js";
import { useTranslation } from "../../i18n";
import { ModalDialog } from "../common/ModalDialog";

interface UsageBucket {
  key: string;
  label: string;
  inputTokens: number;
  outputTokens: number;
}

interface UsageResponse {
  from: string;
  to: string;
  groupBy: string;
  totalInput: number;
  totalOutput: number;
  totalTokens: number;
  buckets: UsageBucket[];
}

type Period = "today" | "week" | "month" | "all";
type GroupBy = "hour" | "day" | "model";
type ChartType = "bar" | "line" | "pie";

// Palette historique du camembert (autant de parts que de modèles) : passée
// telle quelle à la brique via `colors` (couleur CSS brute = utilisée à
// l'identique), ce qui garde les parts reconnaissables d'une version à l'autre.
const PIE_PALETTE = [
  "#4ade80", "#60a5fa", "#fbbf24", "#f87171", "#a78bfa",
  "#34d399", "#fb923c", "#22d3ee", "#e879f9",
];

// Surcharges de tons de la brique (`--hc-*`, mécanisme prévu par la brique pour
// l'hôte) : « entrée » = vert d'accent, « sortie » = bleu d'info, pris dans les
// TOKENS du thème → le tracé suit le mode sombre/clair, ce que les hex figés ne
// faisaient pas.
const CHART_TONE_VARS = {
  "--hc-ok": "var(--accent)",
  "--hc-accent": "var(--info)",
} as React.CSSProperties;

// Hauteur du repère en UNITÉS viewBox (le SVG est width:100% / height:auto :
// la hauteur rendue suit la largeur du conteneur, ~350 px dans la modale).
const CHART_HEIGHT = 320;
// Intervalles de l'axe Y : 7 intervalles = 8 graduations, comme l'ancien graphe.
const CHART_TICKS = 7;
// Taille de texte en PIXELS RÉELS (brique ≥ 0.1.1 ; 11 px est la valeur recommandée).
const CHART_FONT_SIZE_PX = 11;

// Hauteur BORNÉE du conteneur, appliquée au SEUL camembert (voir plus bas).
// En légende latérale la brique borne la colonne à `max-height: 100%` du
// conteneur : cette limite ne se résout QUE si le conteneur a une hauteur
// définie. Ici le conteneur est dans une zone à hauteur automatique (la modale
// défile globalement), donc `max-height: 100%` valait « pas de limite » : avec
// 40 parts la colonne montait à ~770 px, grandissait le conteneur, écrasait le
// <svg> et repoussait les totaux et le tableau ~430 px sous le pli. Avec une
// hauteur explicite, `max-height: 100%` + `overflow-y: auto` prennent effet et
// la colonne défile SUR PLACE. `clamp()` garde le bloc raisonnable sur un
// écran bas et ne le laisse pas grandir sur un écran haut.
const PIE_HOST_HEIGHT = "clamp(300px, 40vh, 380px)";

// Constructeur de la brique pour chaque type de graphique, et type de handle
// correspondant (sert à détecter un changement de type ⇒ destroy + création).
const CHART_FACTORY: Record<
  ChartType,
  (el: HTMLElement, options: HolafChartOptions) => HolafChartHandle
> = {
  bar: (el, o) => HolafCharts.barsStacked(el, o),
  line: (el, o) => HolafCharts.lines(el, o),
  pie: (el, o) => HolafCharts.pie(el, o),
};

const BRIQUE_TYPE: Record<ChartType, HolafChartType> = {
  bar: "bars",
  line: "lines",
  pie: "pie",
};

// Adaptateurs : la table CHART_TYPES référence des composants (tous issus de
// la brique holaf via HolafIcon) sous un type commun { size, className }.
const BarChartIcon = (props: { size?: number; className?: string }) => (
  <HolafIcon name="bar-chart" {...props} />
);
const TrendingUpIcon = (props: { size?: number; className?: string }) => (
  <HolafIcon name="trending-up" {...props} />
);
const PieChartIcon = (props: { size?: number; className?: string }) => (
  <HolafIcon name="pie-chart" {...props} />
);

const CHART_TYPES: {
  type: ChartType;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}[] = [
  { type: "bar", icon: BarChartIcon },
  { type: "line", icon: TrendingUpIcon },
  { type: "pie", icon: PieChartIcon },
];

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function getDateRange(period: Period): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  const from = new Date();
  switch (period) {
    case "today": return { from: to, to };
    case "week": from.setDate(now.getDate() - 7); return { from: from.toISOString().slice(0, 10), to };
    case "month": from.setMonth(now.getMonth() - 1); return { from: from.toISOString().slice(0, 10), to };
    case "all": return { from: "2024-01-01", to };
  }
}

function getGroupByForPeriod(period: Period, groupBy: GroupBy): GroupBy {
  if (groupBy === "hour" && period === "today") return "hour";
  if (groupBy === "hour") return "day";
  return groupBy;
}

// ── Spécifications passées à la brique ───────────────

type TFunction = (key: string) => string;

/** Options communes aux trois vues (format K/M, taille de texte, infobulle). */
function commonOptions(): HolafChartOptions {
  return {
    format: formatTokens,
    ticks: CHART_TICKS,
    height: CHART_HEIGHT,
    fontSizePx: CHART_FONT_SIZE_PX,
    // Infobulle au survol ET au clavier (brique ≥ 0.3.0). La brique préfixe
    // elle-même chaque ligne par le nom de série (et, au camembert, par le
    // libellé de la part + son pourcentage) : `format` ne renvoie donc QUE le
    // nombre, sinon « Entrée: …: … » serait affiché deux fois.
    tooltip: true,
  };
}

function buildSpec(
  chartType: ChartType,
  buckets: UsageBucket[],
  t: TFunction,
): HolafChartOptions {
  const labels = buckets.map((b) => b.label);

  if (chartType === "bar") {
    // Barres empilées entrée/sortie — même empilement que `stack: "tokens"`.
    return {
      ...commonOptions(),
      labels,
      series: [
        { name: t('usage.input'), tone: "ok", values: buckets.map((b) => b.inputTokens) },
        { name: t('usage.output'), tone: "accent", values: buckets.map((b) => b.outputTokens) },
      ],
      legend: { position: "top" },
    };
  }

  if (chartType === "line") {
    // Courbe des jetons TOTAUX (une seule série, comme l'ancien `Line`) :
    // `area` + `points` + `smooth` (brique ≥ 0.5.0) reproduisent le rendu de
    // l'ex-chart.js — aire à 15 % (`area: true`), marqueurs de rayon 3
    // (`points: true`, espacés automatiquement au-delà de 60 points : 187
    // points ⇒ un marqueur sur 4) et courbe lissée (`smooth: true`, tension
    // 0,4). Les TROIS options n'agissent que sur le tracé : ni la légende, ni
    // les graduations, ni les valeurs ne changent.
    return {
      ...commonOptions(),
      labels,
      series: [
        {
          name: t('usage.totalTokens'),
          tone: "ok",
          values: buckets.map((b) => b.inputTokens + b.outputTokens),
        },
      ],
      legend: { position: "top" },
      area: true,
      points: true,
      smooth: true,
    };
  }

  // Camembert : agrégation par libellé (un modèle = une part) comme avant.
  const agg = new Map<string, number>();
  for (const b of buckets) {
    agg.set(b.label, (agg.get(b.label) ?? 0) + b.inputTokens + b.outputTokens);
  }
  const pieLabels = [...agg.keys()];
  const pieValues = [...agg.values()];
  return {
    ...commonOptions(),
    labels: pieLabels,
    values: pieValues,
    colors: pieLabels.map((_, i) => PIE_PALETTE[i % PIE_PALETTE.length]),
    // Légende en COLONNE à droite du disque (brique ≥ 0.5.0) : les libellés
    // longs et nombreux ne prennent plus la place du disque, et c'est la
    // colonne seule qui défile. La police reste en px réels (11) : la brique
    // convertit `fontSizePx` sur la largeur du <svg>, pas du conteneur.
    legend: { position: "right" },
    donut: false,
  };
}

// ── Main Modal ─────────────────────────────────────────

export function UsageStatsModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<Period>("week");
  const [groupBy, setGroupBy] = useState<GroupBy>("day");
  const [chartType, setChartType] = useState<ChartType>("bar");
  const [data, setData] = useState<UsageResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const effectiveGroupBy = getGroupByForPeriod(period, groupBy);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const { from, to } = getDateRange(period);
      const res = await fetch(`/api/usage?from=${from}&to=${to}&groupBy=${effectiveGroupBy}`);
      if (res.ok) setData(await res.json());
    } catch {
      setData(null);
    }
    setLoading(false);
  }, [period, effectiveGroupBy]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // Tableau STABLE (l'API renvoie un nouveau tableau à chaque `data`) : sans
  // cela la spécification serait recalculée à chaque rendu et `update()`
  // serait appelé pour rien.
  const bars = useMemo(() => data?.buckets ?? [], [data]);
  const hasData = bars.length > 0;

  const spec = useMemo(
    () => (hasData ? buildSpec(chartType, bars, t) : null),
    [bars, chartType, hasData, t],
  );

  // ── Cycle de vie de la brique ──
  // Une seule instance vivante : créée au montage (ou quand le TYPE change,
  // seule situation où le constructeur diffère), mise à jour en place par
  // `update()` dès que les données ou un filtre changent (aucune recréation,
  // donc aucun clignotement), détruite au démontage (observateur interne et
  // panneau d'infobulle compris).
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HolafChartHandle | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !spec) return;
    const expected = BRIQUE_TYPE[chartType];
    if (!handleRef.current || handleRef.current.type !== expected) {
      handleRef.current?.destroy();
      handleRef.current = CHART_FACTORY[chartType](host, spec);
    } else {
      handleRef.current.update(spec);
    }
  }, [spec, chartType]);

  useEffect(() => () => {
    handleRef.current?.destroy();
    handleRef.current = null;
  }, []);

  // Le camembert seul reçoit la hauteur bornée : en barres/courbe le conteneur
  // garde sa hauteur naturelle (le <svg> du repère, ~350 px) — rien ne doit
  // rétrécir dans ces deux vues.
  // Le <svg> du camembert est ensuite étiré à la hauteur du cadre (`h-full`) :
  // son ratio (1000 × 320) le laisserait sinon collé en haut avec une bande
  // vide sous le disque. `preserveAspectRatio="xMidYMid meet"` de la brique
  // recentre alors le disque verticalement SANS le déformer — c'est une règle
  // de l'HÔTE sur le conteneur, pas une retouche de la brique.
  const isPie = chartType === "pie";
  const hostStyle = useMemo<React.CSSProperties>(
    () => (isPie ? { ...CHART_TONE_VARS, height: PIE_HOST_HEIGHT } : CHART_TONE_VARS),
    [isPie],
  );

  return (
    <ModalDialog id="usage-stats" onClose={onClose}>
      <div className="flex flex-col h-full">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-hacker-border">
          <div className="flex items-center gap-2 text-hacker-accent font-bold text-sm">
            <HolafIcon name="bar-chart" size={16} />
            {t('usage.title')}
          </div>
          <button
            onClick={onClose}
            className="text-hacker-text-dim hover:text-hacker-accent"
          >
            <HolafIcon name="x" size={16} />
          </button>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-hacker-border/50">
          {/* Period */}
          <span className="text-[10px] text-hacker-text-dim uppercase tracking-wide flex items-center gap-1">
            <HolafIcon name="calendar" size={10} /> {t('usage.period')}
          </span>
          {(["today", "week", "month", "all"] as Period[]).map((p) => (
            <button
              key={p}
              onClick={() => setPeriod(p)}
              className={`text-[10px] px-2 py-0.5 rounded border transition-colors ${
                period === p
                  ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10"
                  : "border-transparent text-hacker-text-dim hover:text-hacker-text hover:border-hacker-border"
              }`}
            >
              {p === "today" ? t('usage.today') : p === "week" ? t('usage.thisWeek') : p === "month" ? t('usage.thisMonth') : t('usage.all')}
            </button>
          ))}

          <span className="text-hacker-border/30 mx-1">│</span>

          {/* Grouping */}
          <span className="text-[10px] text-hacker-text-dim uppercase tracking-wide flex items-center gap-1">
            <HolafIcon name="hash" size={10} /> {t('usage.group')}
          </span>
          {(["hour", "day", "model"] as GroupBy[]).map((g) => {
            const disabled = g === "hour" && period !== "today";
            return (
              <button
                key={g}
                disabled={disabled}
                onClick={() => setGroupBy(g)}
                className={`text-[10px] px-2 py-0.5 rounded border transition-colors ${
                  disabled
                    ? "border-transparent text-hacker-text-dim/30 cursor-not-allowed"
                    : effectiveGroupBy === g
                    ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10"
                    : "border-transparent text-hacker-text-dim hover:text-hacker-text hover:border-hacker-border"
                }`}
                title={disabled ? t('usage.hourDisabled') : undefined}
              >
                {g === "hour" ? t('usage.hour') : g === "day" ? t('usage.day') : t('usage.model')}
              </button>
            );
          })}

          <span className="text-hacker-border/30 mx-1">│</span>

          {/* Chart type */}
          <span className="text-[10px] text-hacker-text-dim uppercase tracking-wide">{t('usage.chartType')}</span>
          {CHART_TYPES.map(({ type, icon: Icon }) => (
            <button
              key={type}
              onClick={() => setChartType(type)}
              className={`text-[10px] px-2 py-0.5 rounded border transition-colors flex items-center gap-1 ${
                chartType === type
                  ? "border-hacker-accent text-hacker-accent bg-hacker-accent/10"
                  : "border-transparent text-hacker-text-dim hover:text-hacker-text hover:border-hacker-border"
              }`}
            >
              <Icon size={10} />
              {type === "bar" ? t('usage.chartBar') : type === "line" ? t('usage.chartLine') : t('usage.chartPie')}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto px-4 py-3">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-hacker-text-dim text-sm">
              <HolafIcon name="bar-chart" className="animate-pulse mr-2" size={14} />
              {t('common.loading')}
            </div>
          ) : !data ? (
            <div className="flex items-center justify-center py-12 text-hacker-text-dim text-sm">
              {t('usage.loadError')}
            </div>
          ) : !hasData ? (
            <div className="flex items-center justify-center py-12 text-hacker-text-dim text-sm">
              <HolafIcon name="brain" size={14} className="mr-2" />
              {t('usage.noDataForPeriod')}
            </div>
          ) : (
            <>
              {/* Chart — la brique dessine dans ce conteneur (le seul nœud
                  qu'elle gère : <svg> + légende HTML + panneau d'infobulle). */}
              <div
                ref={hostRef}
                style={hostStyle}
                className={isPie ? "[&>svg]:h-full" : undefined}
                data-testid="usage-chart"
              />

              {/* Totals */}
              <div className="flex flex-wrap gap-4 mt-4 pt-2 border-t border-hacker-border/50 text-xs">
                <span className="text-hacker-text-dim">
                  {t('usage.totalInput')}: <span className="text-hacker-accent">{formatTokens(data.totalInput)}</span>
                </span>
                <span className="text-hacker-text-dim">
                  {t('usage.totalOutput')}: <span className="text-hacker-accent">{formatTokens(data.totalOutput)}</span>
                </span>
                <span className="text-hacker-text-dim">
                  {t('usage.totalLabel')} <span className="text-hacker-accent font-bold">{formatTokens(data.totalTokens)}</span>
                </span>
              </div>

              {/* Table */}
              <div className="mt-3 max-h-[200px] overflow-auto">
                <table className="w-full text-[11px] border-collapse">
                  <thead className="sticky top-0 bg-hacker-surface">
                    <tr className="text-hacker-text-dim border-b border-hacker-border">
                      <th className="text-left py-1 pr-3 font-medium">
                        {effectiveGroupBy === "model" ? t('usage.model') : t('usage.period')}
                      </th>
                      <th className="text-right py-1 px-2 font-medium w-[70px]">{t('usage.inputTokens')}</th>
                      <th className="text-right py-1 px-2 font-medium w-[70px]">{t('usage.outputTokens')}</th>
                      <th className="text-right py-1 pl-2 font-medium w-[70px]">{t('usage.totalTokens')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bars.map((b) => (
                      <tr key={b.key} className="border-b border-hacker-border/20 hover:bg-hacker-bg/30">
                        <td className="py-1 pr-3 text-hacker-text">{b.label}</td>
                        <td className="text-right py-1 px-2 text-hacker-accent font-mono">{formatTokens(b.inputTokens)}</td>
                        <td className="text-right py-1 px-2 text-hacker-info font-mono">{formatTokens(b.outputTokens)}</td>
                        <td className="text-right py-1 pl-2 text-hacker-text-bright font-mono">{formatTokens(b.inputTokens + b.outputTokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
