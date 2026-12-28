import { useEffect, useState } from 'react';
import { GATE_NAMES } from '../../../core/gates.ts';
import { dayWords, shortTime } from '../../../core/time.ts';
import type { JournalPage, JournalRow } from '../../../server/api-types.ts';
import { useApi } from '../api.ts';
import { Card, Empty, Failed, Icon, Loading, Money, type IconName } from '../ui.tsx';

const KINDS: Record<JournalRow['kind'], [string, IconName]> = {
  TAKEN: ['Taken', 'check'],
  SKIPPED: ['Skipped', 'cross'],
  NOT_FILLED: ['Not filled', 'cross'],
  EXITED: ['Closed', 'check'],
  SYSTEM: ['System', 'info'],
};

const SHOW = [['', 'All'], ['trades', 'Trades'], ['skipped', 'Skipped']] as const;
/** Enough for a busy day. Older rows are one tap away. */
const PAGE = 40;

export function Journal({ version, mode }: { version: number; mode: string }) {
  const [day, setDay] = useState('');
  const [instrument, setInstrument] = useState('');
  const [show, setShow] = useState<(typeof SHOW)[number][0]>('');
  const [count, setCount] = useState(PAGE);
  const filtered = day !== '' || instrument !== '' || show !== '';
  const query = new URLSearchParams({ ...(show && { show }), ...(day && { day }), ...(instrument && { instrument }) }).toString();
  const { data, error, loading, reload } = useApi<JournalPage>(`/api/journal?${query}`);
  useEffect(() => {
    reload();
  }, [version, mode, reload]);

  return (
    <>
      <h1>Journal</h1>
      <p className="caption">Every decision, taken or skipped, with its reason.{data && ` ${data.label}.`}</p>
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
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="the journal" />}
      {data?.rows.length === 0 && (
        <Card>
          <Empty title={filtered ? 'No rows for this filter' : 'No rows yet'} action={filtered ? <button onClick={() => { setDay(''); setInstrument(''); setShow(''); }}>Show all rows</button> : <a className="button" href="#today">Open Today</a>}>{filtered ? 'Nothing in the journal matches.' : 'The first signal, taken or skipped, writes the first row.'}</Empty>
        </Card>
      )}
      {data?.summaries[0] && !instrument && (
        <Card title={`${dayWords(data.summaries[0].day)} in short`} note={data.summaries[0].ai ? <span className="ai">AI-written</span> : null}>
          {data.summaries[0].ai && <p>{data.summaries[0].ai}</p>}
          <p className={data.summaries[0].ai ? 'plain' : ''}>{data.summaries[0].plain}</p>
        </Card>
      )}
      <ul className="journal">
        {data?.rows.slice(0, count).map((r) => <Row key={r.id} r={r} />)}
      </ul>
      {data && data.rows.length > count && <button onClick={() => setCount(count + PAGE)}>Show {Math.min(PAGE, data.rows.length - count)} older rows</button>}
      {data && data.rows.length > 0 && <a className="button" href={`/api/journal.csv?${query}`} download>Download these {data.rows.length} rows as CSV</a>}
    </>
  );
}

const fixed = (v: number | null) => (v === null ? 'none' : v.toFixed(2));

function Row({ r }: { r: JournalRow }) {
  const [word, icon] = KINDS[r.kind];
  const i = r.indicators;
  return (
    <li className={`card ${r.kind.toLowerCase()}`}>
      <div className="line">
        <strong><Icon name={icon} size={16} />{word}{r.symbol || r.underlying ? ` · ${r.symbol ?? r.underlying}` : ''}</strong>
        <time>{shortTime(r.ts)}</time>
      </div>
      {r.aiText && <p>{r.aiText} <span className="ai">AI-written</span></p>}
      <p className={r.aiText ? 'plain' : ''}>{r.reason}</p>
      {r.net !== null && <p className="line"><span>Net of charges</span><Money paise={r.net} signed /></p>}
      {(i || r.gates) && (
        <details>
          <summary>Numbers and gates</summary>
          {i && (
            <p className="num">
              Fast EMA {fixed(i.emaFast)}, slow EMA {fixed(i.emaSlow)}, RSI {fixed(i.rsi)}, ADX {fixed(i.adx)}
              {i.vwap !== null && `, VWAP ${fixed(i.vwap)}`}, close {fixed(i.close / 100)}
            </p>
          )}
          {r.gates && (
            <ul className="gates">
              {r.gates.map((g) => (
                <li key={g.id}><Icon name={g.pass ? 'check' : 'cross'} size={14} /><span>{g.id} {GATE_NAMES[g.id]}: {g.pass ? 'pass' : 'fail'}. {g.detail}</span></li>
              ))}
            </ul>
          )}
        </details>
      )}
    </li>
  );
}
