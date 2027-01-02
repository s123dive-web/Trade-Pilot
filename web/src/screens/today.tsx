import { useState, type CSSProperties, type ReactNode } from 'react';
import { formatRupees } from '../../../core/money.ts';
import { CANDLE_MS, dayWords, isSessionOpen, istDate, istMsOfDay, istTime, MINUTE, SESSION_OPEN, shortTime } from '../../../core/time.ts';
import { EXIT_WORDS } from '../../../core/reasons.ts';
import type { AgentState, AppState, ChartData } from '../../../server/api-types.ts';
import { api } from '../api.ts';
import { CandleChart } from '../chart.tsx';
import { Marks } from '../marks.tsx';
import { Filings } from './filings.tsx';
import { Card, Empty, Icon, Money, type IconName } from '../ui.tsx';
import { usePhone, useWide } from '../width.ts';

const FLOW = [
  ['SCANNER', 'Scan'],
  ['RISK', 'Check'],
  ['SIZER', 'Size'],
  ['EXECUTOR', 'Execute'],
  ['LOGGER', 'Log'],
] as const;
const WORDS: Record<AgentState, [string, IconName]> = { idle: ['Idle', 'dash'], ok: ['OK', 'check'], blocked: ['Blocked', 'cross'], working: ['Working', 'up'], off: ['Off', 'dash'] };

export function Today({ state }: { state: AppState }) {
  const { charts, stockCharts } = state;
  const phone = usePhone();
  const wide = useWide();
  const agents = <Agents state={state} jobs={wide} />;
  const top = state.open.length + state.closed.length > 0 && (
    <>
      {state.open.length > 0 ? <OpenTrades state={state} /> : <Now state={state} />}
      <ClosedTrades state={state} />
    </>
  );
  const none = charts.length + stockCharts.length === 0 && (
    <Card title="Chart">
      <Empty title="No candles yet">{state.replay ? 'Play the sample days to fill the chart.' : 'The chart fills when a watched instrument has prices.'}</Empty>
    </Card>
  );
  if (phone) {
    return (
      <div className="today">
        <h1 className="hidden">Today</h1>
        <Numbers state={state} />
        {top || <><Now state={state} /><Session state={state} /></>}
        {none}
        <PickedChart charts={[...charts, ...stockCharts.filter((c) => !charts.some((x) => x.symbol === c.symbol))]} now={state.now} marks={state.marks} what="Chart to show" memory="tradepilot-chart" />
        <TradeLog state={state} />
        <Flow state={state} />
        <WatchList state={state} />
        <Filings state={state} />
        {agents}
        <Activity state={state} />
      </div>
    );
  }
  const first = charts[0];
  const flow = <><Flow state={state} /><WatchList state={state} /><Filings state={state} /></>;
  return (
    <div className="today">
      <h1 className="hidden">Today</h1>
      {!wide && <Numbers state={state} />}
      {top}
      <div className="columns">
        <div className="column charts">
          {!top && <Now state={state} />}
          {none}
          {first && <ChartCard key={first.symbol} chart={first} now={state.now} marks={state.marks} tall />}
          {(charts.length > 1 || stockCharts.length > 0) && (
            <div className="more">
              {charts.slice(1).map((c) => <ChartCard key={c.symbol} chart={c} now={state.now} marks={state.marks} />)}
              <PickedChart charts={stockCharts} now={state.now} marks={state.marks} what="Stock to show" memory="tradepilot-stock" />
            </div>
          )}
        </div>
        <div className="column">
          {!top && <Session state={state} />}
          <TradeLog state={state} />
          {!wide && flow}
          <Activity state={state} />
        </div>
        {wide && <div className="column narrow">{flow}{agents}</div>}
      </div>
      {!wide && agents}
    </div>
  );
}

