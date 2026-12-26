import { useEffect, useState, type ReactNode } from 'react';
import type { ConnectState, Settings } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { Banner, Card, Failed, Icon, Loading } from '../ui.tsx';

export function Connect({ version }: { version: string }) {
  const { data, error, loading, reload } = useApi<ConnectState>('/api/connect');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    reload();
  }, [version, reload]);

  const ask = async (name: string, work: () => Promise<unknown>) => {
    setBusy(name);
    setProblem(null);
    try {
      await work();
      reload();
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(null);
  };
  // The login itself happens on Zerodha's own page (S4).
  const logIn = async () => {
    const { url } = await api<{ url: string }>('/api/kite/login-url', 'POST');
    location.assign(url);
  };

  return (
    <>
      <h1>Connect</h1>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="connection status" />}
      {problem && <Banner tone="bad" title="That did not work">{problem}</Banner>}
      {data && (
        <>
          <Card title="Zerodha session">
            <Status ok={data.kite.loggedIn}>{data.kite.text}</Status>
            {data.kite.loggedIn ? (
              <button disabled={busy !== null} onClick={() => void ask('out', () => api('/api/kite/logout', 'POST'))}>{busy === 'out' ? 'Logging out…' : 'Log out of Zerodha'}</button>
            ) : (
              <>
                <button className="main" disabled={busy !== null || !data.kite.configured} onClick={() => void ask('in', logIn)}>{busy === 'in' ? 'Opening Zerodha…' : 'Log in to Zerodha'}</button>
                <p className="caption">You log in on Zerodha’s own page. TradePilot never sees your password, PIN or TOTP.</p>
              </>
            )}
          </Card>
          <Card title="Live prices">
            <Status ok={data.feed.ok}>{data.feed.text}</Status>
            {data.feed.stopped.length > 0 && <ul className="caption">{data.feed.stopped.map((s) => <li key={s}>{s}</li>)}</ul>}
          </Card>
          <Card title="Charges file"><Status ok={data.charges.ok}>{data.charges.text}</Status></Card>
          <Card title="Holidays file"><Status ok={data.holidays.ok}>{data.holidays.text}</Status></Card>
          <Card title="Static IP" note="Needed for LIVE only">
            <Status ok={data.staticIp.ok}>{data.staticIp.text}</Status>
            <StaticIp key={data.staticIp.recorded} recorded={data.staticIp.recorded} busy={busy !== null} save={(ip) => ask('ip', () => api<{ settings: Settings }>('/api/settings', 'PUT', { section: 'server', values: { static_ip: ip } }))} />
            <button disabled={busy !== null} onClick={() => void ask('check', () => api('/api/ip-check', 'POST'))}>{busy === 'check' ? 'Checking…' : 'Check the server address'}</button>
          </Card>
        </>
      )}
    </>
  );
}

function StaticIp({ recorded, busy, save }: { recorded: string; busy: boolean; save: (ip: string) => Promise<void> }) {
  const [ip, setIp] = useState(recorded);
  return (
    <div className="inline">
      <label>
        Your static IP
        <input inputMode="decimal" autoComplete="off" value={ip} onChange={(e) => setIp(e.target.value)} />
      </label>
      <button disabled={busy || ip.trim() === recorded} onClick={() => void save(ip.trim())}>Save</button>
    </div>
  );
}

function Status({ ok, children }: { ok: boolean | null; children: ReactNode }) {
  return (
    <p className={`status ${ok === null ? 'flat' : ok ? 'good' : 'warn'}`}>
      <Icon name={ok === null ? 'info' : ok ? 'check' : 'warn'} />
      <span>{ok !== null && <strong>{ok ? 'Ready. ' : 'Not ready. '}</strong>}{children}</span>
    </p>
  );
}
