// O16, "Paper on historical data": the last ten market days, played through the PAPER engine with the settings of now.
import { useEffect, useState, type ReactNode } from 'react';
import { formatRupees } from '../../../core/money.ts';
import { EXIT_WORDS } from '../../../core/reasons.ts';
import { LIMITS, SIGNAL, TESTS } from '../../../core/setting-names.ts';
import { dayWords, istTime, shortTime } from '../../../core/time.ts';
import type { HistoryLongPage, HistoryPage, HistoryResult, HistoryRun, HistoryRunId, HistoryUsed } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { Lines } from '../curve.tsx';
import { factorText, FACTOR_SAYS } from '../past.tsx';
import { Banner, Card, Empty, Money } from '../ui.tsx';

const LABEL = 'Simulated on past prices, not real';
const NAMES: Record<HistoryRunId, string> = { default: 'Default', tuned: 'Tuned', both: 'Both together' };
const CLASSES: Record<HistoryRunId, string> = { default: 'default', tuned: 'tuned', both: 'all' };
/** As in the graph above it on this page: the last one is on top. */
const ORDER: HistoryRunId[] = ['tuned', 'default', 'both'];
const KINDS: Record<string, string> = { STOCK: 'Stocks', OPTION: 'Index options' };
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const wonShare = (p?: { trades: number; wins: number }) => (p && p.trades > 0 ? `${((p.wins / p.trades) * 100).toFixed(1)}%` : 'None');
const shortDay = (day: string) => dayWords(day).slice(0, -5);
const months = (days: string[]) => [...new Set(days.map((d) => d.slice(0, 7)))];
const monthName = (month: string) => dayWords(`${month}-01`).slice(2);
const NOW: Record<Exclude<HistoryPage['state'], 'IDLE'>, string> = {
  WAITING: 'Waiting for the market to close. It starts by itself at 15:45, so it never slows down PAPER.',
  SAVING: 'Saving the past prices from Zerodha. The first time takes about 3 minutes.',
  RUNNING: 'Playing the past days. The new result appears here by itself.',
};

export function PastDays() {
  const { data, error, reload } = useApi<HistoryPage | null>('/api/history');
  const [refused, setRefused] = useState<string | null>(null);
  const state = data?.state ?? 'IDLE';
  useEffect(() => {
    if (state === 'IDLE') return;
    const again = setInterval(reload, state === 'WAITING' ? 30_000 : 2_000);
    return () => clearInterval(again);
  }, [state, reload]);
  // The part is off, or the page is still loading: nothing above it depends on it.
  if (!data) return error ? <Banner tone="bad" title="Paper on historical data did not load" action={<button onClick={reload}>Try again</button>}>{error}</Banner> : null;
  const { result } = data;
  const run = () => {
    setRefused(null);
    api('/api/history/run', 'POST').catch((err: Error) => setRefused(err.message)).finally(reload);
  };
  const problem = refused ?? data.problem;
  const button = <button className={result ? '' : 'main'} onClick={run} disabled={state !== 'IDLE'}>{state === 'WAITING' ? 'Waiting' : state !== 'IDLE' ? 'Running' : result ? 'Run again' : 'Run it now'}</button>;
  return (
    <section className="mode past" aria-label="Paper on historical data">
      <header>
        <h2>Paper on historical data</h2>
        <span className="label">{LABEL}</span>
        {result && <small>{dayWords(result.days[0]!)} to {dayWords(result.days.at(-1)!)}, {count(result.days.length, 'market day')}. Run on {shortTime(result.ranAt)}.</small>}
        {result && button}
      </header>
      {state !== 'IDLE' && <Banner tone="info" title={NOW[state]} />}
      {problem && <Banner tone="warn" title={problem} />}
      {result && data.changed && state === 'IDLE' && <Banner tone="warn" title="Your settings have changed since this run">Press Run again to see the past days with the settings of now.</Banner>}
      {result ? <Figures r={result} real={data.real} /> : state === 'IDLE' && (
        <Card>
          {data.loggedIn
            ? <Empty title="No past days played yet" action={button}>This plays the last 10 market days with your PAPER settings. It does not touch your PAPER trades.</Empty>
            : <Empty title="No past prices saved yet" action={<a className="button" href="#connect">Open Connect</a>}>Log in to Zerodha. After 15:45 the app saves the prices of the last 10 market days and plays them by itself.</Empty>}
        </Card>
      )}
    </section>
  );
}

