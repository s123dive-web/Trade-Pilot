import { useEffect, useRef, type ReactNode } from 'react';
import { howSureText, type HowSure } from '../../../core/how-sure.ts';
import { formatRupees } from '../../../core/money.ts';
import { markWords } from '../../../core/paper-tests.ts';
import { EXIT_WORDS } from '../../../core/reasons.ts';
import { istDate, shortTime } from '../../../core/time.ts';
import { summarise, type Part } from '../../../core/results.ts';
import type { Mode } from '../../../core/types.ts';
import type { ModeResults, Results, ResultsPage, Sure } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { Curve, Lines, setsOf } from '../curve.tsx';
import { EachOnPast, factorText, FACTOR_SAYS } from '../past.tsx';
import { Card, Empty, Failed, Loading, Money } from '../ui.tsx';
import { LongRun, PastDays } from './history.tsx';

const VIEWS = {
  replay: ['REPLAY', 'Made-up sample data', 'Play the sample days from the Today screen.', '#today', 'Open Today'],
  paper: ['PAPER', 'Paper results, not real', 'Results appear after the first PAPER trade closes.', '#connect', 'Open Connect'],
  live: ['LIVE', 'Real money', 'Results appear after the first LIVE trade closes.', null, null],
} as const;
type View = keyof typeof VIEWS;

/** Every mode on one page: the one that is on first, then the others with trades, then those without. */
export function ResultsScreen({ version, mode }: { version: number; mode: Mode }) {
  const { data, error, loading, reload } = useApi<ResultsPage>('/api/results');
  useEffect(() => {
    reload();
  }, [version, reload]);
  const order = [...new Set<View>([mode.toLowerCase() as View, 'live', 'paper', 'replay'])];
  const empty = data ? order.filter((v) => data[v].trades === 0) : [];
  return (
    <div className="results">
      <header>
        <h1>Results</h1>
        <p className="caption">Past results, paper or real, say nothing about future ones. No strategy here is proven.</p>
      </header>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="results" />}
      {data && order.filter((v) => data[v].trades > 0).map((v) => <Figures key={v} view={v} r={data[v]} />)}
      {empty.length > 0 && (
        <div className="none">
          {empty.map((v) => {
            const [name, label, text, to, button] = VIEWS[v];
            return (
              <Card key={v} title={name} note={label}>
                <Empty title="No closed trades" action={to && <a className="button" href={to}>{button}</a>}>{text}</Empty>
              </Card>
            );
          })}
        </div>
      )}
      <EachOnPast />
      <PastDays />
      <LongRun />
    </div>
  );
}

/** L4: the live gate asks that the owner has looked at the PAPER figures. On this page they count as seen once they are on the screen. */
function useSeen(on: boolean, trades: number) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!on) return;
    const eye = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return;
      eye.disconnect();
      void api('/api/results/paper-seen', 'POST').catch(() => undefined);
    }, { threshold: 0.6 });
    eye.observe(box.current!);
    return () => eye.disconnect();
  }, [on, trades]);
  return box;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function Figures({ view, r }: { view: View; r: ModeResults & { sure?: Sure } }) {
  const [name, label] = VIEWS[view];
  const facts = useSeen(view === 'paper', r.trades);
  const others = setsOf(r).length > 0 ? r.list.filter((t) => t.set === 'other') : [];
  const money = (v: number | null) => (v === null ? 'None' : <Money paise={v} signed />);
  return (
    <section className="mode" aria-label={`${name} results`}>
      <header>
        <h2 className={view === 'live' ? 'badge live' : 'badge'}>{name}</h2>
        <span className="label">{label}</span>
        <small>{count(r.trades, 'closed trade')} over {count(r.sessions, 'trading day')}</small>
      </header>
      <div className="column3">
        <Card title="Net result" note={label}>
          <p className="hero"><Money paise={r.net} signed /></p>
          <dl className="sum">
            <div><dt>Before charges</dt><dd><Money paise={r.gross} signed /></dd></div>
            <div><dt>Charges paid</dt><dd><Money paise={-r.charges} signed /></dd></div>
            <div><dt>Per trade</dt><dd><Money paise={Math.round(r.net / r.trades)} signed /></dd></div>
            <div><dt>Profit factor</dt><dd>{factorText(r.profitFactor)}</dd></div>
          </dl>
          <small>{FACTOR_SAYS}</small>
          <Curve r={r} />
          {others.length > 0 && <small>{count(others.length, 'trade')} made with other values, <Money paise={others.reduce((n, t) => n + t.net, 0)} signed />, {others.length === 1 ? 'is' : 'are'} only in the line of all trades.</small>}
        </Card>
        <div ref={facts}>
          <Card title="Wins and losses" note={label}>
            <Wins r={r} />
            {setsOf(r).length > 0 && <BySet r={r} />}
            <dl className="facts">
              <div><dt>Average win</dt><dd>{money(r.averageWin)}</dd></div>
              <div><dt>Average loss</dt><dd>{money(r.averageLoss)}</dd></div>
              <div><dt>Largest loss</dt><dd>{money(r.largestLoss)}</dd></div>
              <div><dt>Longest losing run</dt><dd>{count(r.longestLosingRun, 'trade')}</dd></div>
              <div><dt>Deepest fall from a high</dt><dd>{money(r.deepestFall)}</dd></div>
              <div><dt>Trading days</dt><dd>{r.sessions}</dd></div>
            </dl>
          </Card>
        </div>
      </div>
      <div className="column3">
        {view !== 'replay' && <ByKind r={r} label={label} />}
        {r.sure && (
          <Card title="How sure is this?" note={label}>
            <SureLine title="All trades" h={r.sure.all} />
            <SureLine title="Option trades" h={r.sure.options} />
            <SureLine title="Stock trades" h={r.sure.stocks} />
            <small>A rough guide: it treats every trade as alike.</small>
          </Card>
        )}
        <BookedCard r={r} label={label} />
        <TradeList r={r} label={label} />
      </div>
      <div className="column3">
        <Card title="Where it came from" note={label}>
          <div className="splits">
            <Split title="By instrument" parts={r.splits.underlying} />
            {view === 'replay' && <Split title="Stocks and options" parts={r.splits.kind} words={KINDS} />}
            <Split title="By how the trade ended" parts={r.splits.reason} words={ENDS} />
            {r.splits.set && (
              <Split title="By strategy values" parts={r.splits.set} words={SETS}>
                <small>On a day when only one set was in use, the other had no chance, so compare days with both.</small>
              </Split>
            )}
            {r.splits.test && (
              <Split title="By test" parts={r.splits.test} words={Object.fromEntries(r.splits.test.map((p) => [p.name, markWords(p.name)]))}>
                <small>Days with a test and days without are different days, so a difference can be luck.</small>
              </Split>
            )}
          </div>
          <small>Net of charges, the largest loss first. A few trades are too few to judge anything by.</small>
        </Card>
      </div>
    </section>
  );
}

