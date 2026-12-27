import { useCallback, useEffect, useState } from 'react';
import type { AppState } from '../../server/api-types.ts';
import { api, session, useLiveState } from './api.ts';
import { KiteLoginButton } from './kite-login.tsx';
import { Connect } from './screens/connect.tsx';
import { Journal } from './screens/journal.tsx';
import { KiteReturn } from './screens/kite-return.tsx';
import { Login } from './screens/login.tsx';
import { ResultsScreen } from './screens/results.tsx';
import { SettingsScreen } from './screens/settings.tsx';
import { Today } from './screens/today.tsx';
import { Banner, Failed, Icon, Loading, type IconName } from './ui.tsx';

const TABS = ['today', 'journal', 'results', 'connect', 'settings'] as const;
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
      <Header state={state} />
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

function Header({ state }: { state: AppState | null }) {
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
        <span className="brand">TradePilot</span>
        {state && <span className={`badge ${state.mode.toLowerCase()}`}>{state.mode}</span>}
        {/* D17: on is one tap, off asks first. */}
        <button className={`kill ${on ? 'on' : ''}`} disabled={busy} aria-pressed={on} onClick={() => (on ? setAsking(true) : void kill(true))}>
          <Icon name="stop" size={18} />
          {busy ? 'Working…' : on ? 'Kill switch is ON' : 'Kill switch'}
        </button>
      </div>
      {state && <p className="mode-label">{state.label}</p>}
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
