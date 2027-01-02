import { useEffect, useRef, useState } from 'react';
import { istDate, istTime, shortTime } from '../../../core/time.ts';
import type { AppState, ChartData } from '../../../server/api-types.ts';
import { CandleChart, ChartLegend } from '../chart.tsx';
import { Marks } from '../marks.tsx';
import { Card, Empty, Icon, Money } from '../ui.tsx';
import { NoCandles } from './today.tsx';

const idOf = (symbol: string): string => `chart-${symbol}`;

/** Every chart there is, at once. Today keeps its own few. Display only. */
export function Charts({ state }: { state: AppState }) {
  const { charts, stockCharts } = state;
  const all = [...charts, ...stockCharts.filter((c) => !charts.some((x) => x.symbol === c.symbol))];
  const traded = (c: ChartData): boolean => c.levels !== null || c.marks.length > 0;
  const trades = [...all.filter((c) => c.levels), ...all.filter((c) => !c.levels && c.marks.length > 0)];
  const quiet = all.filter((c) => !traded(c));
  const isStock = (c: ChartData): boolean => stockCharts.some((x) => x.symbol === c.symbol);
  const groups: [string, ChartData[]][] = [
    // Together, so one open trade does not leave the rest of its row empty.
    [state.replay ? 'Sample' : trades.length > 0 ? 'Trades and indices' : 'Indices', [...trades, ...quiet.filter((c) => !isStock(c))]],
    ['Stocks', quiet.filter(isStock)],
  ];
  const averages = all.find((c) => c.averages)?.averages ?? null;
  return (
    <div className="wall">
      <header>
        <h1>Charts</h1>
        <p className="caption">Every watched name and every contract in a trade, in 15-minute candles.</p>
        {all.length > 0 && <ChartLegend averages={averages} />}
      </header>
      {all.length === 0 && (
        <Card>
          <Empty title="No candles yet" action={<a className="button" href="#today">Open Today</a>}>{state.replay ? 'Play the sample days on Today to fill the chart.' : 'The charts fill when the watched instruments have prices.'}</Empty>
        </Card>
      )}
      {all.length > 1 && (
        <ul className="names" aria-label="Go to a chart">
          {groups.flatMap(([, list]) => list).map((c) => (
            <li key={c.symbol}><button onClick={() => document.getElementById(idOf(c.symbol))?.scrollIntoView({ block: 'center' })}><span>{c.symbol}</span><Change c={c} /></button></li>
          ))}
        </ul>
      )}
      {groups.filter(([, list]) => list.length > 0).map(([name, list]) => (
        <section key={name} aria-label={name}>
          <h2>{name} <small>{list.length}</small></h2>
          <div className="grid">{list.map((c) => <OneChart key={c.symbol} c={c} now={state.now} marks={state.marks[c.symbol]} />)}</div>
        </section>
      ))}
    </div>
  );
}

/** Arrow, sign and colour together, so colour is never the only signal. */
function Change({ c }: { c: ChartData }) {
  const [first, last] = [c.candles[0], c.candles.at(-1)];
  if (!first || !last) return <span className="num caption">no candles</span>;
  const pct = Number((((last.close - first.open) / first.open) * 100).toFixed(2));
  return (
    <span className={`num money ${pct > 0 ? 'good' : pct < 0 ? 'bad' : 'flat'}`}>
      <Icon name={pct > 0 ? 'up' : pct < 0 ? 'down' : 'dash'} size={12} />{pct > 0 ? '+' : pct < 0 ? '−' : ''}{Math.abs(pct).toFixed(2)}%
    </span>
  );
}

function OneChart({ c, now, marks }: { c: ChartData; now: number; marks: AppState['marks'][string] | undefined }) {
  const [first, last] = [c.candles[0], c.candles.at(-1)];
  // A chart is only drawn once it comes near the screen: thirty at once would be slow on a phone.
  const box = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const eye = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return;
      eye.disconnect();
      setNear(true);
    }, { rootMargin: '600px' });
    eye.observe(box.current!);
    return () => eye.disconnect();
  }, []);
  return (
    <article className="card" id={idOf(c.symbol)} ref={box} aria-label={c.symbol}>
      <header>
        <h3>{c.symbol}{c.levels && <> <span className="tag">in a trade</span></>}</h3>
        {last && <Money paise={last.close} />}
        {first && last && <p className="caption">Last candle {shortTime(last.ts)}</p>}
        {first && last && <p className="caption"><Change c={c} /> since {istDate(first.ts) === istDate(last.ts) ? istTime(first.ts) : shortTime(first.ts)}</p>}
      </header>
      <Marks of={marks} />
      {!last ? <div className="chart"><NoCandles now={now} /></div> : near ? <CandleChart data={c} small inList /> : <div className="chart" />}
    </article>
  );
}
