// D107: what each strategy did on the same past prices, each on its own.
import { formatRupees } from '../../core/money.ts';
import { dayWords } from '../../core/time.ts';
import type { FiveYears, PastTest, StrategySets } from '../../server/api-types.ts';
import { useApi } from './api.ts';
import { Banner } from './ui.tsx';

const LABEL = 'Simulated on past prices, not real';
export const factorText = (f: number | null): string => (f === null ? 'No loss yet' : f.toFixed(2));
export const FACTOR_SAYS = 'Profit factor: rupees won for each rupee lost. Above 1 made money, below 1 lost money.';

/** "61 (29%)" */
const share = (n: number, of: number): string => `${n} (${((n / of) * 100).toFixed(0)}%)`;
const period = (p: PastTest): string => `${dayWords(p.from)} to ${dayWords(p.to)}, ${p.days} market days`;
/** Said beside the figures, because the owner decides on LIVE by them. */
const SAME = 'Entry, checks before a trade, size, stop-loss, target, closing at 15:10 and charges: the same program code as PAPER and LIVE.';
const DIFFERENT = [
  'The gap between buying and selling price is assumed: 0.02% each side for stocks, 0.2% for options. Real gaps can be wider, most of all in the first minutes.',
  'Every order fills at once and in full, and Zerodha refuses nothing.',
  'Prices are known by the minute. When one minute reaches both the stop-loss and the target, the stop-loss counts. The stop-loss of Shraddha 1 and 2 moves along once a minute here. Live prices are looked at every second, so it moves at once.',
  'Shraddha 1 and 2 trade one minute after their candle closed; live it takes about 40 seconds. Shraddha 3 trades at the first price past yesterday’s high or low, also when that comes inside a minute. Live, the price is looked at every second, so a very short one can be missed.',
  'A signal without a past option price makes no trade here.',
  'Each strategy had the money and the limits for itself. Together they share them, so some trades will not be taken.',
];

function Whole({ rupees }: { rupees: number }) {
  return <span className={`money ${rupees > 0 ? 'good' : rupees < 0 ? 'bad' : 'flat'}`}>{rupees > 0 && '+'}{formatRupees(rupees * 100, 0)}</span>;
}

/** The first column is the whole strategy, the others are its parts. */
export function PastTable({ past, name, intro = true }: { past: PastTest; name: string; intro?: boolean }) {
  const rows: [string, (x: PastTest['of'][number]) => React.ReactNode][] = [
    ['Total trades', (x) => x.trades],
    ['Won', (x) => share(x.won, x.trades)],
    ['Lost', (x) => share(x.trades - x.won, x.trades)],
    ['Per trade', (x) => <Whole rupees={x.average_rupees} />],
    ['Profit factor', (x) => factorText(x.profit_factor)],
    ['Net result', (x) => <Whole rupees={x.net_rupees} />],
  ];
  return (
    <div className="past past-test">
      <p className="caption">{intro && `${LABEL}. `}{period(past)}{intro && `, ${formatRupees(past.capital_rupees * 100, 0)}, after charges`}.</p>
      <table className="values" aria-label={`${name} on past prices`}>
        <thead><tr><td />{past.of.map((x) => <th key={x.name} scope="col">{x.name}</th>)}</tr></thead>
        <tbody>{rows.map(([row, cell]) => <tr key={row}><th scope="row">{row}</th>{past.of.map((x) => <td key={x.name}>{cell(x)}</td>)}</tr>)}</tbody>
      </table>
      <small>{past.says}</small>
      {!intro && <PastMore past={past} name={name} />}
    </div>
  );
}

