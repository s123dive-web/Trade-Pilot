import { useEffect, useState, type ReactNode } from 'react';
import { CANDLE_MS, dayWords, isSessionOpen, istDate, istMsOfDay, istTime, MINUTE, SESSION_OPEN, shortTime } from '../../../core/time.ts';
import { EXIT_WORDS } from '../../../core/reasons.ts';
import type { AgentState, AppState, ChartData } from '../../../server/api-types.ts';
import { api } from '../api.ts';
import { CandleChart } from '../chart.tsx';
import { Card, Empty, Icon, Money, type IconName } from '../ui.tsx';

const FLOW = [
  ['SCANNER', 'Scan'],
  ['RISK', 'Check'],
  ['SIZER', 'Size'],
  ['EXECUTOR', 'Execute'],
  ['LOGGER', 'Log'],
] as const;
const WORDS: Record<AgentState, [string, IconName]> = { idle: ['Idle', 'dash'], ok: ['OK', 'check'], blocked: ['Blocked', 'cross'], working: ['Working', 'up'], off: ['Off', 'dash'] };

export function Today({ state }: { state: AppState }) {
  const { numbers: n, replay, limits, charts } = state;
  const phone = usePhone();
  return (
    <div className="today">
      <h1 className="hidden">Today</h1>
      <div className="column">
        <Now state={state} />
        <div>
          <dl className="tiles">
            <div><dt>{state.mode === 'REPLAY' ? 'Virtual balance' : state.mode === 'PAPER' ? 'Paper balance' : 'Your LIVE capital plus results'}</dt><dd><Money paise={n.balance} /></dd></div>
            <div><dt>Trades</dt><dd className="num">{n.trades}</dd></div>
            <div><dt>Wins</dt><dd className="num">{n.wins}</dd></div>
            <div><dt>Losses</dt><dd className="num">{n.losses}</dd></div>
          </dl>
          <p className="caption">{state.period}. Balance, wins and losses count closed trades only, after charges.{state.mode === 'LIVE' && ' This is not your Zerodha balance.'}</p>
        </div>
        {!replay && <DayLimits limits={limits} />}
        {charts.length === 0 && state.stockCharts.length === 0 && (
          <Card title="Chart">
            <Empty title="No candles yet">{replay ? 'Play the sample days to fill the chart.' : 'The chart fills when a watched instrument has prices.'}</Empty>
          </Card>
        )}
        {phone ? <PickedChart charts={[...charts, ...state.stockCharts.filter((c) => !charts.some((x) => x.symbol === c.symbol))]} now={state.now} what="Chart to show" memory="tradepilot-chart" /> : charts.map((c) => (
          <Card key={c.symbol} title={`${c.symbol}, 15 minutes`} note={c.candles.length > 0 ? `Last candle ${shortTime(c.candles.at(-1)!.ts)}` : null}>
            {c.candles.length > 0 ? (
              // One of several charts is smaller, unless it is the one in a trade.
              <CandleChart data={c} small={charts.length > 1 && c.levels === null} />
            ) : (
              <NoCandles now={state.now} />
            )}
          </Card>
        ))}
        {!phone && <PickedChart charts={state.stockCharts} now={state.now} what="Stock to show" memory="tradepilot-stock" />}
      </div>

      <div className="column">
        <Card title="Closed trades" note={state.period}>
          {state.closed.length === 0 && <Empty title="None yet">Every signal, taken or skipped, is in the <a href="#journal">Journal</a> with its reason.</Empty>}
          <ul className="trades">
            {state.closed.map((p) => (
              <li key={p.id}>
                <div><strong>{p.symbol}</strong><span>{shortTime(p.openedAt)} to {istTime(p.closedAt)}</span></div>
                <div><span>{p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} />, out at <Money paise={p.exit} /></span><Money paise={p.net} signed /></div>
                <small>Closed because {EXIT_WORDS[p.why] ?? p.why}. Net of charges.</small>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Activity">
          {state.feed.length === 0 && <Empty title="Nothing yet">Every step of every agent shows up here.</Empty>}
          <ol className="feed scroll" tabIndex={0} aria-label="Activity, newest first">
            {state.feed.map((e, i) => {
              const day = istDate(e.ts);
              const newDay = i === 0 || istDate(state.feed[i - 1]!.ts) !== day;
              return (
                <li key={e.id}>
                  {newDay && <h3>{dayWords(day)}</h3>}
                  <time>{istTime(e.ts)}</time>
                  <span>{e.text}</span>
                </li>
              );
            })}
          </ol>
        </Card>

        {state.watching.length > 0 && (
          <Card title="Watching" note="After the last finished candle">
            <ul className="watching scroll" tabIndex={0} aria-label="Watching">
              {state.watching.map((w) => (
                <li key={w.name}>
                  <div><strong>{w.name}</strong>{w.close !== null && <span><Money paise={w.close} /> at {istTime(w.ts! + CANDLE_MS)}</span>}</div>
                  <small>{w.text}.</small>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card title="Agents">
          <ol className="flow" aria-label="Flow of the last signal">
            {FLOW.map(([id, word]) => {
              const a = state.agents.find((x) => x.id === id)!;
              return (
                <li key={id} className={a.state}>
                  <Icon name={WORDS[a.state][1]} size={16} />
                  <span>{word}</span>
                  <small>{WORDS[a.state][0]}</small>
                </li>
              );
            })}
          </ol>
          <AgentSteps folded={phone}>
            <ul className="agents">
              {state.agents.map((a) => (
                <li key={a.id} className={a.state}>
                  <div><strong>{a.name}</strong><span className="state"><Icon name={WORDS[a.state][1]} size={14} />{WORDS[a.state][0]}</span></div>
                  <p>{a.text}</p>
                </li>
              ))}
            </ul>
          </AgentSteps>
          <details>
            <summary>What each agent does</summary>
            <dl className="jobs">
              {state.agents.map((a) => <div key={a.id}><dt>{a.name}</dt><dd>{a.job}</dd></div>)}
            </dl>
          </details>
        </Card>
      </div>
    </div>
  );
}

function AgentSteps({ folded, children }: { folded: boolean; children: ReactNode }) {
  return folded ? <details><summary>The last step of each agent</summary>{children}</details> : children;
}

function NoCandles({ now }: { now: number }) {
  return <Empty title="No candles yet">{istMsOfDay(now) < (SESSION_OPEN + 15) * MINUTE ? 'The first candle of the day closes at 09:30.' : 'Candles show here as soon as they load.'}</Empty>;
}

const PHONE = '(max-width: 699px)';
function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const look = () => setPhone(query.matches);
    query.addEventListener('change', look);
    return () => query.removeEventListener('change', look);
  }, []);
  return phone;
}

/** One chart at a time, picked by the owner: every chart on a phone, the watched stocks elsewhere. This browser remembers the choice. */
function PickedChart({ charts, now, what, memory }: { charts: ChartData[]; now: number; what: string; memory: string }) {
  const [picked, setPicked] = useState(() => localStorage.getItem(memory));
  // Until the owner picks one, or when the picked one is gone, the first one shows. A trade comes first.
  const c = charts.find((x) => x.symbol === picked) ?? charts[0];
  if (!c) return null;
  const pick = (symbol: string) => {
    setPicked(symbol);
    localStorage.setItem(memory, symbol);
  };
  return (
    <Card title={`${c.symbol}, 15 minutes`} note={c.candles.length > 0 ? `Last candle ${shortTime(c.candles.at(-1)!.ts)}` : null}>
      {charts.length > 1 && (
        <label>
          {what}
          <select value={c.symbol} onChange={(e) => pick(e.target.value)}>
            {charts.map((x) => <option key={x.symbol} value={x.symbol}>{x.symbol}{x.levels && ' (in a trade)'}</option>)}
          </select>
        </label>
      )}
      {c.candles.length > 0 ? <CandleChart data={c} small={c.levels === null} /> : <div className="chart small"><NoCandles now={now} /></div>}
    </Card>
  );
}

/** The one thing to know right now, and the one thing to do. */
function Now({ state }: { state: AppState }) {
  const { replay, open } = state;
  if (open.length === 0) return replay ? <ReplayCard state={state} replay={replay} /> : <Quiet state={state} />;
  return (
    <Card title={open.length === 1 ? 'In a trade' : `In ${open.length} trades`} note="Net if closed now">
      <ul className="trades">
        {open.map((p) => (
          <li key={p.id} className="open">
            <div className="big"><strong>{p.symbol}</strong>{p.state === 'ENTRY_PENDING' ? <span>No result yet</span> : <Money paise={p.net} signed />}</div>
            <div>
              <span>{p.state === 'ENTRY_PENDING' ? `Order sent to ${p.side === 'BUY' ? 'buy' : 'sell'}` : p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} /></span>
              <span>{p.state === 'ENTRY_PENDING' ? 'Waiting' : p.state === 'EXITING' ? 'Closing' : 'Open'}</span>
            </div>
            <Range p={p} />
            {p.state !== 'ENTRY_PENDING' && <small>After about <Money paise={p.charges} /> charges.</small>}
          </li>
        ))}
      </ul>
      {replay && <Playing replay={replay} />}
    </Card>
  );
}

/** Where the last price is between the stop and the target. The words carry the same facts as the picture. */
function Range({ p }: { p: AppState['open'][number] }) {
  const at = p.last === null ? null : Math.max(0, Math.min(100, ((p.last - p.stop) / (p.target - p.stop)) * 100));
  return (
    <div className="range">
      <div className="track" aria-hidden="true">{at !== null && <i style={{ left: `${at}%` }} />}</div>
      <div className="ends"><span>Stop<Money paise={p.stop} /></span><span>Now{p.last === null ? <b>no price yet</b> : <Money paise={p.last} />}</span><span>Target<Money paise={p.target} /></span></div>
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
  if (state.conditions.some((c) => ['KILL_ON', 'DAY_LOSS', 'WEEK_LOSS', 'TOTAL_LOSS', 'NEEDS_LOGIN', 'DAY_UNKNOWN', 'MARKET_CLOSED', 'FEED_PROBLEM', 'DATA_STALE', 'LIVE_BLOCKED', 'NOT_COMPARED', 'MISMATCH'].includes(c.id))) return null;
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

function DayLimits({ limits: l }: { limits: AppState['limits'] }) {
  const used = l.floor < 0 ? Math.max(0, Math.min(100, (l.net / l.floor) * 100)) : 0;
  return (
    <Card title="Limits today">
      <dl className="figures">
        <div><dt>Result so far, open trades included</dt><dd><Money paise={l.net} signed /></dd></div>
        <div><dt>Everything closes at</dt><dd><Money paise={l.floor} signed /></dd></div>
        <div><dt>Trades used</dt><dd>{l.trades} of {l.maxTrades}</dd></div>
      </dl>
      <progress className="loss" max={100} value={used} aria-label="Daily loss limit used" />
      <small>{used.toFixed(0)}% of the daily loss limit used</small>
    </Card>
  );
}
