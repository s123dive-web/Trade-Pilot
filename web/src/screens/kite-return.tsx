import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Banner, Loading } from '../ui.tsx';

/** Zerodha sends the browser here after login (D20). The one-time values leave the address bar at once. */
export function KiteReturn({ onDone }: { onDone: () => void }) {
  const [asked] = useState(() => new URLSearchParams(location.search));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    history.replaceState(null, '', '/#connect');
    const requestToken = asked.get('request_token');
    if (asked.get('status') !== 'success' || !requestToken) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the address once, on arrival
      setProblem('Zerodha did not confirm the login.');
      return;
    }
    api('/api/kite/session', 'POST', { requestToken, state: asked.get('state') }).then(onDone, (err: Error) => setProblem(err.message));
  }, [asked, onDone]);
  return (
    <main className="alone">
      {problem ? (
        <Banner tone="bad" title="The Zerodha login did not finish" action={<button className="main" onClick={onDone}>Back to Connect</button>}>
          {problem} Start the login again from the Connect screen.
        </Banner>
      ) : (
        <Loading what="your Zerodha session" />
      )}
    </main>
  );
}