const monthName = (month: string): string => dayWords(`${month}-01`).slice(2);
/** Month by month, what a trade was like and what stands out. The first column of the table above, taken apart. */
function PastMore({ past, name }: { past: PastTest; name: string }) {
  const { more: m, months, points } = past;
  const needed = m && (100 * -m.average_loss) / (m.average_win - m.average_loss);
  const byNet = [...(months ?? [])].sort((a, b) => b.net_rupees - a.net_rupees);
  const [best, worst] = [byNet[0], byNet.at(-1)];
  const rows: [string, React.ReactNode][] = m ? [
    ...(best && worst ? [['Best month', monthName(best.month)], ['Worst month', monthName(worst.month)]] satisfies [string, string][] : []),
    ['Average win', <Whole rupees={m.average_win} />],
    ['Average loss', <Whole rupees={m.average_loss} />],
    ['Must win to break even', `${needed!.toFixed(0)}%`],
    ['Largest win', <Whole rupees={m.largest_win} />],
    ['Largest loss', <Whole rupees={m.largest_loss} />],
    ['Largest fall along the way', <Whole rupees={m.deepest_fall} />],
    ['Most losses in a row', m.losing_run],
    ['Closed at the target', m.at_target],
    ['Closed at the stop-loss', m.at_stop],
    ['Closed at 15:10 or on a turn', m.other_end],
    ['Charges paid', <span className="money">{formatRupees(m.charges * 100, 0)}</span>],
  ] : [];
  return (
    <>
      {points && <><h4>What stands out</h4><ul className="notes">{points.map((line) => <li key={line}>{line}</li>)}</ul></>}
      {months && (
        <>
          <h4>Month by month</h4>
          <table className="values" aria-label={`${name}, month by month`}>
            <thead><tr><th scope="col">Month</th><th scope="col">Trades</th><th scope="col">Won</th><th scope="col">Lost</th><th scope="col">Net result</th></tr></thead>
            <tbody>{months.map((x) => <tr key={x.month}><th scope="row">{monthName(x.month)}</th><td>{x.trades}</td><td>{share(x.won, x.trades)}</td><td>{x.trades - x.won}</td><td><Whole rupees={x.net_rupees} /></td></tr>)}</tbody>
          </table>
        </>
      )}
      {m && (
        <>
          <h4>More figures</h4>
          <table className="values" aria-label={`${name}, more figures`}><tbody>{rows.map(([row, cell]) => <tr key={row}><th scope="row">{row}</th><td>{cell}</td></tr>)}</tbody></table>
        </>
      )}
    </>
  );
}

const FIVE_NOTES = [
  'Every year starts again with the whole capital, so the years can be compared.',
  'On the day the weekly NIFTY options end, the saved prices hold only the options that end that day. The app buys the next ones, so a signal on those days makes no trade here. That is about one signal in five of Shraddha 1 and one in four of Shraddha 2.',
  'NIFTY option prices up to November 2026 come from public files. Each was checked against the lowest and highest price in NSE’s own file of that day, and left out when it did not fit.',
  'Shraddha 3 was played on 33 large stocks in 2022 to 2025 and on up to 48 in 2026. They are companies that are large today, which makes the older years look better than they were.',
  'Lot sizes are those of the time. Charges are today’s in every year.',
  'Stock prices from 2022 to 2025 are adjusted for later bonus issues, splits and the like, so a price shown here can be lower than the one on the screen that day. The percentages stay the same, so the results hardly change.',
];
const MONTHS = Array.from({ length: 12 }, (_, n) => String(n + 1).padStart(2, '0'));
/** Rupees without the sign of the currency, for a table with many of them. */
function Plain({ rupees }: { rupees: number }) {
  return <span className={`money ${rupees > 0 ? 'good' : rupees < 0 ? 'bad' : 'flat'}`}>{rupees > 0 && '+'}{formatRupees(rupees * 100, 0).replace('₹', '')}</span>;
}

