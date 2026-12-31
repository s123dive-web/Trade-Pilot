// D107: what each strategy did on the same past prices, each on its own.
import { formatRupees } from '../../core/money.ts';
import { dayWords } from '../../core/time.ts';
import type { PastTest, StrategySets } from '../../server/api-types.ts';
import { useApi } from './api.ts';
import { Banner } from './ui.tsx';

const LABEL = 'Simulated on past prices, not real';
export const factorText = (f: number | null): string => (f === null ? 'No loss yet' : f.toFixed(2));
export const FACTOR_SAYS = 'Profit factor: rupees won for each rupee lost. Above 1 made money, below 1 lost money.';

function Whole({ rupees }: { rupees: number }) {
  return <span className={`money ${rupees > 0 ? 'good' : rupees < 0 ? 'bad' : 'flat'}`}>{rupees > 0 && '+'}{formatRupees(rupees * 100, 0)}</span>;
}

/** The first column is the whole strategy, the others are its parts. */
export function PastTable({ past, name, intro = true }: { past: PastTest; name: string; intro?: boolean }) {
  const rows: [string, (x: PastTest['of'][number]) => React.ReactNode][] = [
    ['Won', (x) => `${((x.won / x.trades) * 100).toFixed(0)}%`],
    ['Trades', (x) => x.trades],
    ['Per trade', (x) => <Whole rupees={x.average_rupees} />],
    ['Profit factor', (x) => factorText(x.profit_factor)],
    ['Net result', (x) => <Whole rupees={x.net_rupees} />],
  ];
  return (
    <div className="past past-test">
      {intro && <p className="caption">{LABEL}. {past.days} market days, {dayWords(past.from)} to {dayWords(past.to)}, {formatRupees(past.capital_rupees * 100, 0)}, after charges.</p>}
      <table className="values" aria-label={`${name} on past prices`}>
        <thead><tr><td />{past.of.map((x) => <th key={x.name} scope="col">{x.name}</th>)}</tr></thead>
        <tbody>{rows.map(([row, cell]) => <tr key={row}><th scope="row">{row}</th>{past.of.map((x) => <td key={x.name}>{cell(x)}</td>)}</tr>)}</tbody>
      </table>
      <small>{past.says}</small>
    </div>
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
        <small>Each one alone with {formatRupees(past.capital_rupees * 100, 0)}, {dayWords(past.from)} to {dayWords(past.to)}, {past.days} market days, after charges. None is proven. {FACTOR_SAYS}</small>
      </header>
      <div className="versus five">
        {all.map((x) => (
          <section key={x.name} className={x.className} aria-label={x.name}>
            <h3>{x.name}</h3>
            <PastTable past={x.past} name={x.name} intro={false} />
          </section>
        ))}
      </div>
    </section>
  );
}
