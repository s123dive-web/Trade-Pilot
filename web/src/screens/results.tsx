import { useEffect, useState } from 'react';
import type { Results, ResultsPage } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { Curve } from '../curve.tsx';
import { Card, Empty, Failed, Loading, Money } from '../ui.tsx';

const VIEWS = [
  ['paper', 'PAPER', 'Paper results, not real'],
  ['live', 'LIVE', 'Real money'],
  ['replay', 'REPLAY', 'Made-up sample data'],
] as const;

export function ResultsScreen({ version }: { version: number }) {
  const { data, error, loading, reload } = useApi<ResultsPage>('/api/results');
  const [picked, setPicked] = useState<(typeof VIEWS)[number][0] | null>(null);
  useEffect(() => {
    reload();
  }, [version, reload]);
  // With nothing in PAPER or LIVE yet, start on the sample run.
  const view = picked ?? (data && data.paper.trades + data.live.trades === 0 ? 'replay' : 'paper');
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

function Figures({ r, name, label }: { r: Results; name: string; label: string }) {
  if (r.trades === 0) {
    return (
      <Card title={name} note={label}>
        <Empty title="No closed trades">{name === 'LIVE' ? 'Results appear after the first LIVE trade closes.' : name === 'PAPER' ? 'Results appear after the first PAPER trade closes.' : 'Play the sample days from the Today screen.'}</Empty>
      </Card>
    );
  }
  return (
    <Card title={name} note={label}>
      <p className="hero"><Money paise={r.net} signed /><span>net of charges, {r.trades} closed trade{r.trades === 1 ? '' : 's'} over {r.sessions} trading day{r.sessions === 1 ? '' : 's'}</span></p>
      <Curve points={r.curve} />
      <dl className="figures">
        <div><dt>Win rate</dt><dd>{r.winRatePct?.toFixed(0)}% <small>{r.wins} won, {r.losses} lost</small></dd></div>
        <div><dt>Largest loss</dt><dd>{r.largestLoss === null ? 'None' : <Money paise={r.largestLoss} signed />}</dd></div>
        <div><dt>Longest losing run</dt><dd>{r.longestLosingRun} trade{r.longestLosingRun === 1 ? '' : 's'}</dd></div>
        <div><dt>Charges paid</dt><dd><Money paise={r.charges} /></dd></div>
        <div><dt>Gross, before charges</dt><dd><Money paise={r.gross} signed /></dd></div>
      </dl>
    </Card>
  );
}