/** The longer run (D89), under the ten days. It is shown as it was made. Without one there is nothing to show. */
export function LongRun() {
  const { data, error, reload } = useApi<HistoryLongPage | null>('/api/history/long');
  const problem = error ?? data?.problem;
  if (problem) return <Banner tone="bad" title="The longer run on historical data did not load" action={<button onClick={reload}>Try again</button>}>{problem}</Banner>;
  if (!data?.result) return null;
  const { result: r, changed } = data;
  return (
    <section className="mode past" aria-label="Longer run on historical data">
      <header>
        <h2>Last 180 days on historical data</h2>
        <span className="label">{LABEL}</span>
        <small>{dayWords(r.days[0]!)} to {dayWords(r.days.at(-1)!)}, {count(r.days.length, 'market day')}. Run once on {shortTime(r.ranAt)}. It does not change by itself.</small>
      </header>
      {changed && <Banner tone="info" title="Your settings have changed since this run">It shows the settings of that day. They are listed under Settings used.</Banner>}
      <Figures r={r} real={[]} long />
    </section>
  );
}

/** Whole rupees, so four columns fit a phone. The sign and the colour both say profit or loss. */
function Rupees({ paise }: { paise: number | null }) {
  if (paise === null) return <>None</>;
  return <span className={`money ${paise > 0 ? 'good' : paise < 0 ? 'bad' : 'flat'}`}>{paise > 0 && '+'}{formatRupees(paise, 0)}</span>;
}

