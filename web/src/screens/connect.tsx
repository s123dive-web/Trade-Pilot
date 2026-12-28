import { useEffect, useState, type ReactNode } from 'react';
import type { Mode } from '../../../core/types.ts';
import type { ConnectState, Settings } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { KiteLoginButton } from '../kite-login.tsx';
import { Banner, Card, Failed, Icon, Loading } from '../ui.tsx';

export function Connect({ version, mode }: { version: string; mode: Mode }) {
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
  const startPaper = () =>
    ask('paper', async () => {
      await api('/api/mode', 'POST', { mode: 'PAPER' });
      location.hash = 'today';
    });

  return (
    <>
      <h1>Connect</h1>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="connection status" />}
      {problem && <Banner tone="bad" title="That did not work">{problem}</Banner>}
      {data && (
        <>
          <NextStep data={data} mode={mode} busy={busy === 'paper'} startPaper={() => void startPaper()} />
          <Card title="What PAPER and LIVE need">
            <ul className="checks">
              <Check name="Charges file" ok={data.charges.ok}>{data.charges.text}</Check>
              <Check name="Holidays file" ok={data.holidays.ok}>{data.holidays.text}</Check>
              <Check name="Zerodha login" ok={data.kite.loggedIn}>{data.kite.text}</Check>
              <Check name="Live prices" ok={data.feed.ok}>{data.feed.text}</Check>
            </ul>
            {data.feed.stopped.length > 0 && <ul className="caption">{data.feed.stopped.map((s) => <li key={s}>{s}</li>)}</ul>}
            {data.kite.loggedIn && <button disabled={busy !== null} onClick={() => void ask('out', () => api('/api/kite/logout', 'POST'))}>{busy === 'out' ? 'Logging out…' : 'Log out of Zerodha'}</button>}
          </Card>
          <Card title="Backup" note="Journal and results">
            <ul className="checks"><Check name="Daily copy" ok={data.backup.ok}>{data.backup.text}</Check></ul>
            <p className="caption">A copy on this computer does not help if the computer is lost. Now and then, put one on another device. Zerodha logins are left out of it.</p>
          </Card>
          <Card title="Static IP" note="Needed for LIVE only">
            <ul className="checks"><Check name="Server address" ok={data.staticIp.ok}>{data.staticIp.text}</Check></ul>
            <StaticIp key={data.staticIp.recorded} recorded={data.staticIp.recorded} busy={busy !== null} save={(ip) => ask('ip', () => api<{ settings: Settings }>('/api/settings', 'PUT', { section: 'server', values: { static_ip: ip } }))} />
            <button disabled={busy !== null} onClick={() => void ask('check', () => api('/api/ip-check', 'POST'))}>{busy === 'check' ? 'Checking…' : 'Check the server address'}</button>
          </Card>
        </>
      )}
    </>
  );
}

/** The first thing that is not done yet, and only that. */
function NextStep({ data, mode, busy, startPaper }: { data: ConnectState; mode: Mode; busy: boolean; startPaper: () => void }) {
  if (!data.charges.ok || !data.holidays.ok) {
    const [file, from] = data.charges.ok ? ['config/holidays.json', 'the NSE and BSE holiday lists'] : ['config/charges.json', 'zerodha.com/charges'];
    return <Card title={`Next: update ${file}`}><p>This is done on the server, not here. Take the values from {from}, then restart TradePilot.</p></Card>;
  }
  if (!data.kite.configured) {
    return <Card title="Next: add your Kite keys"><p>Set KITE_API_KEY and KITE_API_SECRET in the .env file on the server, then restart TradePilot. They never go in this page.</p></Card>;
  }
  if (!data.kite.loggedIn) {
    return (
      <Card title="Next: log in for today">
        <KiteLoginButton />
        <p className="caption">You log in on Zerodha’s own page. TradePilot never sees your password, PIN or TOTP.</p>
      </Card>
    );
  }
  if (mode === 'REPLAY') {
    return (
      <Card title="Next: start PAPER">
        <p>Live prices, virtual money. No real order can be placed.</p>
        <button className="main" disabled={busy} onClick={startPaper}>{busy ? 'Starting…' : 'Start PAPER'}</button>
      </Card>
    );
  }
  return <Card title={`${mode} is on`}><p>Nothing to do here until the next login. The session ends at 06:00 IST.</p><a className="button main" href="#today">See Today</a></Card>;
}

function StaticIp({ recorded, busy, save }: { recorded: string; busy: boolean; save: (ip: string) => Promise<void> }) {
  const [ip, setIp] = useState(recorded);
  return (
    <div className="inline">
      <label>
        Your static IP
        <input inputMode="text" autoComplete="off" spellCheck={false} value={ip} onChange={(e) => setIp(e.target.value)} />
      </label>
      <button disabled={busy || ip.trim() === recorded} onClick={() => void save(ip.trim())}>Save IP</button>
    </div>
  );
}

function Check({ name, ok, children }: { name: string; ok: boolean | null; children: ReactNode }) {
  return (
    <li className={`status ${ok === null ? 'flat' : ok ? 'good' : 'warn'}`}>
      <Icon name={ok === null ? 'info' : ok ? 'check' : 'warn'} />
      <span><strong>{name}{ok !== null && (ok ? ': ready' : ': not ready')}</strong><br />{children}</span>
    </li>
  );
}
