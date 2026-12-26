import { useEffect, useState } from 'react';
import { GATE_NAMES } from '../../../core/gates.ts';
import { istDateTime } from '../../../core/time.ts';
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

export function Journal({ version, mode }: { version: number; mode: string }) {
  const [day, setDay] = useState('');
  const [instrument, setInstrument] = useState('');
  const query = new URLSearchParams({ ...(day && { day }), ...(instrument && { instrument }) }).toString();
  const { data, error, loading, reload } = useApi<JournalPage>(`/api/journal?${query}`);
  useEffect(() => {
    reload();
  }, [version, mode, reload]);

  return (
    <>
      <h1>Journal</h1>
      <p className="caption">Every decision, taken or skipped, with its reason. {data?.label}.</p>
      <div className="filters">
        <label>
          Day
          <select value={day} onChange={(e) => setDay(e.target.value)}>
            <option value="">All days</option>
            {data?.days.map((d) => <option key={d}>{d}</option>)}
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
      <a className="button main" href={`/api/journal.csv?${query}`} download>Download CSV</a>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="the journal" />}
      {data?.rows.length === 0 && (
        <Card>
          <Empty title={day || instrument ? 'No rows for this filter' : 'No rows yet'}>{day || instrument ? 'Choose another day or instrument.' : 'The first signal, taken or skipped, writes the first row.'}</Empty>
        </Card>
      )}
      {data?.summaries[0] && !instrument && (
        <Card title={`${data.summaries[0].day} in short`} note={data.summaries[0].ai ? <span className="ai">AI-written</span> : null}>
          {data.summaries[0].ai && <p>{data.summaries[0].ai}</p>}
          <p className={data.summaries[0].ai ? 'plain' : ''}>{data.summaries[0].plain}</p>
        </Card>
      )}
      <ul className="journal">
        {data?.rows.map((r) => <Row key={r.id} r={r} />)}
      </ul>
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
        <time>{istDateTime(r.ts)}</time>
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