type Row = [name: ReactNode, ...cells: ReactNode[]];
function Table({ name, head, rows }: { name: string; head: string[]; rows: Row[] }) {
  return (
    <table className="values" aria-label={name}>
      <thead><tr><td />{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map(([first, ...cells], i) => <tr key={i}><th scope="row">{first}</th>{cells.map((c, n) => <td key={n}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}

function Figures({ r, real, long = false }: { r: HistoryResult; real: HistoryPage['real']; long?: boolean }) {
  const { runs, days } = r;
  const names = runs.map((x) => NAMES[x.id]);
  const across = (name: ReactNode, cell: (x: HistoryRun) => ReactNode): Row => [name, ...runs.map(cell)];
  const kinds = ['STOCK', 'OPTION'].filter((k) => runs.some((x) => x.kinds.some((p) => p.name === k)));
  const totals = (x: HistoryRun) => {
    let sum = 0;
    return [0, ...x.days.map((d) => (sum += d.net))];
  };
  const byDay = <Table name="Day by day" head={names} rows={runs[0]!.days.map((d, i) => across(shortDay(d.day), (x) => (x.days[i]!.trades === 0 ? 'No trade' : <Rupees paise={x.days[i]!.net} />)))} />;
  return (
    <>
      <div className="column3">
        <Card title="How each did" note={LABEL}>
          <Table name="How each did" head={names} rows={[
            across('Net result', (x) => <Rupees paise={x.net} />),
            across('Charges', (x) => <Rupees paise={-x.charges} />),
            across('Trades', (x) => x.trades),
            across('Won', (x) => x.wins),
            across('Won %', wonShare),
            across('Per trade', (x) => <Rupees paise={x.trades > 0 ? Math.round(x.net / x.trades) : null} />),
            across('Profit factor', (x) => (x.profitFactor === undefined ? 'Not known' : factorText(x.profitFactor))),
            across('Worst day', (x) => { const low = Math.min(...x.days.map((d) => d.net)); return <Rupees paise={low < 0 ? low : null} />; }),
            across('Deepest fall', (x) => <Rupees paise={x.deepestFall === null ? null : -Math.abs(x.deepestFall)} />),
          ]} />
          <small>{FACTOR_SAYS} Net result is after all charges. Each column starts with its own {formatRupees(r.used.sets[0]!.limits.capital_rupees * 100, 0)}.{runs.length > 1 ? ' "Both together" is one account of that size that takes the trades of both. It is not the sum of the other two: its trades are sized on what that one account has left.' : ' The tuned values cannot be used now, so only the default ones are here.'}</small>
          <Lines lines={runs.toSorted((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)).map((x) => ({ name: NAMES[x.id], className: CLASSES[x.id], at: totals(x) }))} title="Net result after each day" when={(i) => `After ${shortDay(days[i - 1]!)}`} end={shortDay(days.at(-1)!)} label="Net result after each day, one line for each run. The table Day by day has the same numbers." />
        </Card>
        {kinds.length > 0 && (
          <Card title="Stocks and index options" note={LABEL}>
            <Table name="Stocks and index options" head={names} rows={kinds.flatMap((k) => {
              const part = (x: HistoryRun) => x.kinds.find((p) => p.name === k);
              return [across(KINDS[k], (x) => <Rupees paise={part(x)?.net ?? 0} />), across('Trades, won', (x) => `${part(x)?.trades ?? 0}, ${part(x)?.wins ?? 0}`), across('Won %', (x) => wonShare(part(x)))];
            })} />
            <small>One option trade can win or lose as much as many stock trades, so look at them apart.</small>
          </Card>
        )}
      </div>
      <div className="column3">
        {long && (
          <Card title="Month by month" note={LABEL}>
            <Table name="Month by month" head={names} rows={months(days).map((m) => across(monthName(m), (x) => <Rupees paise={x.days.reduce((n, d) => n + (d.day.startsWith(m) ? d.net : 0), 0)} />))} />
            <small>A run that has lost money trades with less, so its later months are smaller.</small>
          </Card>
        )}
        <Card title="Day by day" note={long ? count(days.length, 'market day') : LABEL}>
          {long ? <div className="scroll" tabIndex={0} role="group" aria-label="Day by day, scroll for more">{byDay}</div> : byDay}
        </Card>
        {real.length > 0 && (
          <Card title="Next to your real PAPER days" note="Paper results, not real">
            <Table name="Next to your real PAPER days" head={['PAPER', NAMES[runs.at(-1)!.id]]} rows={real.flatMap((d): Row[] => {
              const mine = runs.at(-1)!.days.find((x) => x.day === d.day)!;
              return [[shortDay(d.day), <Rupees key="p" paise={d.net} />, <Rupees key="s" paise={mine.net} />], ['Trades', d.trades, mine.trades]];
            })} />
            <small>They differ when settings changed that day, when the app was not running, and because PAPER sees every price while this sees one a minute.</small>
          </Card>
        )}
      </div>
      <div className="column3 rest">
        <LeftOut r={r} long={long} />
        <Card title="How to read this">
          <ul className="notes">
            {long
              ? <li>The tuned values were chosen on option prices up to November 2026, so most of these days are not a fresh test of them.</li>
              : <li>{count(days.length, 'day')} is a small sample. A good or bad result here can be luck.</li>}
            <li>Your watchlist is the one of today. Names picked because they moved a lot lately make these days look better than they were.</li>
            <li>A trade opens about one minute after its 15-minute candle closes. If stop and target were both touched in the same minute, the stop counts.</li>
            <li>Past circuit limits are not known, so a stock close to its limit is not skipped here as it would be in PAPER.</li>
            <li>It never changes your PAPER trades, places no order, and does not count towards LIVE.</li>
          </ul>
        </Card>
        <Used used={r.used} />
      </div>
      <div className="column3 trades3">
        {runs.map((x) => (
          <Card key={x.id} title={`Trades: ${NAMES[x.id]}`} note={x.list.length < x.trades ? `Newest ${x.list.length} of ${x.trades}` : count(x.trades, 'trade')}>
            {x.trades === 0 ? <p>No trade in these days.</p> : (
              <ol className="each scroll" tabIndex={0} aria-label={`Trades of ${NAMES[x.id]}, newest first`}>
                {x.list.toReversed().map((t, i) => (
                  <li key={i} className="wide">
                    <strong>{t.symbol}</strong>
                    <Money paise={t.net} signed />
                    <small>{shortTime(t.openedAt)} to {istTime(t.closedAt)}. {t.side === 'BUY' ? 'Bought' : 'Sold'} {t.qty} at {formatRupees(t.entry)}, closed at {formatRupees(t.exit)}.</small>
                    <small>Closed because {EXIT_WORDS[t.reason] ?? t.reason}{t.note && `: ${t.note}`}.{x.id === 'both' && ` ${NAMES[t.set]} values.`}</small>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}

/** Never a guess: what could not be played is named here. */
function LeftOut({ r, long }: { r: HistoryResult; long: boolean }) {
  const byName = <T extends { underlying: string }>(list: T[]) => [...Map.groupBy(list, (x) => x.underlying)];
  const signals = r.noPrice.reduce((n, x) => n + x.signals, 0);
  return (
    <Card title="Left out">
      {signals === 0 && r.notChecked.length === 0 && <p>Nothing. Every name had its prices on every day.</p>}
      {signals > 0 && (
        <>
          <p>{count(signals, 'index signal')} had no option price available, so no trade was made. The price is not guessed.</p>
          <ul className="notes">{byName(r.noPrice).map(([name, list]) => <li key={name}>{name}: {long ? `${count(list.reduce((n, x) => n + x.signals, 0), 'signal')} on ${count(new Set(list.map((x) => x.day)).size, 'day')}` : list.map((x) => `${shortDay(x.day)} (${x.signals})`).join(', ')}</li>)}</ul>
          <small>Zerodha removes the prices of an option after it expires. {long ? 'NIFTY and SENSEX prices up to 4 December are from a public collection, checked against the daily figures of the exchanges.' : 'From now on the app saves them after every close, when you are logged in to Zerodha that day.'}</small>
        </>
      )}
      {r.notChecked.length > 0 && (
        <>
          <p>Prices were missing, so some checks were not made:</p>
          <ul className="notes">{byName(r.notChecked).map(([name, list]) => <li key={name}>{name}: {list.map((x) => shortDay(x.day)).join(', ')}</li>)}</ul>
        </>
      )}
    </Card>
  );
}

function Used({ used }: { used: HistoryUsed }) {
  const sets = [...used.sets].sort((a, b) => a.name.localeCompare(b.name));
  const show = (v: unknown) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : typeof v === 'number' ? v.toLocaleString('en-IN') : String(v));
  const { indices, stocks } = used.watchlist;
  return (
    <Card title="Settings used" note="Your PAPER settings">
      <div className="scroll" tabIndex={0} role="group" aria-label="Settings used">
        <Table name="Settings used" head={sets.map((s) => NAMES[s.name])} rows={[
          ...LIMITS.map(([k, name]): Row => [name, ...sets.map((s) => show(s.limits[k]))]),
          ...SIGNAL.map(([k, name]): Row => [name, ...sets.map((s) => show(s.signal[k]))]),
        ]} />
        <ul className="notes">
          <li>Watchlist: {[...indices, ...stocks].join(', ')}</li>
          <li>Hourly profit check: {used.profitCheck ? 'on' : 'off'}</li>
          {TESTS.filter(([k]) => k.endsWith('_on')).map(([k, name]) => <li key={k}>{name}: {used.tests[k] ? 'on' : 'off'}</li>)}
          <li>Cost of buying and selling, on top of charges: {used.halfSpreadPct.stocks}% a side for stocks and {used.halfSpreadPct.options}% a side for options. This is an estimate, measured from your own PAPER signals.</li>
        </ul>
      </div>
    </Card>
  );
}
