import {
  CandlestickSeries, createChart, LineSeries, LineStyle, type IChartApi, type IPriceLine, type ISeriesApi, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import { istTime, shortTime } from '../../core/time.ts';
import type { ChartData } from '../../server/api-types.ts';
import { ChartTags } from './chart-tags.ts';

const seconds = (ms: number) => (ms / 1000) as UTCTimestamp;
// The same colours as in styles.css. A canvas cannot read them from there.
const CARD = '#0d0f11';
const GOLD = '#f3cf4e';
const RED = '#e5484d';
const STOP = '#ff7a80';
const TARGET = '#53c556';
const FAST = '#4aa3df';
const SLOW = '#d8d4ca';

/** What the lines and the candles mean. A page with many charts says it once. */
export function ChartLegend({ averages }: { averages: ChartData['averages'] }) {
  return (
    <small className="legend">
      {averages && <><span className="fast">Fast average ({averages.fast.n})</span><span className="slow">Slow average ({averages.slow.n})</span></>}
      <span>Filled candles closed lower</span>
    </small>
  );
}

/** inList: one of many on a page. The mouse wheel then scrolls the page, not the chart, and the page has the legend. */
export function CandleChart({ data, small, inList = false }: { data: ChartData; small: boolean; inList?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const made = useRef<{ chart: IChartApi; series: ISeriesApi<'Candlestick'>; fast: ISeriesApi<'Line'>; slow: ISeriesApi<'Line'>; tags: ChartTags; lines: IPriceLine[] } | null>(null);

  useEffect(() => {
    const chart = createChart(box.current!, {
      autoSize: true,
      layout: { background: { color: CARD }, textColor: '#a3a29b', fontFamily: 'JetBrains Mono Variable, monospace', fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: '#1e2023' } },
      // Room above and below for the tags.
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.14, bottom: 0.14 } },
      timeScale: { borderVisible: false, timeVisible: true, rightOffsetPixels: 48, tickMarkFormatter: (t: Time, kind: number) => (kind <= 2 ? shortTime(Number(t) * 1000).split(',')[0]! : istTime(Number(t) * 1000)) },
      localization: { locale: 'en-IN', timeFormatter: (t: Time) => `${shortTime(Number(t) * 1000)} IST` },
      handleScroll: { vertTouchDrag: false, mouseWheel: !inList },
      handleScale: { mouseWheel: !inList },
    });
    // Hollow up candles and filled down candles, so the two differ without colour.
    const series = chart.addSeries(CandlestickSeries, { upColor: CARD, downColor: RED, borderUpColor: GOLD, borderDownColor: RED, wickUpColor: GOLD, wickDownColor: RED });
    // One line is dashed, so the two differ without colour as well.
    const quiet = { lineWidth: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false } as const;
    const fast = chart.addSeries(LineSeries, { ...quiet, color: FAST });
    const slow = chart.addSeries(LineSeries, { ...quiet, color: SLOW, lineStyle: LineStyle.Dashed });
    const tags = new ChartTags();
    series.attachPrimitive(tags);
    made.current = { chart, series, fast, slow, tags, lines: [] };
    return () => {
      made.current = null;
      chart.remove();
    };
  }, [inList]);

  // State arrives up to 4 times a second. Drawing only on a real change keeps the owner's own zoom and scroll.
  const shape = JSON.stringify(data);
  const view = `${data.symbol} ${data.candles[0]?.ts} ${data.candles.length}`;
  const shown = useRef<{ chart: IChartApi; view: string } | null>(null);
  useEffect(() => {
    const m = made.current;
    if (!m) return;
    const data = JSON.parse(shape) as ChartData;
    m.series.setData(data.candles.map((c) => ({ time: seconds(c.ts), open: c.open / 100, high: c.high / 100, low: c.low / 100, close: c.close / 100 })));
    const line = (at: (number | null)[] = []) => data.candles.flatMap((c, i) => (at[i] == null ? [] : [{ time: seconds(c.ts), value: at[i] / 100 }]));
    m.fast.setData(line(data.averages?.fast.at));
    m.slow.setData(line(data.averages?.slow.at));
    m.tags.set(
      data.marks.flatMap((x) => {
        const c = data.candles.find((k) => k.ts === x.ts);
        const below = x.side === 'BUY';
        return c ? [{ time: seconds(x.ts), price: (below ? c.low : c.high) / 100, below, exit: x.exit, text: x.exit ? 'Exit' : below ? 'Buy' : 'Sell' }] : [];
      }),
    );
    for (const l of m.lines) m.series.removePriceLine(l);
    const l = data.levels;
    m.lines = l
      ? [
          ...(l.target === null ? [] : [m.series.createPriceLine({ price: l.target / 100, color: TARGET, lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'Target', axisLabelTextColor: '#0b0b0b' })]),
          m.series.createPriceLine({ price: l.entry / 100, color: GOLD, lineWidth: 1, lineStyle: LineStyle.Solid, title: 'Entry', axisLabelTextColor: '#0b0b0b' }),
          m.series.createPriceLine({ price: l.stop / 100, color: STOP, lineWidth: 1, lineStyle: LineStyle.Dotted, title: 'Stop', axisLabelTextColor: '#0b0b0b' }),
        ]
      : [];
    // Lines do not count towards the price range by themselves, so widen it to keep all three in view.
    m.series.applyOptions({
      // In a trade the last price is in the card above, and its label here would cover the entry label.
      lastValueVisible: l === null,
      priceLineVisible: l === null,
      autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } | null } | null) => {
        const info = base();
        if (!info?.priceRange || !l) return info;
        const at = [l.entry, l.stop, l.target ?? l.entry].map((v) => v / 100);
        return { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, ...at), maxValue: Math.max(info.priceRange.maxValue, ...at) } };
      },
    });
    if (shown.current?.chart !== m.chart || shown.current.view !== view) m.chart.timeScale().fitContent();
    shown.current = { chart: m.chart, view };
  }, [shape, view]);

  return (
    <>
      <div className={small ? 'chart small' : 'chart'} ref={box} role="img" aria-label={`15-minute candles of ${data.symbol}${data.levels ? ` with entry${data.levels.target === null ? ' and stop' : ', stop and target'} lines` : ''}`} />
      {!inList && <ChartLegend averages={data.averages} />}
    </>
  );
}
