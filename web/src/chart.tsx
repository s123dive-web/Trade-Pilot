import {
  CandlestickSeries, createChart, createSeriesMarkers, LineStyle, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import { istDate, istDateTime, istTime } from '../../core/time.ts';
import type { ChartData } from '../../server/api-types.ts';

const seconds = (ms: number) => (ms / 1000) as UTCTimestamp;
const UP = '#53c556';
const DOWN = '#eb6263';

export function CandleChart({ data }: { data: ChartData }) {
  const box = useRef<HTMLDivElement>(null);
  const made = useRef<{ chart: IChartApi; series: ISeriesApi<'Candlestick'>; marks: ISeriesMarkersPluginApi<Time>; lines: IPriceLine[] } | null>(null);

  useEffect(() => {
    const chart = createChart(box.current!, {
      autoSize: true,
      layout: { background: { color: '#172030' }, textColor: '#a9b4c6', fontFamily: 'Inter Variable, sans-serif', fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: '#243044' } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, tickMarkFormatter: (t: Time, kind: number) => (kind <= 2 ? istDate(Number(t) * 1000).slice(5) : istTime(Number(t) * 1000)) },
      localization: { locale: 'en-IN', timeFormatter: (t: Time) => `${istDateTime(Number(t) * 1000)} IST` },
      handleScroll: { vertTouchDrag: false },
    });
    // Hollow up candles and filled down candles, so the two differ without colour.
    const series = chart.addSeries(CandlestickSeries, { upColor: '#172030', downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN });
    made.current = { chart, series, marks: createSeriesMarkers(series, []), lines: [] };
    return () => {
      made.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const m = made.current;
    if (!m) return;
    m.series.setData(data.candles.map((c) => ({ time: seconds(c.ts), open: c.open / 100, high: c.high / 100, low: c.low / 100, close: c.close / 100 })));
    m.marks.setMarkers(
      data.marks.map((x) => ({ time: seconds(x.ts), position: x.side === 'BUY' ? 'belowBar' : 'aboveBar', shape: x.exit ? 'circle' : x.side === 'BUY' ? 'arrowUp' : 'arrowDown', color: '#f2b340', text: x.exit ? '' : x.side === 'BUY' ? 'Buy' : 'Sell' })),
    );
    for (const l of m.lines) m.series.removePriceLine(l);
    const l = data.levels;
    m.lines = l
      ? [
          m.series.createPriceLine({ price: l.target / 100, color: UP, lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'Target' }),
          m.series.createPriceLine({ price: l.entry / 100, color: '#f2b340', lineWidth: 1, lineStyle: LineStyle.Solid, title: 'Entry' }),
          m.series.createPriceLine({ price: l.stop / 100, color: DOWN, lineWidth: 1, lineStyle: LineStyle.Dotted, title: 'Stop' }),
        ]
      : [];
    // Lines do not count towards the price range by themselves, so widen it to keep all three in view.
    m.series.applyOptions({
      autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } | null } | null) => {
        const info = base();
        if (!info?.priceRange || !l) return info;
        const at = [l.entry, l.stop, l.target].map((v) => v / 100);
        return { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, ...at), maxValue: Math.max(info.priceRange.maxValue, ...at) } };
      },
    });
    m.chart.timeScale().fitContent();
  }, [data]);

  return (
    <>
      <div className="chart" ref={box} role="img" aria-label={`15-minute candles of ${data.symbol}${data.levels ? ' with entry, stop and target lines' : ''}`} />
      {data.marks.length > 0 && <small>Arrow: entry. Dot: exit. Filled candles closed lower.</small>}
    </>
  );
}
