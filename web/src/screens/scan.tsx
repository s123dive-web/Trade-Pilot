import { useEffect, useState } from 'react';
import { MAX_STOCKS } from '../../../core/setting-names.ts';
import { SCAN_TAGS, TAG_WORDS } from '../../../core/scan.ts';
import { dayWords, shortTime } from '../../../core/time.ts';
import type { Mode } from '../../../core/types.ts';
import type { ScanPage, ScanResult, Settings, SettingsPage } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { Banner, Card, Empty, Failed, Icon, Loading, Money } from '../ui.tsx';

const LOOK_MS = { busy: 2000, quiet: 30_000 };

/** O20. A list to look at. Nothing here trades (S13). */
export function ScanScreen({ mode, version }: { mode: Mode; version: string }) {
  const { data, error, loading, reload } = useApi<ScanPage>('/api/scan');
  const settings = useApi<SettingsPage>('/api/settings');
  const [problem, setProblem] = useState<string | null>(null);
  const busy = data !== null && data.state !== 'IDLE';
  useEffect(() => {
    reload();
    const t = setInterval(reload, busy ? LOOK_MS.busy : LOOK_MS.quiet);
    return () => clearInterval(t);
  }, [busy, mode, version, reload]);
  const scan = async () => {
    setProblem(null);
    try {
      await api('/api/scan/run', 'POST');
    } catch (err) {
      setProblem((err as Error).message);
    }
    reload();
  };
  const r = data?.result ?? null;
  return (
    <div className="scan">
      <header>
        <h1>Scan</h1>
        <p className="caption">After the close the app reads the daily prices of every NSE stock that has futures and lists those whose chart fits a rule.</p>
      </header>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="the scan" />}
      {data && (
        <>
          <Card className="found">
            {r ? (
              <>
                <p className="lead"><b className="num">{r.rows.length}</b> of <b className="num">{r.scanned}</b> F&amp;O stocks matched a rule on closes up to {dayWords(r.upTo)}.{data.old && <> <span className="tag exit">old</span></>}</p>
                <p>A match is a chart that fits a rule. It is not a recommendation, and a scan never trades.</p>
                <p className="caption">{counts(r)} Scanned {shortTime(r.ranAt)}.</p>
                {data.old && !busy && <p className="caption">A newer market day has closed since this list was made.</p>}
              </>
            ) : !busy && <Empty title="No scan yet">The first one runs by itself after the next close, once you are logged in to Zerodha that day. You can also start it here.</Empty>}
            <Doing data={data} />
            {problem && <p className="problem" role="alert">{problem}</p>}
            {data.problem && <Banner tone="warn" title="The last scan did not finish">{data.problem}{r && ' The list below is from the scan before it.'}</Banner>}
            {!busy && (data.loggedIn
              ? <button className={r && !data.old ? '' : 'main'} onClick={() => void scan()}>{r ? 'Scan again' : data.marketOpen ? 'Scan after the close' : 'Scan now'}</button>
              : <p className="caption">A scan needs today&rsquo;s Zerodha login. <a href="#connect">Open Connect</a></p>)}
          </Card>
          {r && r.rows.length === 0 && <Card><Empty title="No stock matched a rule">All {r.scanned} stocks were looked at. On a quiet day that is normal. The next scan runs after the next close.</Empty></Card>}
          {r && r.rows.length > 0 && <Groups r={r} settings={settings.data} onSaved={settings.set} />}
        </>
      )}
    </div>
  );
}

function counts(r: ScanResult): string {
  const failed = r.asked - r.read;
  return [`Read ${r.read} of ${r.asked} stocks${failed > 0 ? ` (${failed} failed)` : ''}.`, `${r.illiquid} left out because little is traded, ${r.short} because they have fewer than 30 closes, ${r.scanned} looked at.`].join(' ');
}

/** What is going on now, in the same place whatever it is. */
function Doing({ data }: { data: ScanPage }) {
  if (data.state === 'IDLE') return null;
  if (data.state === 'WAITING') {
    return <p className="doing-now" role="status"><strong>Waiting.</strong> {data.marketOpen ? 'The market is open. The scan starts by itself after 15:45.' : !data.loggedIn ? 'The scan starts once you are logged in to Zerodha.' : 'The scan starts when the app has saved the day\'s prices.'}</p>;
  }
  const p = data.progress;
  return (
    <div className="doing-now" role="status">
      <p><strong>Scanning.</strong> {p ? `${p.read} of ${p.of} stocks read.` : 'Asking Zerodha for the list of stocks.'} You can leave this page.</p>
      {p && <progress max={p.of} value={p.read} aria-label="Stocks read" />}
    </div>
  );
}

type Row = ScanResult['rows'][number];
/** One group for each rule. A stock that fits two rules stands in both, with both named. */
function Groups({ r, settings, onSaved }: { r: ScanResult; settings: SettingsPage | null; onSaved: (s: SettingsPage) => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ symbol: string; problem?: string; undo?: Settings['watchlist'] } | null>(null);
  const watchlist = settings?.watchlist ?? null;
  const put = async (symbol: string, values: Settings['watchlist'], undo?: Settings['watchlist']) => {
    setBusy(true);
    setSaid(null);
    try {
      const saved = await api<{ settings: SettingsPage }>('/api/settings', 'PUT', { section: 'watchlist', values });
      onSaved(saved.settings);
      if (undo) setSaid({ symbol, undo });
    } catch (err) {
      setSaid({ symbol, problem: (err as Error).message });
    }
    setBusy(false);
  };
  const full = watchlist !== null && watchlist.stocks.length >= MAX_STOCKS;
  const groups = SCAN_TAGS.map((tag) => [tag, r.rows.filter((x) => x.tags.includes(tag))] as const).filter(([, rows]) => rows.length > 0);
  const row = (x: Row) => {
    const mine = said?.symbol === x.symbol ? said : null;
    const watched = watchlist?.stocks.includes(x.symbol) ?? false;
    return (
      <li key={x.symbol}>
        <div className="what">
          <strong>{x.symbol}</strong>
          <Money paise={x.close} />
          {x.tags.length > 1 && <small>{x.tags.map((t) => TAG_WORDS[t].name).join(', ')}</small>}
        </div>
        {watched
          ? <span className="in-list" role="status"><Icon name="check" size={14} />In your watchlist{mine?.undo && <button className="plain-button" disabled={busy} onClick={() => void put(x.symbol, mine.undo!)}>Undo</button>}</span>
          : <button disabled={busy || full || !watchlist} aria-label={`Add ${x.symbol} to watchlist`} onClick={() => void put(x.symbol, { ...watchlist!, stocks: [...watchlist!.stocks, x.symbol] }, watchlist!)}>Add to watchlist</button>}
        {mine?.problem && <p className="problem" role="alert">Not added. {mine.problem}</p>}
      </li>
    );
  };
  return (
    <>
      {full && <p className="caption" role="status">The watchlist is full ({MAX_STOCKS}). Remove a stock in <a href="#settings">Settings</a> to add another.</p>}
      <div className="groups">
        {groups.map(([tag, rows]) => (
          <Card key={tag} title={TAG_WORDS[tag].name} note={`${rows.length} ${rows.length === 1 ? 'stock' : 'stocks'}`}>
            <p className="caption">{TAG_WORDS[tag].rule}.</p>
            <ul className="matches">{rows.map(row)}</ul>
          </Card>
        ))}
      </div>
      <p className="caption">The most traded stocks come first. A stock picked from today&rsquo;s scan was not picked on the past days, so a past run with it (on Results) can look better than it would have been.</p>
    </>
  );
}
