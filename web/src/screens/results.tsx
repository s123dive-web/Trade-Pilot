import { useEffect, useState } from 'react';
import { howSureText, type HowSure } from '../../../core/how-sure.ts';
import { formatRupees } from '../../../core/money.ts';
import { markWords } from '../../../core/paper-tests.ts';
import { EXIT_WORDS } from '../../../core/reasons.ts';
import type { Part } from '../../../core/results.ts';
import type { Mode } from '../../../core/types.ts';
import type { ModeResults, ResultsPage, Sure } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { Curve } from '../curve.tsx';
import { Card, Empty, Failed, Loading, Money } from '../ui.tsx';

const VIEWS = [
  ['replay', 'REPLAY', 'Made-up sample data'],
  ['paper', 'PAPER', 'Paper results, not real'],
  ['live', 'LIVE', 'Real money'],
] as const;

export function ResultsScreen({ version, mode }: { version: number; mode: Mode }) {
  const { data, error, loading, reload } = useApi<ResultsPage>('/api/results');
  const [picked, setPicked] = useState<(typeof VIEWS)[number][0] | null>(null);
  useEffect(() => {
    reload();
  }, [version, reload]);
  // Start on the mode that is on. If it has nothing to show, start on the first one that has.
  const own = mode.toLowerCase() as 'replay' | 'paper' | 'live';
  const view = picked ?? (data && data[own].trades === 0 ? ((['live', 'paper', 'replay'] as const).find((v) => data[v].trades > 0) ?? own) : own);
  // L4: the live gate asks that the owner has looked at the PAPER figures.
  const paperShown = view === 'paper' && data !== null && data.paper.trades > 0;
  useEffect(() => {
    if (paperShown) void api('/api/results/paper-seen', 'POST').catch(() => undefined);
  }, [paperShown, version]);
  const [, name, label] = VIEWS.find((v) => v[0] === view)!;
  return (
    <>
      <h1>Results</h1>
      <div className="tabs" role="group" aria-label="Results of">
        {VIEWS.map(([id, word]) => <button key={id} aria-pressed={id === view} onClick={() => setPicked(id)}>{word}</button>)}
      </div>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="results" />}
      {data && <Figures r={data[view]} name={name} label={label} />}
      <p className="caption">Past results, paper or real, say nothing about future ones. This strategy is unproven.</p>
    </>
  );
}

function Figures({ r, name, label }: { r: ModeResults & { sure?: Sure }; name: string; label: string }) {
  if (r.trades === 0) {
    return (
      <Card title={name} note={label}>
        <Empty title="No closed trades" action={name !== 'LIVE' && <a className="button" href={name === 'PAPER' ? '#connect' : '#today'}>{name === 'PAPER' ? 'Open Connect' : 'Open Today'}</a>}>{name === 'LIVE' ? 'Results appear after the first LIVE trade closes.' : name === 'PAPER' ? 'Results appear after the first PAPER trade closes.' : 'Play the sample days from the Today screen.'}</Empty>
      </Card>
    );
  }
  return (
    <>
      <Card title={name} note={label}>
        <p className="hero"><Money paise={r.net} signed /><span>net of charges, {r.trades} closed trade{r.trades === 1 ? '' : 's'} over {r.sessions} trading day{r.sessions === 1 ? '' : 's'}</span></p>
        <Curve points={r.curve} />
        <dl className="figures">
          <div><dt>Win rate</dt><dd>{r.winRatePct?.toFixed(0)}% <small>{r.wins} won, {r.losses} lost</small></dd></div>
          <div><dt>Average win</dt><dd>{r.averageWin === null ? 'None' : <Money paise={r.averageWin} signed />}</dd></div>
          <div><dt>Average loss</dt><dd>{r.averageLoss === null ? 'None' : <Money paise={r.averageLoss} signed />}</dd></div>
          <div><dt>Largest loss</dt><dd>{r.largestLoss === null ? 'None' : <Money paise={r.largestLoss} signed />}</dd></div>
          <div><dt>Longest losing run</dt><dd>{r.longestLosingRun} trade{r.longestLosingRun === 1 ? '' : 's'}</dd></div>
          <div><dt>Deepest fall from a high point</dt><dd>{r.deepestFall === null ? 'None' : <Money paise={r.deepestFall} signed />}</dd></div>
          <div><dt>Charges paid</dt><dd><Money paise={r.charges} /></dd></div>
          <div><dt>Gross, before charges</dt><dd><Money paise={r.gross} signed /></dd></div>
        </dl>
      </Card>
      {r.sure && (
        <Card title="How sure is this?" note={label}>
          <SureLine title="All trades" h={r.sure.all} />
          <SureLine title="Option trades" h={r.sure.options} />
          <SureLine title="Stock trades" h={r.sure.stocks} />
          <small>A rough guide: it treats every trade as alike.</small>
        </Card>
      )}
      <Card title="Where it came from" note={label}>
        <Split title="By instrument" parts={r.splits.underlying} />
        <Split title="Stocks and options" parts={r.splits.kind} words={KINDS} />
        <Split title="By how the trade ended" parts={r.splits.reason} words={ENDS} />
        {r.splits.test && (
          <>
            <Split title="By test" parts={r.splits.test} words={Object.fromEntries(r.splits.test.map((p) => [p.name, markWords(p.name)]))} />
            <small>Days with a test and days without are different days, so a difference can be luck.</small>
          </>
        )}
        <small>Net of charges, the largest loss first. A few trades are too few to judge anything by.</small>
      </Card>
    </>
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
const ENDS = Object.fromEntries(Object.entries(EXIT_WORDS).map(([k, text]) => [k, text[0]!.toUpperCase() + text.slice(1)]));
function Split({ title, parts, words = {} }: { title: string; parts: Part[]; words?: Record<string, string> }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl className="figures">
        {parts.map((p) => (
          <div key={p.name}>
            <dt>{words[p.name] ?? p.name}<br /><small>{p.trades} trade{p.trades === 1 ? '' : 's'}, {p.wins} won</small></dt>
            <dd><Money paise={p.net} signed /></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
