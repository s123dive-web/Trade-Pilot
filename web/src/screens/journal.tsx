import { useEffect, useState } from 'react';
import { GATE_NAMES } from '../../../core/gates.ts';
import { dayWords, istTime } from '../../../core/time.ts';
import type { GateId, JournalPage, JournalRow, Replay } from '../../../server/api-types.ts';
import { useApi } from '../api.ts';
import { Card, Empty, Failed, Icon, Loading, Money, type IconName } from '../ui.tsx';

const KINDS: Record<JournalRow['kind'], [string, IconName]> = {
  TAKEN: ['Taken', 'check'],
  SKIPPED: ['Skipped', 'cross'],
  NOT_FILLED: ['Not filled', 'cross'],
  EXITED: ['Closed', 'end'],
  SYSTEM: ['System', 'info'],
};
/** What stopped a signal when it was not one of the gates. */
const OTHER_STOPS: Record<string, string> = { PAUSE: 'Midday pause', RESULTS: 'Results day', SIZE: 'Trade size', CONTRACT: 'No fitting contract', ORDER: 'Order not filled' };
const stopName = (code: string): string => (code in GATE_NAMES ? `${code} ${GATE_NAMES[code as GateId]}` : OTHER_STOPS[code] ?? code);

const SHOW = [['', 'All'], ['trades', 'Trades'], ['skipped', 'Skipped']] as const;
/** Enough for a busy day. Older rows are one tap away. */
const PAGE = 40;

const byDay = (rows: JournalRow[]): [string, JournalRow[]][] => [...Map.groupBy(rows, (r) => r.day)];
const count = (rows: JournalRow[], ...kinds: JournalRow['kind'][]): number => rows.filter((r) => kinds.includes(r.kind)).length;
const netOf = (rows: JournalRow[]): number | null => {
  const closed = rows.filter((r) => r.net !== null);
  return closed.length === 0 ? null : closed.reduce((sum, r) => sum + r.net!, 0);
};

export function Journal({ version, mode }: { version: number; mode: string }) {
  const [day, setDay] = useState('');
  const [instrument, setInstrument] = useState('');
  const [show, setShow] = useState<(typeof SHOW)[number][0]>('');
  const [limit, setLimit] = useState(PAGE);
  const filtered = day !== '' || instrument !== '' || show !== '';
  const query = new URLSearchParams({ ...(show && { show }), ...(day && { day }), ...(instrument && { instrument }) }).toString();
  const { data, error, loading, reload } = useApi<JournalPage>(`/api/journal?${query}`);
  useEffect(() => {
    reload();
  }, [version, mode, reload]);
  const rows = data?.rows ?? [];

  return (
    <div className="book">
      <header>
        <h1>Journal</h1>
        <p className="caption">Every decision, taken or skipped, with its reason.{data && ` ${data.label}.`}</p>
      </header>
      <aside>
        <section className="card find">
          <div className="tabs" role="group" aria-label="Show">
            {SHOW.map(([id, word]) => <button key={word} aria-pressed={id === show} onClick={() => setShow(id)}>{word}</button>)}
          </div>
          <div className="filters">
            <label>
              Day
              <select value={day} onChange={(e) => setDay(e.target.value)}>
                <option value="">All days</option>
                {data?.days.map((d) => <option key={d} value={d}>{dayWords(d)}</option>)}
              </select>
            </label>
            <label>
              Instrument
              <select value={instrument} onChange={(e) => setInstrument(e.target.value)}>
                <option value="">All</option>
                {data?.underlyings.map((u) => <option key={u}>{u}</option>)}
              </select>
            </label>
          </div>
        </section>
        <Stops rows={rows} />
        {rows.length > 0 && <a className="button csv" href={`/api/journal.csv?${query}`} download>Download these {rows.length} rows as CSV</a>}
      </aside>
      <div className="days">
        {error && <Failed error={error} retry={reload} />}
        {loading && <Loading what="the journal" />}
        {data?.rows.length === 0 && (
          <Card>
            <Empty title={filtered ? 'No rows for this filter' : 'No rows yet'} action={filtered ? <button onClick={() => { setDay(''); setInstrument(''); setShow(''); }}>Show all rows</button> : <a className="button" href="#today">Open Today</a>}>{filtered ? 'Nothing in the journal matches.' : 'The first signal, taken or skipped, writes the first row.'}</Empty>
          </Card>
        )}
        {byDay(rows.slice(0, limit)).map(([d, shown]) => (
          <Day key={d} day={d} shown={shown} all={rows.filter((r) => r.day === d)} replays={data!.replays} summary={instrument || show ? undefined : data?.summaries.find((s) => s.day === d)} />
        ))}
        {rows.length > limit && <button onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} older rows</button>}
      </div>
    </div>
  );
}