function Wins({ r }: { r: Results }) {
  const even = r.trades - r.wins - r.losses;
  return (
    <>
      <p><strong className="num">{r.winRatePct?.toFixed(0)}%</strong> win rate: <span>{r.wins} won, {r.losses} lost{even > 0 && `, ${even} even`}</span></p>
      <div className="share" aria-hidden="true">
        {r.wins > 0 && <i className="won" style={{ flex: r.wins }} />}
        {even > 0 && <i style={{ flex: even }} />}
        {r.losses > 0 && <i className="lost" style={{ flex: r.losses }} />}
      </div>
    </>
  );
}

/** One of two groups of trades that stand side by side. */
function Side({ one }: { one: Results }) {
  const money = (v: number | null) => (v === null ? 'None' : <Money paise={v} signed />);
  if (one.trades === 0) return <p>No closed trades yet.</p>;
  return (
    <>
      <Wins r={one} />
      <dl>
        <div><dt>Net result</dt><dd><Money paise={one.net} signed /></dd></div>
        <div><dt>Per trade</dt><dd><Money paise={Math.round(one.net / one.trades)} signed /></dd></div>
        <div><dt>Profit factor</dt><dd>{factorText(one.profitFactor)}</dd></div>
        <div><dt>Average win</dt><dd>{money(one.averageWin)}</dd></div>
        <div><dt>Average loss</dt><dd>{money(one.averageLoss)}</dd></div>
        <div><dt>Largest loss</dt><dd>{money(one.largestLoss)}</dd></div>
      </dl>
    </>
  );
}

type Row = ModeResults['list'][number];
/** Every contract name ends in its strike and CE or PE. A stock such as RELIANCE has no digit there. */
const isOption = (t: Row) => /\d(CE|PE)$/.test(t.symbol);
/** The figures of some of the trades. The list has results after charges only, so gross and charges are not used from here. */
const figuresOf = (list: Row[]): Results => summarise(list.map((t) => ({ closedAt: t.ts, day: istDate(t.ts), net: t.net, gross: t.net, charges: 0 })));

/** D91: stocks and options apart, and in each of them the default and the tuned values. */
function ByKind({ r, label }: { r: ModeResults; label: string }) {
  const kinds = [['stocks', 'Stocks', (t: Row) => !isOption(t)], ['options', 'Options', isOption]] as const;
  const lines = kinds.map(([className, name, is]) => {
    let sum = 0;
    return { name, className, at: [0, ...r.list.map((t) => (sum += is(t) ? t.net : 0))] };
  });
  return (
    <Card title="Stocks and options" note={label}>
      <Lines
        lines={lines.toReversed()} title="Net result after each trade" when={(i) => `After trade ${i}, ${shortTime(r.list[i - 1]!.ts)}`} end={shortTime(r.list.at(-1)!.ts)}
        label="Net result of stocks and of options after each closed trade. The list Trade by trade has the same numbers."
      />
      <div className="versus">
        {kinds.map(([id, name, is]) => {
          const mine = r.list.filter(is);
          return (
            <section key={id} className={id} aria-label={name}>
              <h3>{name}, {count(mine.length, 'trade')}</h3>
              <Side one={figuresOf(mine)} />
              {setsOf(r).length > 0 && mine.length > 0 && (
                <dl className="sets">
                  {[...setsOf(r), { id: 'other', title: SETS['other']!, className: 'other' }].map((s) => ({ ...s, one: figuresOf(mine.filter((t) => t.set === s.id)) })).filter(({ className, one }) => className === 'default' || className === 'tuned' || one.trades > 0).map(({ id: set, title, className, one }) => (
                    <div key={set} className={className}>
                      <dt>{title}</dt>
                      <dd>{one.trades === 0 ? 'No trades' : <Money paise={one.net} signed />}</dd>
                      {one.trades > 0 && <small>{one.wins} of {one.trades} won</small>}
                    </div>
                  ))}
                </dl>
              )}
            </section>
          );
        })}
      </div>
      <small>One option trade can move as much money as many stock trades, so look at each on its own.</small>
    </Card>
  );
}

