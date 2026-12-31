// D107: what each strategy did on the same past prices, each on its own.
import { formatRupees } from '../../core/money.ts';
import { dayWords } from '../../core/time.ts';
import type { PastTest, StrategySets } from '../../server/api-types.ts';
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
  'Shraddha 1 and 2 trade one minute after their candle closed; live it takes about 40 seconds. For Shraddha 3 the price is looked at once a minute; live, every second.',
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
  );
}