/** The four numbers of O9. In the top bar where there is room, and first on Today elsewhere. */
export function Numbers({ state }: { state: AppState }) {
  const { numbers: n, mode } = state;
  return (
    <dl className="tiles">
      <div><dt>{mode === 'REPLAY' ? 'Virtual balance' : mode === 'PAPER' ? 'Paper balance' : 'Your LIVE capital plus results'}</dt><dd><Money paise={n.balance} /></dd></div>
      <div><dt>Trades</dt><dd className="num">{n.trades}</dd></div>
      <div className="won"><dt>Wins</dt><dd className="num">{n.wins}</dd></div>
      <div className="lost"><dt>Losses</dt><dd className="num">{n.losses}</dd></div>
    </dl>
  );
}

function Flow({ state }: { state: AppState }) {
  const { flow, closed } = state;
  const holding = state.open.some((p) => p.state !== 'ENTRY_PENDING');
  const checked = state.agents.find((a) => a.id === 'RISK')!.ts;
  return (
    <Card title="Live flow" note={checked !== null && `Last signal ${shortTime(checked)}`}>
      <ol className="flow" aria-label="Flow of the last signal">
        {FLOW.map(([id, word]) => {
          const a = state.agents.find((x) => x.id === id)!;
          const holds = id === 'EXECUTOR' && holding && a.state !== 'blocked';
          return (
            <li key={id} className={holds ? 'working' : a.state}>
              <i><Icon name={id} size={18} /></i>
              <span>{word}</span>
              <small>{holds ? 'Holding' : <><Icon name={WORDS[a.state][1]} size={12} />{WORDS[a.state][0]}</>}</small>
            </li>
          );
        })}
      </ol>
      <dl className="counts">
        <div><dt>Signals</dt><dd>{flow.signals}</dd></div>
        <div><dt>Blocked</dt><dd>{flow.blocked}</dd></div>
        <div><dt>Journal</dt><dd>{flow.rows} {flow.rows === 1 ? 'row' : 'rows'}</dd></div>
        <div><dt>Last trade</dt><dd className={closed[0] ? (closed[0].net > 0 ? 'good' : closed[0].net < 0 ? 'bad' : '') : ''}>{closed[0] ? `${closed[0].net > 0 ? '+' : ''}${formatRupees(closed[0].net, 0)}` : 'none'}</dd></div>
      </dl>
    </Card>
  );
}