/** D86, D103: the wins and losses of each set of rules, side by side. */
function BySet({ r }: { r: ModeResults }) {
  return (
    <div className="versus">
      {setsOf(r).map(({ id, title, className }) => (
        <section key={id} className={className} aria-label={title}>
          <h3>{title}</h3>
          <Side one={figuresOf(r.list.filter((t) => t.set === id))} />
        </section>
      ))}
      <h3>All {count(r.trades, 'trade')}</h3>
    </div>
  );
}

/** The numbers of the curve, newest first, with what each trade was. */
function TradeList({ r, label }: { r: ModeResults; label: string }) {
  return (
    <Card title="Trade by trade" note={label}>
      <ol className="each scroll" tabIndex={0} aria-label="Trade by trade, newest first">
        {r.list.map((t, i) => (
          <li key={i} className={t.booked ? 'wide' : undefined}>
            <strong>{t.symbol}</strong>
            <Money paise={t.net} signed />
            <small>{shortTime(t.ts)}, {EXIT_WORDS[t.reason] ?? t.reason}{setsOf(r).length > 0 && t.set && `, ${SETS[t.set]?.toLowerCase() ?? t.set}`}{t.note && `: ${t.note}`}</small>
            {t.booked && <small>If left alone: {t.booked.leftAlone === null ? 'not known yet' : <>about <Money paise={t.booked.leftAlone} signed /></>}</small>}
            <small>Total <span className="num">{formatRupees(r.curve[i]!.net, 0)}</span></small>
          </li>
        )).reverse()}
      </ol>
    </Card>
  );
}

/** O15: what the hourly profit check did, next to what the same trades would have made without it. */
function BookedCard({ r, label }: { r: ModeResults; label: string }) {
  const booked = r.list.filter((t) => t.booked);
  if (booked.length === 0) return null;
  const known = booked.filter((t) => t.booked!.leftAlone !== null);
  const sum = (pick: (t: (typeof booked)[number]) => number) => known.reduce((n, t) => n + pick(t), 0);
  return (
    <Card title="Hourly profit check" note={label}>
      <p>It closed {count(booked.length, 'trade')} early.</p>
      {known.length > 0 && (
        <dl className="facts">
          <div><dt>Closed early, they made</dt><dd><Money paise={sum((t) => t.net)} signed /></dd></div>
          <div><dt>Left alone, about</dt><dd><Money paise={sum((t) => t.booked!.leftAlone!)} signed /></dd></div>
        </dl>
      )}
      {known.length < booked.length && <p className="caption">{count(booked.length - known.length, 'trade')} not in this comparison: the day is not over, or a candle is missing.</p>}
      <small>Worked out from 15-minute candles, so close but not exact. A few trades are too few to judge it by.</small>
    </Card>
  );
}

/** O12: never shown for REPLAY. */
function SureLine({ title, h }: { title: string; h: HowSure | null }) {
  return (
    <section>
      <h3>{title}</h3>
      <p>{h && `Average ${formatRupees(h.mean)} a trade over ${h.n} closed trades. `}{howSureText(h)}</p>
    </section>
  );
}

const KINDS: Record<string, string> = { STOCK: 'Stocks', OPTION: 'Index options' };
const SETS: Record<string, string> = { default: 'Default values', tuned: 'Tuned values', other: 'Other values' };
const ENDS = Object.fromEntries(Object.entries(EXIT_WORDS).map(([k, text]) => [k, text[0]!.toUpperCase() + text.slice(1)]));
function Split({ title, parts, words = {}, children }: { title: string; parts: Part[]; words?: Record<string, string>; children?: ReactNode }) {
  const most = Math.max(1, ...parts.map((p) => Math.abs(p.net)));
  return (
    <section>
      <h3>{title}</h3>
      <ul className="split">
        {parts.map((p) => (
          <li key={p.name}>
            <span>{words[p.name] ?? p.name}</span>
            <Money paise={p.net} signed />
            <div className="bar2" aria-hidden="true"><i className={p.net < 0 ? 'lost' : 'won'} style={{ width: `${(Math.abs(p.net) / most) * 49}%` }} /></div>
            <small>{count(p.trades, 'trade')}, {p.wins} won{p.trades > 0 && ` (${((p.wins / p.trades) * 100).toFixed(0)}%)`}</small>
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}
