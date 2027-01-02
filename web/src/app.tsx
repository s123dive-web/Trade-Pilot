import { useCallback, useEffect, useState } from 'react';
import type { AppState } from '../../server/api-types.ts';
import { api, session, useLiveState } from './api.ts';
import { KiteLoginButton } from './kite-login.tsx';
import { Charts } from './screens/charts.tsx';
import { Connect } from './screens/connect.tsx';
import { Journal } from './screens/journal.tsx';
import { KiteReturn } from './screens/kite-return.tsx';
import { Login } from './screens/login.tsx';
import { ResultsScreen } from './screens/results.tsx';
import { ScanScreen } from './screens/scan.tsx';
import { SettingsScreen } from './screens/settings.tsx';
import { Numbers, Today } from './screens/today.tsx';
import { shortTime } from '../../core/time.ts';
import { Banner, Brand, Credit, Failed, Icon, Loading, Logo, type IconName } from './ui.tsx';
import { useWide } from './width.ts';

const TABS = ['today', 'charts', 'scan', 'journal', 'results', 'connect', 'settings'] as const;
export type Tab = (typeof TABS)[number];
const tabFromUrl = (): Tab => TABS.find((t) => location.hash === `#${t}`) ?? 'today';
const go = (tab: Tab): void => {
  location.hash = tab;
};

export function App() {
  const [loggedIn, setLoggedIn] = useState(true);
  const [tab, setTab] = useState<Tab>(tabFromUrl);
  const [kiteReturn, setKiteReturn] = useState(location.pathname === '/kite/callback');
  // Must stay the same function: the login page sends its one-time token once.
  const backFromKite = useCallback(() => {
    setKiteReturn(false);
    setTab('connect');
  }, []);
  const { state, connected, error } = useLiveState(loggedIn);

  useEffect(() => {
    session.onEnded = () => setLoggedIn(false);
    const onHash = (): void => {
      setTab(tabFromUrl());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const mode = state?.mode;
  useEffect(() => {
    document.title = loggedIn && mode ? `${mode}: ${tab[0]!.toUpperCase()}${tab.slice(1)} | TradePilot` : 'TradePilot';
  }, [loggedIn, mode, tab]);

  if (!loggedIn) return <Login onDone={() => setLoggedIn(true)} />;
  if (kiteReturn) return <KiteReturn onDone={backFromKite} />;
  return (
    <>
      <Header state={state} connected={connected} />
      <main>
        {state && !connected && (
          <Banner tone="warn" title="Connection to the server lost">
            These are the last numbers received. Trying again by itself. Stop-loss orders do not depend on this page.
          </Banner>
        )}
        {/* Connect itself opens with the login, so the banner would only repeat it there. */}
        {state?.conditions.filter((c) => !(c.id === 'NEEDS_LOGIN' && tab === 'connect')).map((c) => (
          <Banner key={c.id} tone={c.tone} title={c.title} action={c.id === 'NEEDS_LOGIN' ? <KiteLoginButton /> : c.goTo && c.goTo !== tab && <button onClick={() => go(c.goTo!)}>Open {c.goTo === 'connect' ? 'Connect' : 'Settings'}</button>}>
            {c.next}
          </Banner>
        ))}
        {!state ? error ? <Failed error={error} retry={() => location.reload()} /> : <Loading what="the dashboard" /> : null}
        {state && tab === 'today' && <Today state={state} />}
        {state && tab === 'charts' && <Charts state={state} />}
        {state && tab === 'scan' && <ScanScreen mode={state.mode} version={state.conditions.map((c) => c.id).join()} />}
        {state && tab === 'journal' && <Journal version={state.feed[0]?.id ?? 0} mode={state.mode} />}
        {state && tab === 'results' && <ResultsScreen version={state.closed.length} mode={state.mode} />}
        {state && tab === 'connect' && <Connect mode={state.mode} version={`${state.mode} ${state.feed[0]?.id} ${state.conditions.map((c) => c.id).join()}`} />}
        {state && tab === 'settings' && <SettingsScreen mode={state.mode} onLogOut={() => setLoggedIn(false)} />}
      </main>
      <nav aria-label="Screens">
        {TABS.map((t) => (
          <a key={t} href={`#${t}`} aria-current={t === tab ? 'page' : undefined}>
            <Icon name={t satisfies IconName} />
            {t[0]!.toUpperCase() + t.slice(1)}
          </a>
        ))}
      </nav>
    </>
  );
}

/** One word for what the app is doing. The banners say what to do about it. */
function doing(state: AppState, connected: boolean): { word: string; lit: boolean } {
  const { replay, conditions } = state;
  if (!connected) return { word: 'no connection', lit: false };
  if (state.kill.on) return { word: 'stopped', lit: false };
  if (replay) return replay.running ? { word: 'playing', lit: true } : { word: replay.index >= replay.total ? 'finished' : 'ready', lit: false };
  if (conditions.some((c) => c.id === 'MARKET_CLOSED')) return { word: 'market closed', lit: false };
  if (conditions.some((c) => c.tone !== 'info')) return { word: 'needs a look', lit: false };
  return { word: 'running', lit: true };
}

function Header({ state, connected }: { state: AppState | null; connected: boolean }) {
  const wide = useWide();
  const now = state && doing(state, connected);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const on = state?.kill.on ?? false;
  const kill = async (next: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/kill', 'POST', { on: next });
      setAsking(false);
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <header className="top">
      <div className="bar">
        <div className="who">
          <Logo />
          <Brand />
          {state && <span className={`badge ${state.mode.toLowerCase()}`}>{state.mode}</span>}
        </div>
        <Credit />
        {state && now && (
          <p className="doing">
            <i className={now.lit ? 'lit' : ''} />
            <span>{now.word}</span>
            {/* In REPLAY this is the time of the sample day, so it waits for the first candle. */}
            {(!state.replay || state.replay.index > 0) && <time>{shortTime(state.now)}</time>}
            <span className="mode-label">{state.label}</span>
          </p>
        )}
        {state && wide && <Numbers state={state} />}
        {/* D17: on is one tap, off asks first. */}
        <button className={`kill ${on ? 'on' : ''}`} disabled={busy} aria-pressed={on} onClick={() => (on ? setAsking(true) : void kill(true))}>
          <Icon name="stop" size={18} />
          {busy ? 'Working…' : on ? 'Kill switch is ON' : 'Kill switch'}
        </button>
      </div>
      {asking && on && (
        <div className="ask" role="dialog" aria-label="Turn the kill switch off">
          <p>Turn the kill switch off? New trades can start again.</p>
          <button className="main" disabled={busy} onClick={() => void kill(false)}>Turn off</button>
          <button onClick={() => setAsking(false)}>Keep it on</button>
        </div>
      )}
      {problem && <p className="problem" role="alert">The kill switch did not change. {problem}</p>}
    </header>
  );
}