/** Year by year, then the same month of every year side by side. */
function FivePart({ five, name }: { five: FiveYears; name: string }) {
  const of = new Map(five.months.map((m) => [m.month, m]));
  const missing = five.years.filter((y) => y.no_price !== undefined);
  return (
    <>
      <h4>Year by year</h4>
      <table className="values years" aria-label={`${name}, year by year`}>
        <thead><tr><th scope="col">Year</th><th scope="col">Trades</th><th scope="col">Won</th><th scope="col">Profit factor</th><th scope="col">Net result</th></tr></thead>
        <tbody>
          {[...five.years, { ...five.all, year: 'All five' }].map((y) => (
            <tr key={y.year} className={y.year === 'All five' ? 'allrow' : undefined}>
              <th scope="row">{y.year}</th><td>{y.trades}</td><td>{y.won}<small>{((y.won / y.trades) * 100).toFixed(0)}%</small></td><td>{factorText(y.profit_factor)}</td>
              <td><Whole rupees={y.net_rupees} /><small><Plain rupees={y.average_rupees} /> a trade</small></td>
            </tr>
          ))}
        </tbody>
      </table>
      {missing.length > 0 && <small>Signals without an option price, so without a trade: {missing.map((y) => `${y.no_price} in ${y.year}`).join(', ')}.</small>}
      <ul className="notes">{five.points.map((line) => <li key={line}>{line}</li>)}</ul>
      <h4>The same month in each year</h4>
      <small>Net result in rupees, and below it trades won / all trades. Under the month: in how many years it made money.</small>
      <table className="values months" aria-label={`${name}, the same month in each year`}>
        <thead><tr><td />{five.years.map((y) => <th key={y.year} scope="col">{y.year}</th>)}</tr></thead>
        <tbody>
          {MONTHS.map((m) => {
            const row = five.years.map((y) => of.get(`${y.year}-${m}`));
            return (
              <tr key={m}>
                <th scope="row">{monthName(`2026-${m}`).slice(0, 3)}<small>{row.filter((x) => x && x.net_rupees > 0).length} of {row.length}</small></th>
                {row.map((x, n) => <td key={five.years[n]!.year}>{x && x.trades > 0 ? <><Plain rupees={x.net_rupees} /><small>{x.won}/{x.trades}</small></> : 'None'}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

/** D115: the named strategies on the last five years. */
function FiveYearsOnPast({ named }: { named: StrategySets['named'] }) {
  const all = named.flatMap(({ rules, past }) => (past?.five ? [{ name: rules.name, id: rules.id, capital: past.capital_rupees, to: past.to, five: past.five }] : []));
  const first = all[0];
  if (!first) return null;
  return (
    <section className="mode past" aria-label="The last five years">
      <header>
        <h2>The last five years</h2>
        <span className="label">{LABEL}</span>
        <small>1 January {first.five.years[0]!.year} to {dayWords(first.to)}, with today’s rules. Each strategy alone, with {formatRupees(first.capital * 100, 0)} at the start of every year, after charges. Past years say nothing certain about the next one.</small>
      </header>
      <div className="past-test five-sum">
        <table className="values years" aria-label="Net result of each strategy, year by year">
          <thead><tr><th scope="col">Year</th>{all.map((x) => <th key={x.id} scope="col">{x.name.replace(/^(Shraddha \d).*/, '$1')}</th>)}</tr></thead>
          <tbody>
            {first.five.years.map((y, n) => <tr key={y.year}><th scope="row">{y.year}</th>{all.map((x) => <td key={x.id}><Whole rupees={x.five.years[n]!.net_rupees} /></td>)}</tr>)}
            <tr className="allrow"><th scope="row">All five</th>{all.map((x) => <td key={x.id}><Whole rupees={x.five.all.net_rupees} /></td>)}</tr>
          </tbody>
        </table>
      </div>
      <div className="versus five">
        {all.map((x) => (
          <section key={x.id} className={`named ${x.id} past-test`} aria-label={`${x.name}, five years`}>
            <h3>{x.name}</h3>
            <FivePart five={x.five} name={x.name} />
          </section>
        ))}
      </div>
      <div className="alike">
        <h3>How the five years were worked out</h3>
        <ul className="notes">{FIVE_NOTES.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
    </section>
  );
}

export function EachOnPast() {
  const { data, error, reload } = useApi<StrategySets>('/api/settings/strategy');
  if (error) return <Banner tone="bad" title="The strategies on past prices did not load" action={<button onClick={reload}>Try again</button>}>{error}</Banner>;
  if (!data) return null;
  const all = [
    ...data.named.map(({ rules, past }) => ({ name: rules.name, className: `named ${rules.id}`, past })),
    { name: 'Default values', className: 'default', past: data.past.default },
    { name: 'Tuned values', className: 'tuned', past: data.tuned && data.past.tuned },
  ].filter((x): x is typeof x & { past: PastTest } => x.past !== null);
  if (all.length === 0) return null;
  const { past } = all[0]!;
  return (
    <>
    <section className="mode past" aria-label="Each strategy on past prices">
      <header>
        <h2>Each strategy on past prices</h2>
        <span className="label">{LABEL}</span>
        <small>Each one alone with {formatRupees(past.capital_rupees * 100, 0)}, after charges. Past days say nothing certain about the next ones. None is proven. {FACTOR_SAYS}</small>
      </header>
      <div className="versus five">
        {all.map((x) => (
          <section key={x.name} className={x.className} aria-label={x.name}>
            <h3>{x.name}</h3>
            <PastTable past={x.past} name={x.name} intro={false} />
          </section>
        ))}
      </div>
      <div className="alike">
        <h3>Is real trading the same as this?</h3>
        <p><strong>The same:</strong> {SAME}</p>
        <p><strong>Different:</strong></p>
        <ul className="notes">{DIFFERENT.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
    </section>
    <FiveYearsOnPast named={data.named} />
    </>
  );
}