/** Which check stopped how many signals, for the rows on the page. */
function Stops({ rows }: { rows: JournalRow[] }) {
  const stopped = rows.filter((r) => (r.kind === 'SKIPPED' || r.kind === 'NOT_FILLED') && r.code !== null);
  if (stopped.length === 0) return null;
  const list = [...Map.groupBy(stopped, (r) => r.code!)].map(([code, all]) => [code, all.length] as const).sort((a, b) => b[1] - a[1]);
  return (
    <Card title="What stopped signals" className="stops">
      <ul>
        {list.map(([code, n]) => <li key={code}><span>{stopName(code)}</span><b className="num">{n}</b><i style={{ width: `${(n / list[0]![1]) * 100}%` }} /></li>)}
      </ul>
    </Card>
  );
}

function Day({ day, shown, all, replays, summary }: { day: string; shown: JournalRow[]; all: JournalRow[]; replays: JournalPage['replays']; summary: JournalPage['summaries'][number] | undefined }) {
  const net = netOf(all);
  const facts = [[count(all, 'TAKEN'), 'taken'], [count(all, 'SKIPPED', 'NOT_FILLED'), 'skipped'], [count(all, 'EXITED'), 'closed']] as const;
  return (
    <section className="day">
      <header>
        <h2>{dayWords(day)}</h2>
        {net !== null && <span className="net"><small>Net of charges</small><Money paise={net} signed /></span>}
        <p className="caption">{facts.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(', ')}</p>
      </header>
      {summary && (
        <div className="short">
          {summary.ai && <p>{summary.ai} <span className="ai">AI-written</span></p>}
          <p className={summary.ai ? 'plain' : ''}>{summary.plain}</p>
        </div>
      )}
      <ul className="journal">
        {shown.map((r) => <Row key={r.id} r={r} replay={r.kind === 'TAKEN' && r.positionId ? replays[r.positionId] : undefined} />)}
      </ul>
    </section>
  );
}

const fixed = (v: number | null) => (v === null ? 'none' : v.toFixed(2));

function Row({ r, replay }: { r: JournalRow; replay: Replay | undefined }) {
  const [word, icon] = KINDS[r.kind];
  const i = r.indicators;
  const name = r.symbol ?? r.underlying;
  const figures = (r.kind === 'EXITED' ? [['Entry', r.entry], ['Exit', r.exit], ['Charges', r.charges]] : [['Entry', r.entry], ['Stop', r.stop], ['Target', r.target]]) as [string, number | null][];
  const known = figures.filter(([, v]) => v !== null);
  return (
    <li className={r.kind.toLowerCase()}>
      <time>{istTime(r.ts)}</time>
      <i className="node"><Icon name={icon} size={14} /></i>
      <div className="entry">
        <div className="head">
          <strong>{name ?? word}</strong>
          {name && <span className="tag">{word}</span>}
          {r.signal && r.kind !== 'EXITED' && <span className="tag quiet">{r.signal}</span>}
          {r.net !== null && <Money paise={r.net} signed />}
        </div>
        {r.aiText && <p className="why">{r.aiText} <span className="ai">AI-written</span></p>}
        <p className={r.aiText ? 'plain' : 'why'}>{r.reason}</p>
        {replay && <p className="plain">{replay.state === 'DONE' ? <><strong>Time machine:</strong> {replay.text} <strong>{replay.head}</strong> {replay.after}</> : replay.text}</p>}
        {r.gates && (
          <details>
            <summary>
              <span className="sr">What each check said: </span>
              {r.gates.map((g) => <span key={g.id} className={`gate ${g.pass ? 'pass' : 'fail'}`}><Icon name={g.pass ? 'check' : 'cross'} size={11} />{g.id}</span>)}
            </summary>
            <ul className="gates">
              {r.gates.map((g) => (
                <li key={g.id}><Icon name={g.pass ? 'check' : 'cross'} size={14} /><span>{g.id} {GATE_NAMES[g.id]}: {g.pass ? 'pass' : 'fail'}. {g.detail}</span></li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {(known.length > 0 || i) && (
        <div className="figs">
          {known.length > 0 && <dl>{known.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><Money paise={v!} /></dd></div>)}</dl>}
          {i && (
            <dl className="small">
              {([['Fast EMA', i.emaFast], ['Slow EMA', i.emaSlow], ['RSI', i.rsi], ['ADX', i.adx], ['VWAP', i.vwap], ['Close', i.close / 100]] as const).filter(([k, v]) => k !== 'VWAP' || v !== null).map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num">{fixed(v)}</dd></div>)}
            </dl>
          )}
        </div>
      )}
    </li>
  );
}
