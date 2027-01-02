import { useEffect } from 'react';
import { shortTime } from '../../../core/time.ts';
import type { AppState, FilingsPage } from '../../../server/api-types.ts';
import { useApi } from '../api.ts';
import { Card, Empty, Failed, Icon, Loading } from '../ui.tsx';

const NSE_PAGE = 'https://www.nseindia.com/companies-listing/corporate-filings-announcements';
const LOOK_MS = 60_000;

/** O21 item 6. The texts come from outside the app, so they are only ever shown as plain text. */
export function Filings({ state }: { state: AppState }) {
  // The sample days have no filings.
  return state.mode === 'REPLAY' ? null : <Listed version={state.watchlist} />;
}

function Listed({ version }: { version: number }) {
  const { data, error, loading, reload } = useApi<FilingsPage>('/api/filings');
  useEffect(() => {
    reload();
    const t = setInterval(reload, LOOK_MS);
    return () => clearInterval(t);
  }, [version, reload]);
  // Only stocks have filings. With indices alone there is nothing to show.
  if (data?.watched === 0) return null;
  const nse = <a href={NSE_PAGE} target="_blank" rel="noreferrer">Open NSE&rsquo;s own page</a>;
  return (
    <Card title="Filings for your watchlist" note={data?.readAt ? `Read ${shortTime(data.readAt)}` : undefined}>
      {loading && <Loading what="filings" />}
      {error && <Failed error={error} retry={reload} />}
      {data && data.broken.length > 0 && (
        <p className="caution"><Icon name="warn" size={16} /><span>{data.broken.map((b) => <span key={b.name}>{b.name}: not readable since {shortTime(b.since)} ({b.why}). </span>)}{nse}</span></p>
      )}
      {data && data.items.length === 0 && (data.readAt === null
        ? <Empty title="Not read yet">The app reads NSE&rsquo;s lists every 15 minutes from 08:00 to 18:00 on market days.</Empty>
        : <Empty title="No filing seen">Nothing new from your {data.watched} watched {data.watched === 1 ? 'stock' : 'stocks'} in NSE&rsquo;s lists.</Empty>)}
      {data && data.items.length > 0 && (
        <ul className="filings scroll" tabIndex={0} aria-label="Filings, newest first">
          {data.items.map((f) => (
            <li key={f.id}>
              <div><strong>{f.symbol}</strong><span className={f.tag === 'results' ? 'tag' : 'tag quiet'}>{f.tag}</span><time>{shortTime(f.ts)}</time></div>
              <p>{f.title}</p>
              {f.text && f.text !== f.title && <small>{f.text}</small>}
              {f.link && <a href={f.link} target="_blank" rel="noreferrer">Open the filing<span className="sr"> of {f.symbol}</span></a>}
            </li>
          ))}
        </ul>
      )}
      {data && data.unmatched.length > 0 && <small>Not found in NSE&rsquo;s list of companies, so no filing can be matched: {data.unmatched.join(', ')}.</small>}
      {data && <small>NSE&rsquo;s lists hold only the newest filings. One that came while the app was off can be missing here.</small>}
    </Card>
  );
}
