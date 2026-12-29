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
    <div className="connect">
      <h1>Connect</h1>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="connection status" />}
      {problem && <Banner tone="bad" title="That did not work">{problem}</Banner>}
      {data && (
        <>
          <section className="card preflight">
            <NextStep data={data} mode={mode} busy={busy === 'paper'} startPaper={() => void startPaper()} />
            <ol className="route" aria-label="What PAPER and LIVE need">
              <Stop name="Charges file" ok={data.charges.ok}>{data.charges.text}</Stop>
              <Stop name="Holidays file" ok={data.holidays.ok}>{data.holidays.text}</Stop>
              <Stop name="Zerodha login" ok={data.kite.loggedIn}>{data.kite.text}</Stop>
              <Stop name="Live prices" ok={data.feed.ok}>{data.feed.text}</Stop>
            </ol>
            {data.feed.stopped.length > 0 && <ul className="caption stopped">{data.feed.stopped.map((s) => <li key={s}>{s}</li>)}</ul>}
            {data.kite.loggedIn && <button className="plain-button out" disabled={busy !== null} onClick={() => void ask('out', () => api('/api/kite/logout', 'POST'))}>{busy === 'out' ? 'Logging out…' : 'Log out of Zerodha'}</button>}
          </section>
          <Card title="Backup" note="Journal and results">
            <Check name="Daily copy" ok={data.backup.ok}>{data.backup.text}</Check>
            <p className="caption">A copy on this computer does not help if the computer is lost. Now and then, put one on another device. Zerodha logins are left out of it.</p>
          </Card>
          <Card title="Static IP" note="Needed for LIVE only">
            <Check name="Server address" ok={data.staticIp.ok}>{data.staticIp.text}</Check>
            <StaticIp key={data.staticIp.recorded} recorded={data.staticIp.recorded} busy={busy !== null} save={(ip) => ask('ip', () => api<{ settings: Settings }>('/api/settings', 'PUT', { section: 'server', values: { static_ip: ip } }))} />
            <button disabled={busy !== null} onClick={() => void ask('check', () => api('/api/ip-check', 'POST'))}>{busy === 'check' ? 'Checking…' : 'Check the server address'}</button>
          </Card>
        </>
      )}
    </div>
  );
}

/** The first thing that is not done yet, and only that. */
function NextStep({ data, mode, busy, startPaper }: { data: ConnectState; mode: Mode; busy: boolean; startPaper: () => void }) {
  if (!data.charges.ok || !data.holidays.ok) {
    const [file, from] = data.charges.ok ? ['config/holidays.json', 'the NSE and BSE holiday lists'] : ['config/charges.json', 'zerodha.com/charges'];
    return <Next title={`Next: update ${file}`} text={`This is done on the server, not here. Take the values from ${from}, then restart TradePilot.`} />;
  }
  if (!data.kite.configured) return <Next title="Next: add your Kite keys" text="Set KITE_API_KEY and KITE_API_SECRET in the .env file on the server, then restart TradePilot. They never go in this page." />;
  if (!data.kite.loggedIn) return <Next title="Next: log in for today" text="You log in on Zerodha’s own page. TradePilot never sees your password, PIN or TOTP."><KiteLoginButton /></Next>;
  if (mode === 'REPLAY') return <Next title="Next: start PAPER" text="Live prices, virtual money. No real order can be placed."><button className="main" disabled={busy} onClick={startPaper}>{busy ? 'Starting…' : 'Start PAPER'}</button></Next>;
  return <Next title={`${mode} is on`} text="Nothing to do here until the next login. The session ends at 06:00 IST."><a className="button main" href="#today">See Today</a></Next>;
}
function Next({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="next">
      <div><h2>{title}</h2><p>{text}</p></div>
      {children && <div className="act">{children}</div>}
    </div>
  );
}

/** One stop on the way to a trade. The line behind it is gold as far as everything is ready. */
function Stop({ name, ok, children }: { name: string; ok: boolean | null; children: ReactNode }) {
  return (
    <li className={ok === null ? 'flat' : ok ? 'good' : 'warn'}>
      <i><Icon name={ok === null ? 'dash' : ok ? 'check' : 'warn'} size={18} /></i>
      <div><strong>{name}</strong><small>{ok === null ? 'off' : ok ? 'ready' : 'not ready'}</small><p>{children}</p></div>
    </li>
  );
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
    <div className={`status ${ok === null ? 'flat' : ok ? 'good' : 'warn'}`}>
      <Icon name={ok === null ? 'info' : ok ? 'check' : 'warn'} />
      <span><strong>{name}{ok !== null && (ok ? ': ready' : ': not ready')}</strong><br />{children}</span>
    </div>
  );
}