/** Every entry and exit, newest first, each with its reason. */
function TradeLog({ state }: { state: AppState }) {
  const { closed, open, period, replay } = state;
  const why = (p: { direction: string; set: string | null }) => `${p.direction} signal${p.set ? ` by the ${p.set} rules` : ''}, all gates passed.`;
  const rows = [
    ...open.flatMap((p) => (p.openedAt === null ? [] : [{ key: `${p.id} in`, ts: p.openedAt, exit: false, symbol: p.symbol, right: <span className="tag quiet">OPEN</span>, text: <>{p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} />. {why(p)}</> }])),
    ...closed.flatMap((p) => [
      { key: `${p.id} out`, ts: p.closedAt, exit: true, symbol: p.symbol, right: <Money paise={p.net} signed />, text: <>Out at <Money paise={p.exit} /> because {EXIT_WORDS[p.why] ?? p.why}{p.note && `: ${p.note}`}. Net of charges.</> },
      { key: `${p.id} in`, ts: p.openedAt, exit: false, symbol: p.symbol, right: null, text: <>{p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} />. {why(p)}</> },
    ]),
  ].sort((a, b) => b.ts - a.ts);
  return (
    <Card title="Trade log" note={`${closed.length} closed, ${period.toLowerCase()}`}>
      {rows.length === 0 && <Empty title="None yet">Every signal, taken or skipped, is in the <a href="#journal">Journal</a> with its reason.</Empty>}
      {rows.length > 0 && (
        <ol className="log scroll" tabIndex={0} aria-label="Trade log, newest first">
          {rows.map((r) => (
            <li key={r.key}>
              <time>{istTime(r.ts)}{replay && <span>{shortTime(r.ts).split(',')[0]}</span>}</time>
              <span className={r.exit ? 'tag exit' : 'tag'}>{r.exit ? 'EXIT' : 'ENTER'}</span>
              <strong>{r.symbol}</strong>
              <span>{r.right}</span>
              <small>{r.text}</small>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function Session({ state }: { state: AppState }) {
  const { limits: l, numbers: n, replay } = state;
  const change = state.closed.reduce((sum, p) => sum + p.net, 0);
  // The large number is the whole result of the day. In REPLAY it counts closed trades only, like the numbers above.
  const open = !replay && state.open.length > 0;
  const result = replay ? change : l.net;
  const used = l.floor < 0 ? Math.max(0, Math.min(100, (l.net / l.floor) * 100)) : 0;
  return (
    <Card className="first" title="Session result" note={state.period}>
      <dl className="session" style={{ '--signs': Math.max(9, formatRupees(result).length + 1) } as CSSProperties}>
        <div className="big-one"><dt>{open ? 'Result with open trades' : 'Result after charges'}</dt><dd><Money paise={result} signed /></dd></div>
        <div><dt>Start</dt><dd><Money paise={n.balance - change} /></dd></div>
        <div><dt>Now, closed trades</dt><dd className="gold"><Money paise={n.balance} /></dd></div>
        {open && <div><dt>Closed trades only</dt><dd><Money paise={change} signed /></dd></div>}
        {!replay && (
          <>
            <div><dt>Everything closes at</dt><dd><Money paise={l.floor} signed /></dd></div>
            <div><dt>Trades used</dt><dd className="num">{l.trades} of {l.maxTrades}</dd></div>
          </>
        )}
        {state.peak && <div><dt>Most money in use</dt><dd className="num">{formatRupees(state.peak.paise, 0)}</dd><small>{(replay ? shortTime : istTime)(state.peak.ts)}, {state.peak.trades} trade{state.peak.trades !== 1 && 's'}</small></div>}
      </dl>
      {(!replay || replay.day) && (
        <div className="used">
          <progress className="loss" max={100} value={used} aria-label="Daily loss limit used" />
          <small>{used.toFixed(0)}% of the daily loss limit used{replay?.day && ` on ${dayWords(replay.day)}`}</small>
        </div>
      )}
      <small>Balance, wins and losses count closed trades only, after charges.{state.mode === 'LIVE' && ' This is not your Zerodha balance.'}{state.peak && ' Money in use is the full entry price of all trades open at the same moment.'}</small>
    </Card>
  );
}

function Activity({ state: { feed } }: { state: AppState }) {
  return (
    <Card className="fill" title="Activity" note={feed.length > 0 && 'Newest first'}>
      {feed.length === 0 && <Empty title="Nothing yet">Every step of every agent shows up here.</Empty>}
      <ol className="feed scroll" tabIndex={0} aria-label="Activity, newest first">
        {feed.map((e, i) => {
          const day = istDate(e.ts);
          const newDay = i === 0 || istDate(feed[i - 1]!.ts) !== day;
          return (
            <li key={e.id}>
              {newDay && <h3>{dayWords(day)}</h3>}
              <time>{istTime(e.ts)}</time>
              <b>{e.agent}</b>
              <span>{e.text}</span>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function WatchList({ state: { watching, marks } }: { state: AppState }) {
  if (watching.length === 0) return null;
  return (
    <Card title="Watching" note="After the last finished candle">
      <ul className="watching scroll" tabIndex={0} aria-label="Watching">
        {watching.map((w) => (
          <li key={w.name}>
            <div><strong>{w.name}</strong>{w.close !== null && <span><Money paise={w.close} /> at {istTime(w.ts! + CANDLE_MS)}</span>}</div>
            <small>{w.text}.</small>
            <Marks of={marks[w.name]} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Agents({ state: { agents }, jobs }: { state: AppState; jobs: boolean }) {
  const off = agents.filter((a) => a.state === 'off').length;
  return (
    <Card title="Agents" note={`${agents.length - off} on, ${off} off`}>
      <ul className="agents">
        {agents.map((a) => (
          <li key={a.id} className={a.state}>
            <Icon name={a.id} size={24} />
            <div>
              <strong>{a.name}</strong>
              {jobs && <small>{a.job}</small>}
            </div>
            <span className={`tag ${a.state === 'off' || a.state === 'idle' ? 'quiet' : ''}`}><Icon name={WORDS[a.state][1]} size={12} />{WORDS[a.state][0]}</span>
            <p>{a.text}</p>
          </li>
        ))}
      </ul>
      {!jobs && (
        <details>
          <summary>What each agent does</summary>
          <dl className="jobs">
            {agents.map((a) => <div key={a.id}><dt>{a.name}</dt><dd>{a.job}</dd></div>)}
          </dl>
        </details>
      )}
    </Card>
  );
}

export function NoCandles({ now }: { now: number }) {
  return <Empty title="No candles yet">{istMsOfDay(now) < (SESSION_OPEN + 15) * MINUTE ? 'The first candle of the day closes at 09:30.' : 'Candles show here as soon as they load.'}</Empty>;
}

function ChartCard({ chart: c, now, marks, tall = false, pick }: { chart: ChartData; now: number; marks: AppState['marks']; tall?: boolean; pick?: ReactNode }) {
  const last = c.candles.at(-1);
  return (
    <Card className="fill" title={<>{c.levels || c.marks.length > 0 ? 'Trade details' : 'Chart'} <b>{c.symbol}</b></>} note={`15 min${last ? `, last candle ${shortTime(last.ts)}` : ''}`}>
      {pick}
      <Marks of={marks[c.symbol]} />
      {last ? <CandleChart data={c} small={!tall && c.levels === null} /> : <div className="chart small"><NoCandles now={now} /></div>}
    </Card>
  );
}

/** One chart at a time, picked by the owner: every chart on a phone, the watched stocks elsewhere. This browser remembers the choice. */
function PickedChart({ charts, now, marks, what, memory }: { charts: ChartData[]; now: number; marks: AppState['marks']; what: string; memory: string }) {
  const [picked, setPicked] = useState(() => localStorage.getItem(memory));
  // Until the owner picks one, or when the picked one is gone, the first one shows. A trade comes first.
  const c = charts.find((x) => x.symbol === picked) ?? charts[0];
  if (!c) return null;
  const pick = (symbol: string) => {
    setPicked(symbol);
    localStorage.setItem(memory, symbol);
  };
  return (
    <ChartCard
      chart={c} now={now} marks={marks}
      pick={charts.length > 1 && (
        <label>
          {what}
          <select value={c.symbol} onChange={(e) => pick(e.target.value)}>
            {charts.map((x) => <option key={x.symbol} value={x.symbol}>{x.symbol}{x.levels && ' (in a trade)'}</option>)}
          </select>
        </label>
      )}
    />
  );
}

/** The one thing to know right now, and the one thing to do. */
function Now({ state }: { state: AppState }) {
  const { replay } = state;
  return replay ? <ReplayCard state={state} replay={replay} /> : <Quiet state={state} />;
}

const SORT_MS = 5000;

/** Highest result first. The order is worked out again every 5 seconds and when a trade opens or closes, so boxes do not swap with every price. */
function useBestFirst(state: AppState): AppState['open'] {
  const key = `${Math.floor(state.now / SORT_MS)} ${state.open.map((p) => `${p.id}${p.state === 'ENTRY_PENDING'}`).join(' ')}`;
  const best = (): string[] => {
    // An order that is not filled yet has no result, so it comes last.
    const rank = (p: AppState['open'][number]) => (p.state === 'ENTRY_PENDING' ? -Infinity : p.net);
    return state.open.toSorted((a, b) => (rank(a) === rank(b) ? 0 : rank(b) - rank(a))).map((p) => p.id);
  };
  const [was, setWas] = useState(() => ({ key, ids: best() }));
  const order = was.key === key ? was : { key, ids: best() };
  if (order !== was) setWas(order);
  return order.ids.flatMap((id) => state.open.find((p) => p.id === id) ?? []);
}

/** Every open trade as its own box, around the session result where there is room. Everything else on Today comes below. */
function OpenTrades({ state }: { state: AppState }) {
  const open = useBestFirst(state);
  const filled = open.filter((p) => p.state !== 'ENTRY_PENDING');
  const sum = (of: (p: AppState['open'][number]) => number) => filled.reduce((n, p) => n + of(p), 0);
  const { closed } = state;
  return (
    <section className="live" aria-label="Open trades">
      <header>
        <h2>{open.length === 1 ? '1 open trade' : `${open.length} open trades`}</h2>
        {closed.length > 0 && <button className="link" onClick={() => document.getElementById('closed-trades')?.scrollIntoView({ block: 'start' })}>{closed.length} closed below</button>}
        {filled.length > 0 && <span className="note">{open.length > 1 && 'Together '}<Money paise={sum((p) => p.net)} signed /> if closed now{open.length > 1 && ', highest first'}</span>}
      </header>
      <Around state={state} n={open.length}>
        {open.map((p, i) => {
          const waiting = p.state === 'ENTRY_PENDING';
          return (
            <li key={p.id} className={`open ${waiting ? '' : signOf(p.net)}`} style={placeOf(i, open.length)}>
              <div><strong>{p.symbol}</strong>{p.set && <span className="tag quiet">{p.set}</span>}<span className="tag">{waiting ? 'Waiting' : p.state === 'EXITING' ? 'Closing' : 'Open'}</span></div>
              <div className="big">{waiting ? <span>No result yet</span> : <Money paise={p.net} signed />}</div>
              <small>{waiting ? `Order sent to ${p.side === 'BUY' ? 'buy' : 'sell'}` : p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} /></small>
              <Range p={p} />
              {p.replay && <TimeMachine r={p.replay} />}
              {p.byIndex && <small>{p.byIndex.target === null && p.byIndex.moves ? <>Closes when {p.byIndex.name} is at {points(p.byIndex.stop)} (stop-loss, moves along with the price), or when the Jurik line or MACD turns. The stop above is the second line of defence.</> : p.byIndex.target === null ? <>Closes when {p.byIndex.name} touches its Jurik line, now {points(p.byIndex.stop)}, or when the line or MACD turns. The stop above is the second line of defence.</> : <>Closes when {p.byIndex.name} is at {points(p.byIndex.stop)} (stop-loss{p.byIndex.moves && ', moves along with the price'}) or {points(p.byIndex.target)} (target). The prices in the bar are the second line of defence.</>}</small>}
            </li>
          );
        })}
      </Around>
      {filled.length > 0 && <small>Results are after about <Money paise={sum((p) => p.charges)} /> of charges{filled.length > 1 && ' in all'}.</small>}
      {state.replay && <Playing replay={state.replay} />}
    </section>
  );
}

/** O22. The box is small, so the whole text is one tap away. The journal row has it in full. */
function TimeMachine({ r }: { r: NonNullable<AppState['open'][number]['replay']> }) {
  if (r.state !== 'DONE') return <small>{r.text}</small>;
  return (
    <details className="machine">
      <summary>Time machine: {r.head}</summary>
      <small>{r.text} {r.head} {r.after}</small>
    </details>
  );
}

/** An index price has no rupee sign. */
const points = (paise: number): string => formatRupees(paise).replace('₹', '');
const signOf = (net: number): string => (net > 0 ? 'won' : net < 0 ? 'lost' : '');

/** How many trades stand beside the session result on a wide screen. The rest fill rows of four under it, each row in the middle. */
const besideOf = (n: number): number => (n === 1 ? 0 : n < 4 ? 2 : 4);

/** Where a trade stands in the bowl: in eighths of the width on a wide screen, in sixths on a tablet. A phone has one column and ignores this. */
function placeOf(i: number, n: number): CSSProperties {
  const middle = (at: number, count: number, perRow: number, row: number): [number, number] => {
    const line = Math.floor(at / perRow);
    return [perRow - Math.min(perRow, count - line * perRow) + 1 + (at % perRow) * 2, row + line];
  };
  const beside = besideOf(n);
  const [col, row] = i < beside ? [i % 2 === 0 ? 1 : 7, Math.floor(i / 2) + 1] : middle(i - beside, n - beside, 4, 3);
  const [tabletCol, tabletRow] = middle(i, n, 3, 2);
  return { '--col': col, '--row': row, '--rows': i < beside && beside === 2 ? 2 : 1, '--tablet-col': tabletCol, '--tablet-row': tabletRow } as CSSProperties;
}

/** The fewer trades in the last row, the rounder the bowl can be without cutting into one. */
const ROUND = ['90px / 110px', '46% / 230px', '30% / 220px', '20% / 190px', '90px / 110px'] as const;
const roundOf = (count: number, perRow: number): string => ROUND[count === 0 ? 0 : count % perRow === 0 ? 4 : count % perRow]!;

/** The owner's drawing: one curved shape around the session result, with the trades left of it, right of it and below it. */
function Around({ state, n, children }: { state: AppState; n: number; children: ReactNode }) {
  const [x, y] = roundOf(n - besideOf(n), 4).split(' / ');
  const [tabletX, tabletY] = roundOf(n, 3).split(' / ');
  return (
    <div className="around" style={{ '--x': x, '--y': y, '--tablet-x': tabletX, '--tablet-y': tabletY } as CSSProperties}>
      <svg className="defs" aria-hidden="true">
        <linearGradient id="stop-to-target" gradientUnits="userSpaceOnUse" x1="0" x2="200"><stop className="from" /><stop className="mid" offset="0.4" /><stop className="mid" offset="0.6" /><stop className="to" offset="1" /></linearGradient>
      </svg>
      <Session state={state} />
      <ul className="trades">{children}</ul>
    </div>
  );
}

/** The closed trades of the day, in the same style, marked CLOSED. Below the open ones, or around the session result when none is open. */
function ClosedTrades({ state }: { state: AppState }) {
  const { closed, open, replay } = state;
  if (closed.length === 0) return null;
  const boxes = closed.toSorted((a, b) => b.net - a.net).map((p, i) => (
    <li key={p.id} className={`done ${signOf(p.net)}`} style={placeOf(i, closed.length)}>
      <div><strong>{p.symbol}</strong>{p.set && <span className="tag quiet">{p.set}</span>}<span className="tag exit">Closed</span></div>
      <div className="big"><Money paise={p.net} signed /></div>
      <small>{p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} />, out at <Money paise={p.exit} /></small>
      <small>{replay ? shortTime(p.closedAt) : istTime(p.closedAt)}, because {EXIT_WORDS[p.why] ?? p.why}{p.note && `: ${p.note}`}</small>
    </li>
  ));
  return (
    <section className="live" id="closed-trades" aria-label="Closed trades">
      <header>
        <h2>{closed.length === 1 ? '1 closed trade' : `${closed.length} closed trades`}</h2>
        <span className="note">{closed.length > 1 && 'Together '}<Money paise={closed.reduce((n, p) => n + p.net, 0)} signed /> after charges{closed.length > 1 && ', highest first'}</span>
      </header>
      {open.length > 0 ? <ul className="trades">{boxes}</ul> : <Around state={state} n={closed.length}>{boxes}</Around>}
    </section>
  );
}

/** Where the last price is between the stop and the target. The words carry the same facts as the picture. */
function Range({ p }: { p: AppState['open'][number] }) {
  const now = <span>Now{p.last === null ? <b>no price yet</b> : <Money paise={p.last} />}</span>;
  // Without a target there is no far end to draw towards (D105).
  if (p.target === null) return <div className="range"><div className="ends flat"><span>Stop<Money paise={p.stop} /></span>{now}<span>Target<b>none</b></span></div></div>;
  // t runs from 0 at the stop to 1 at the target, along the curve M6 32 Q100 -20 194 32.
  const t = p.last === null ? null : Math.max(0, Math.min(1, (p.last - p.stop) / (p.target - p.stop)));
  return (
    <div className="range">
      <svg viewBox="0 0 200 38" aria-hidden="true">
        <path d="M6 32Q100-20 194 32" />
        {t !== null && <circle cx={6 + 188 * t} cy={32 - 104 * t * (1 - t)} r="5" />}
      </svg>
      <div className="ends"><span>Stop<Money paise={p.stop} /></span>{now}<span>Target<Money paise={p.target} /></span></div>
    </div>
  );
}

/** PAPER or LIVE with nothing open. A banner above already speaks when something needs the owner. */
function Quiet({ state }: { state: AppState }) {
  if (state.watchlist === 0) {
    return (
      <Card title="Your watchlist is empty">
        <p>Nothing can trade until you pick at least one index or stock.</p>
        <a className="button main" href="#settings">Choose what to watch</a>
      </Card>
    );
  }
  if (state.conditions.some((c) => ['KILL_ON', 'DAY_LOSS', 'WEEK_LOSS', 'TOTAL_LOSS', 'NEEDS_LOGIN', 'DAY_UNKNOWN', 'MARKET_CLOSED', 'FEED_PROBLEM', 'DATA_STALE', 'LIVE_BLOCKED', 'NOT_COMPARED', 'MISMATCH', 'ACCOUNT_REFUSED'].includes(c.id))) return null;
  const names = state.watching.map((w) => w.name);
  const some = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  const used = state.limits.trades >= state.limits.maxTrades;
  return (
    <Card title={used ? 'Done for today' : 'No trade is open'}>
      <p>{used ? 'All trades allowed for today are used. New trades can start on the next trading day.' : names.length === 0 ? 'Getting ready. Prices and candles are loading.' : `Watching ${some}. ${nextLook(state.now)}`}</p>
    </Card>
  );
}
function nextLook(now: number): string {
  const since = istMsOfDay(now) - SESSION_OPEN * MINUTE;
  const next = now + CANDLE_MS - (since % CANDLE_MS);
  return isSessionOpen(now) && isSessionOpen(next - 1) ? `The next candle closes at ${istTime(next)}.` : '';
}

function ReplayCard({ state, replay }: { state: AppState; replay: NonNullable<AppState['replay']> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const play = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/mode', 'POST', { mode: 'REPLAY' });
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(false);
  };
  const button = (name: string, main: boolean): ReactNode => <button className={main ? 'main' : ''} disabled={busy} onClick={() => void play()}>{name}</button>;
  const failed = problem && <p className="problem" role="alert">{problem}</p>;
  if (replay.running) {
    return <Card title="Playing the sample days"><Playing replay={replay} /></Card>;
  }
  // The banner above says how to turn it off. Playing now would skip every signal.
  if (state.kill.on && replay.index < replay.total) return null;
  if (replay.index >= replay.total) {
    const net = state.closed.reduce((sum, p) => sum + p.net, 0);
    return (
      <Card title="Sample days finished">
        <p>{state.closed.length} trades, <Money paise={net} signed /> after charges, on made-up prices. Next, try the rules on live prices with virtual money.</p>
        <a className="button main" href="#connect">Set up PAPER</a>
        {!state.kill.on && button('Play the sample days again', false)}
        <small>{replay.index} of {replay.total} candles</small>
        {failed}
      </Card>
    );
  }
  return (
    <Card title="See how it works">
      <p>Watch the rules trade three made-up days. It takes under a minute, and no account is needed.</p>
      {button('Play the 3 sample days', true)}
      {failed}
    </Card>
  );
}
function Playing({ replay }: { replay: NonNullable<AppState['replay']> }) {
  return (
    <div className="replay">
      <progress max={replay.total} value={replay.index} aria-label="Sample candles played" />
      <small>{replay.day && `${dayWords(replay.day)}, `}{replay.index} of {replay.total} candles</small>
    </div>
  );
}
