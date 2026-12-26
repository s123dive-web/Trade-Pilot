import { useState } from 'react';
import { istDate, istDateTime, istTime } from '../../../core/time.ts';
import { EXIT_WORDS } from '../../../core/reasons.ts';
import type { AgentState, AppState } from '../../../server/api-types.ts';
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
  const { numbers: n, replay } = state;
  return (
    <>
      <h1 className="hidden">Today</h1>
      <dl className="tiles">
        <div><dt>{state.mode === 'REPLAY' ? 'Virtual balance' : state.mode === 'PAPER' ? 'Paper balance' : 'Balance'}</dt><dd><Money paise={n.balance} /></dd></div>
        <div><dt>Trades</dt><dd className="num">{n.trades}</dd></div>
        <div><dt>Wins</dt><dd className="num">{n.wins}</dd></div>
        <div><dt>Losses</dt><dd className="num">{n.losses}</dd></div>
      </dl>
      <p className="caption">{state.period}. Balance counts closed trades only, after charges.</p>
      {replay && <ReplayControl replay={replay} />}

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

      <Card title={state.chart ? `${state.chart.symbol}, 15 minutes` : 'Chart'} note={state.chart && state.chart.candles.length > 0 ? `Last ${istDateTime(state.chart.candles.at(-1)!.ts)}` : null}>
        {state.chart && state.chart.candles.length > 0 ? (
          <CandleChart data={state.chart} />
        ) : (
          <Empty title="No candles yet">{replay ? 'Play the sample days to fill the chart.' : 'The chart fills when a watched instrument has prices.'}</Empty>
        )}
      </Card>

      <Card title="Trade log" note={state.period}>
        {state.open.length + state.closed.length === 0 && <Empty title="No trades">Every signal, taken or skipped, is in the Journal with its reason.</Empty>}
        <ul className="trades">
          {state.open.map((p) => (
            <li key={p.id} className="open">
              <div><strong>{p.symbol}</strong><span>{p.state === 'ENTRY_PENDING' ? 'Order sent' : p.state === 'EXITING' ? 'Closing' : 'Open'}</span></div>
              <div><span>{p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} /></span><Money paise={p.net} signed /></div>
              <small>Net if closed now, after about <Money paise={p.charges} /> charges. Stop <Money paise={p.stop} />, target <Money paise={p.target} />.</small>
            </li>
          ))}
          {state.closed.map((p) => (
            <li key={p.id}>
              <div><strong>{p.symbol}</strong><span>{istDateTime(p.openedAt)} to {istTime(p.closedAt)}</span></div>
              <div><span>{p.side === 'BUY' ? 'Bought' : 'Sold'} {p.qty} at <Money paise={p.entry} />, out at <Money paise={p.exit} /></span><Money paise={p.net} signed /></div>
              <small>Closed because {EXIT_WORDS[p.why] ?? p.why}. Net of charges.</small>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Agents">
        <ul className="agents">
          {state.agents.map((a) => (
            <li key={a.id} className={a.state}>
              <div><strong>{a.name}</strong><span className="state"><Icon name={WORDS[a.state][1]} size={14} />{WORDS[a.state][0]}</span></div>
              <p>{a.text}</p>
              <small>{a.job}</small>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Activity">
        {state.feed.length === 0 && <Empty title="Nothing yet">Every step of every agent shows up here.</Empty>}
        <ol className="feed">
          {state.feed.map((e, i) => {
            const day = istDate(e.ts);
            const newDay = i === 0 || istDate(state.feed[i - 1]!.ts) !== day;
            return (
              <li key={e.id}>
                {newDay && <h3>{day}</h3>}
                <time>{istTime(e.ts)}</time>
                <span>{e.text}</span>
              </li>
            );
          })}
        </ol>
      </Card>
    </>
  );
}

function ReplayControl({ replay }: { replay: NonNullable<AppState['replay']> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const done = replay.index >= replay.total;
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
  return (
    <div className="replay">
      <button className="main" disabled={busy || replay.running} onClick={() => void play()}>
        {replay.running ? `Playing ${replay.day ?? ''}` : done ? 'Play the sample days again' : 'Play the 3 sample days'}
      </button>
      <progress max={replay.total} value={replay.index} aria-label="Sample candles played" />
      <small>{replay.index} of {replay.total} candles</small>
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  );
}
