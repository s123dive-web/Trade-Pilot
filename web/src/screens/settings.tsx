import { useEffect, useState, type ReactNode } from 'react';
import { limitsText, type LimitsInRupees } from '../../../core/limits-in-rupees.ts';
import { LIMITS, LIVE_LIMITS, SIGNAL } from '../../../core/setting-names.ts';
import type { Mode } from '../../../core/types.ts';
import type { AiInfo, IndexName, LiveInfo, SettingErrors, Settings, SettingsPage, StrategySets, StrategyValues } from '../../../server/api-types.ts';
import { api, ApiError, useApi } from '../api.ts';
import { Banner, Card, Failed, Icon, Loading } from '../ui.tsx';

/** O11: what the limits mean in rupees, so a percentage is never a surprise. The server works it out. */
function InRupees({ r }: { r: LimitsInRupees }) {
  const t = limitsText(r);
  return (
    <div className="in-rupees">
      <p>{t.risk}</p>
      <p>{t.worst}</p>
      {t.warning && <p className="caution"><Icon name="warn" size={16} /><span><strong>Warning.</strong> {t.warning}</span></p>}
      <p>{t.breakEven}</p>
      <p>{t.kept}</p>
    </div>
  );
}

/** What fills in some values by itself, or null. */
const setBy = (s: Settings): string | null => (s.strategy.both ? 'Each of the two sets brings' : s.strategy.switchDaily ? 'The daily switch sets' : null);

export function SettingsScreen({ mode, onLogOut }: { mode: Mode; onLogOut: () => void }) {
  const { data, error, loading, reload, set } = useApi<SettingsPage>('/api/settings');
  return (
    <>
      <h1>Settings</h1>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="settings" />}
      {data && (
        <>
          <ModeCard mode={mode} />
          <Watchlist value={data.watchlist} onSaved={set} />
          <NumbersCard title="PAPER limits" note="Virtual money" section="paper" fields={LIMITS} value={data.paper} onSaved={set} short={<InRupees r={data.inRupees.paper} />} locked={setBy(data) ? { fields: OPTION_LIMITS.map(([k]) => k), why: `${setBy(data)} the stop-loss and target for options. You can change the rest.` } : undefined} />
          <NumbersCard title="Strategy values" note="Unproven. REPLAY ignores changes here" section="signal" fields={SIGNAL} value={data.signal} onSaved={set} top={<StrategyChoice now={data} onSaved={set} />} locked={data.strategy.both ? { fields: SIGNAL.map(([k]) => k), why: 'There is nothing to type here. Both sets are in use, and these are the default ones. To use your own values, first press "Use default values" or "Use tuned values" above.' } : data.strategy.switchDaily ? { fields: SIGNAL.map(([k]) => k), why: 'There is nothing to type here. The daily switch fills these in, and it moves to the default values by itself. To use your own values, first press "Use default values" or "Use tuned values" above.' } : undefined}>
            <p className="caption">Every position closes at 15:10 IST. That time cannot be changed.</p>
          </NumbersCard>
          <PaperTestsCard value={data.tests} onSaved={set} />
          <AiCard value={data.ai} onSaved={set} />
          <NumbersCard title="LIVE limits" note="No defaults: enter your own" section="live" fields={LIVE_LIMITS} value={data.live} onSaved={set} short={data.inRupees.live ? <InRupees r={data.inRupees.live} /> : <p className="caption">Not filled in yet. LIVE stays locked until every field has a value.</p>}>
            <p className="caption">While LIVE is on, and for the rest of a day with a LIVE trade, you can make these limits stricter but not looser.</p>
          </NumbersCard>
          <LiveSwitch mode={mode} />
        </>
      )}
      <LogOut onDone={onLogOut} />
    </>
  );
}

function ModeCard({ mode }: { mode: Mode }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (next: Mode) => {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/mode', 'POST', { mode: next });
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <Card title="Mode">
      <div className="tabs" role="group" aria-label="Mode">
        <button aria-pressed={mode === 'REPLAY'} disabled={busy} onClick={() => mode !== 'REPLAY' && void pick('REPLAY')}>REPLAY</button>
        <button aria-pressed={mode === 'PAPER'} disabled={busy} onClick={() => mode !== 'PAPER' && void pick('PAPER')}>PAPER</button>
        <button aria-pressed={mode === 'LIVE'} disabled={busy} onClick={() => document.getElementById('live-switch')?.scrollIntoView()}>LIVE</button>
      </div>
      <p className="caption">REPLAY plays made-up sample candles. PAPER uses live prices and virtual money. LIVE uses real money and is switched on at the bottom of this screen.</p>
      {problem && <Banner tone="warn" title="The mode did not change">{problem}</Banner>}
    </Card>
  );
}

function LogOut({ onDone }: { onDone: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Card title="This device">
      <p className="caption">Logging out here does not stop trading. The kill switch does.</p>
      <button onClick={() => void api('/api/logout', 'POST').then(onDone, (err: Error) => setProblem(err.message))}>Log out of TradePilot</button>
      {problem && <p className="problem" role="alert">{problem}</p>}
    </Card>
  );
}

const RECHECK_MS = 5000;

/** O7: the server works out all seven checks. This card only shows them and sends what the owner typed. */
function LiveSwitch({ mode }: { mode: Mode }) {
  const { data, error, loading, reload } = useApi<LiveInfo>('/api/live');
  const [phrase, setPhrase] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    reload();
    const t = setInterval(reload, RECHECK_MS);
    return () => clearInterval(t);
  }, [mode, reload]);
  const ask = async (body: { mode: Mode; phrase?: string }) => {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/mode', 'POST', body);
      setPhrase('');
    } catch (err) {
      setProblem((err as Error).message);
    }
    reload();
    setBusy(false);
  };
  const on = mode === 'LIVE';
  return (
    <div id="live-switch">
      <Card title="Live switch" note={on ? 'On: real money' : data?.ready ? 'Ready' : 'Locked'}>
        <p>In LIVE the app places real orders on your Zerodha account. You can lose real money. All seven must be true:</p>
        {loading && <Loading what="the live checks" />}
        {error && <Failed error={error} retry={reload} />}
        <ol className="gates">
          {data?.checks.map((c) => (
            <li key={c.id}><Icon name={c.pass ? 'check' : 'cross'} size={14} /><span><strong>{c.id} {c.name}</strong><span className="sr"> {c.pass ? 'done' : 'not done'}.</span> {c.detail}</span></li>
          ))}
        </ol>
        {!on && data?.ready && (
          <form
            className="fields"
            onSubmit={(e) => {
              e.preventDefault();
              void ask({ mode: 'LIVE', phrase });
            }}
          >
            <label>
              Type {data.phrase} to switch on
              <input value={phrase} autoComplete="off" autoCapitalize="characters" spellCheck={false} onChange={(e) => setPhrase(e.target.value)} />
            </label>
            <button className="danger" disabled={busy || phrase !== data.phrase}>Switch to LIVE</button>
          </form>
        )}
        {on && <button disabled={busy} onClick={() => void ask({ mode: 'PAPER' })}>Go back to PAPER</button>}
        {problem && <Banner tone="warn" title="The mode did not change">{problem}</Banner>}
        <p className="caption">LIVE ends by itself at 06:00 IST every day.</p>
      </Card>
    </div>
  );
}

type Saved = (s: SettingsPage) => void;

/** before: the saved values, for Undo. show: puts values back into the form. */
function useSave(section: keyof Settings, onSaved: Saved, before: unknown, show: (values: never) => void) {
  const [undoTo, setUndoTo] = useState<{ values: unknown } | null>(null);
  const [errors, setErrors] = useState<SettingErrors>({});
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (values: unknown, undoing = false) => {
    setBusy(true);
    setNote(null);
    setUndoTo(null);
    setErrors({});
    try {
      const r = await api<{ settings: SettingsPage }>('/api/settings', 'PUT', { section, values });
      onSaved(r.settings);
      setNote(undoing ? 'Put back' : 'Saved');
      if (undoing) show(values as never);
      else setUndoTo({ values: before });
    } catch (err) {
      const said = err instanceof ApiError ? (err.body as { errors?: SettingErrors } | null)?.errors : undefined;
      setErrors(said ?? {});
      setNote(said ? 'Not saved. Fix the marked fields.' : `Not saved. ${(err as Error).message}`);
    }
    setBusy(false);
  };
  const touched = () => {
    setNote(null);
    setUndoTo(null);
  };
  return { errors, note, busy, save, touched, undo: undoTo && (() => void save(undoTo.values, true)) };
}

function SaveBar({ s, what, onSave }: { s: ReturnType<typeof useSave>; what: string; onSave: () => void }) {
  return (
    <div className="save">
      <button disabled={s.busy} onClick={onSave}>{s.busy ? 'Saving…' : `Save ${what}`}</button>
      {s.note && <span role="status">{s.note}</span>}
      {s.undo && <button className="plain-button" onClick={s.undo}>Undo</button>}
    </div>
  );
}

/** "2,00,000", "₹500" and "2%" are numbers too. Text that is not a number goes to the server as it is, which refuses it. As null it would empty a LIVE limit. */
function readNumber(text: string): number | string | null {
  const clean = text.replace(/[₹%,\s]/g, '');
  if (clean === '') return text.trim() === '' ? null : text;
  return Number.isNaN(Number(clean)) ? text : Number(clean);
}

function NumbersCard<S extends 'paper' | 'live' | 'signal'>(p: {
  title: string; note: string; section: S; fields: [keyof Settings[S] & string, string][]; value: Settings[S]; onSaved: Saved; short?: ReactNode; top?: ReactNode; children?: ReactNode;
  /** Fields something else fills in. When that is all of them, there is no Save button. */
  locked?: { fields: string[]; why: string } | undefined;
}) {
  const asText = (v: Settings[S]): Record<string, string> => Object.fromEntries(p.fields.map(([k]) => [k, v[k] === null ? '' : String(v[k])]));
  const [form, setForm] = useState(() => asText(p.value));
  const s = useSave(p.section, p.onSaved, p.value, (v: Settings[S]) => setForm(asText(v)));
  const typed = (k: string) => (k.startsWith('entry_') ? form[k] : readNumber(form[k]!));
  const values = () => Object.fromEntries(p.fields.map(([k]) => [k, typed(k)]));
  // Another card can change these values (D55). Only the fields that changed are refreshed, so nothing half typed is lost.
  const [seen, setSeen] = useState(p.value);
  if (seen !== p.value) {
    setSeen(p.value);
    const changed = p.fields.map(([k]) => k).filter((k) => seen[k] !== p.value[k] && typed(k) !== p.value[k]);
    if (changed.length > 0) {
      const now = asText(p.value);
      setForm({ ...form, ...Object.fromEntries(changed.map((k) => [k, now[k]!])) });
      s.touched();
    }
  }
  return (
    <Card title={p.title} note={p.note}>
      {p.short}
      {p.top}
      <details>
        <summary>Show and change</summary>
        {p.locked && <p>{p.locked.why}</p>}
        <div className="fields">
          {p.fields.map(([k, label]) => (
            <label key={k}>
              {label}
              <input
                inputMode={k.startsWith('entry_') ? 'text' : 'decimal'} value={form[k]} disabled={p.locked?.fields.includes(k)} aria-invalid={k in s.errors} aria-describedby={k in s.errors ? `${p.section}-${k}` : undefined}
                onChange={(e) => {
                  setForm({ ...form, [k]: e.target.value });
                  s.touched();
                }}
              />
              {s.errors[k] && <span className="problem" id={`${p.section}-${k}`}>{s.errors[k]}</span>}
            </label>
          ))}
        </div>
        {p.children}
        {p.fields.some(([k]) => !p.locked?.fields.includes(k)) && <SaveBar s={s} what={p.title} onSave={() => void s.save(values())} />}
      </details>
    </Card>
  );
}

const OPTION_LIMITS: [keyof StrategyValues['paper'], string][] = [['stop_loss_pct_options', 'PAPER options: stop-loss (%)'], ['target_pct_options', 'PAPER options: target (%)']];
const flat = (v: StrategyValues): Record<string, string> => Object.fromEntries([...SIGNAL.map(([k]) => [k, String(v.signal[k])]), ...OPTION_LIMITS.map(([k]) => [k, String(v.paper[k])])]);
const same = (a: StrategyValues, b: StrategyValues): boolean => JSON.stringify(flat(a)) === JSON.stringify(flat(b));
const NAMES = { default: 'Default values', tuned: 'Tuned values', own: 'Your own values', switch: 'Tuned values, then default values', both: 'Default and tuned values, side by side' };
const howUsed = (s: Settings) => (s.strategy.both ? 'both' : s.strategy.switchDaily ? 'switch' : null);
const SWITCH_LOOK_MS = 30_000;

/** D55, D59 and D78: two ready sets, one after the other each day, or both at once. One tap each. The server fills in the values. */
function StrategyChoice({ now, onSaved }: { now: Settings; onSaved: Saved }) {
  const { data: sets, error, loading, reload } = useApi<StrategySets>('/api/settings/strategy');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [last, setLast] = useState<{ before: Settings; after: Settings; note: string; undo: boolean } | null>(null);
  const switching = now.strategy.switchDaily;
  // The server moves to the other set by itself, so the values on this screen are read again.
  useEffect(() => {
    if (!switching) return;
    const t = setInterval(() => void api<SettingsPage>('/api/settings').then(onSaved, () => undefined), SWITCH_LOOK_MS);
    return () => clearInterval(t);
  }, [switching, onSaved]);
  if (loading) return <Loading what="the two sets of values" />;
  if (!sets) return <Failed error={error ?? 'The two sets of values did not load.'} retry={reload} />;
  const right = same(now, sets.default) ? 'default' : sets.tuned && same(now, sets.tuned) ? 'tuned' : 'own';
  const inUse = howUsed(now) ?? right;
  const until = sets.tuned?.signal.entry_to;
  /** back: what Undo returns to. */
  const use = async (which: keyof typeof NAMES, back?: Settings) => {
    setBusy(true);
    setProblem(null);
    try {
      const { settings } = await api<{ settings: SettingsPage }>('/api/settings/strategy', 'POST', { use: which, values: back });
      onSaved(settings);
      setLast({ before: now, after: settings, note: back ? 'Put back.' : 'Saved. New signals use these.', undo: !back });
    } catch (err) {
      setLast(null);
      setProblem((err as Error).message);
    }
    setBusy(false);
  };
  // Values changed somewhere else since then: an old Undo would take those away.
  const said = last && howUsed(last.after) === howUsed(now) && (switching || same(last.after, now)) ? last : null;
  const [d, t] = [flat(sets.default), sets.tuned && flat(sets.tuned)];
  return (
    <div className="choice">
      <p>In use: <strong>{NAMES[inUse]}</strong></p>
      <div className="tabs sets" role="group" aria-label="Strategy values in use">
        <button aria-pressed={inUse === 'default'} disabled={busy} onClick={() => inUse !== 'default' && void use('default')}>Use default values</button>
        {sets.tuned && <button aria-pressed={inUse === 'tuned'} disabled={busy} onClick={() => inUse !== 'tuned' && void use('tuned')}>Use tuned values</button>}
        {sets.tuned && <button aria-pressed={inUse === 'switch'} disabled={busy} onClick={() => inUse !== 'switch' && void use('switch')}>Use tuned until {until}, then default</button>}
        {sets.tuned && <button aria-pressed={inUse === 'both'} disabled={busy} onClick={() => inUse !== 'both' && void use('both')}>Use both side by side</button>}
      </div>
      <div className="save" role="status">
        {said ? said.note : inUse === 'switch' ? `Right now: ${NAMES[right].toLowerCase()}.` : 'Trades already open keep their stop-loss and target.'}
        {said?.undo && <button className="plain-button" disabled={busy} onClick={() => void use(howUsed(said.before) ?? 'own', said.before)}>Undo</button>}
      </div>
      {inUse === 'switch' && until && <p className="caption">Every day starts on the tuned values. After the {until} check, the default values take over once all trades opened before then have closed. PAPER only: LIVE stays locked while this is on.</p>}
      {inUse === 'both' && until && <p className="caption">Each set takes its own trades, so both can hold the same instrument. The tuned set takes new trades until {until}. Capital, open positions, trades per day and the daily loss limit are shared. Results shows each set apart. PAPER only: LIVE stays locked while this is on.</p>}
      <p className="caption">Another set starts the PAPER count for LIVE again. Going back brings the old count back.</p>
      {problem && <Banner tone="warn" title="The values did not change">{problem}</Banner>}
      {!sets.tuned && <Banner tone="info" title="The tuned values cannot be used">config/strategy-tuned.json is missing or has a wrong value. The default values still work.</Banner>}
      {sets.tuned && t && (
        <>
          {sets.tuned.about.map((line) => <p key={line} className="caption">{line}</p>)}
          <details>
            <summary>Compare the two sets</summary>
            <table>
              <thead><tr><th>Value</th><th>Default</th><th>Tuned</th></tr></thead>
              <tbody>
                {[...SIGNAL, ...OPTION_LIMITS].filter(([k]) => d[k] !== t[k]).map(([k, label]) => <tr key={k}><td>{label}</td><td>{d[k]}</td><td>{t[k]}</td></tr>)}
              </tbody>
            </table>
            <p className="caption">All other values are the same. These buttons never change LIVE limits, or your PAPER capital, risk and daily loss limit.</p>
            <ul className="notes">{sets.tuned.limits.map((line) => <li key={line}>{line}</li>)}</ul>
          </details>
        </>
      )}
    </div>
  );
}

/** O13. The server refuses what cannot be on now and says why next to the switch. */
function PaperTestsCard({ value, onSaved }: { value: Settings['tests']; onSaved: Saved }) {
  const [form, setForm] = useState(value);
  const s = useSave('tests', onSaved, value, (v: Settings['tests']) => setForm(v));
  const put = (change: Partial<Settings['tests']>) => {
    setForm({ ...form, ...change });
    s.touched();
  };
  const problem = (k: keyof Settings['tests']) => s.errors[k] && <span className="problem" id={`tests-${k}`}>{s.errors[k]}</span>;
  const about = (k: keyof Settings['tests']) => ({ 'aria-invalid': k in s.errors, 'aria-describedby': k in s.errors ? `tests-${k}` : undefined });
  const on = value.pause_on ? `midday pause, ${value.pause_from} to ${value.pause_to}` : value.vwap_exit_on ? 'VWAP exit for stocks' : null;
  return (
    <Card title="PAPER tests" note="Unproven. One at a time">
      <p>In use: <strong>{on ?? 'no test'}</strong></p>
      <p className="caption">A test changes PAPER trades only. Its trades are marked, shown apart in Results, and do not count for LIVE.</p>
      <label className="tick">
        <input type="checkbox" checked={form.pause_on} {...about('pause_on')} onChange={(e) => put({ pause_on: e.target.checked })} />
        Midday pause: no new trades between two times
      </label>
      {problem('pause_on')}
      <div className="fields pair">
        {([['pause_from', 'Pause from (IST)', '11:30'], ['pause_to', 'Pause until (IST)', '13:00']] as const).map(([k, label, example]) => (
          <label key={k}>
            {label}
            <input inputMode="text" value={form[k]} placeholder={`e.g. ${example}`} {...about(k)} onChange={(e) => put({ [k]: e.target.value.trim() })} />
            {problem(k)}
          </label>
        ))}
      </div>
      <label className="tick">
        <input type="checkbox" checked={form.vwap_exit_on} {...about('vwap_exit_on')} onChange={(e) => put({ vwap_exit_on: e.target.checked })} />
        VWAP exit: close a stock trade when a 15-minute candle ends on the wrong side of VWAP
      </label>
      {problem('vwap_exit_on')}
      <SaveBar s={s} what="PAPER tests" onSave={() => void s.save(form)} />
    </Card>
  );
}

function AiCard({ value, onSaved }: { value: Settings['ai']; onSaved: Saved }) {
  const [form, setForm] = useState(value);
  const info = useApi<AiInfo>('/api/ai');
  const s = useSave('ai', onSaved, value, (v: Settings['ai']) => setForm(v));
  const models = info.data?.models ?? [];
  // A saved model stays in the list even when the list did not load.
  const list = form.model && !models.some((m) => m.id === form.model) ? [{ id: form.model, name: form.model }, ...models] : models;
  return (
    <Card title="AI explainer" note="Optional">
      <p className="caption">AI only rewrites journal reasons in plain English. It never decides, sizes, places or changes a trade. It gets the instrument, signal, indicators, checks, prices and results. It never gets your balance, name, user ID or tokens.</p>
      {info.loading && <Loading what="AI models" />}
      {(info.error ?? info.data?.problem) && <Banner tone="info" title="AI is not available" action={info.data?.keySet !== false && <button onClick={info.reload}>Try again</button>}>{info.error ?? info.data?.problem}</Banner>}
      {info.data?.keySet && (
        <>
          <label className="tick">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            Use AI for explanations
          </label>
          <label>
            Model
            <select value={form.model} aria-invalid={'model' in s.errors} onChange={(e) => setForm({ ...form, model: e.target.value })}>
              <option value="">Pick a model</option>
              {list.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            {s.errors['model'] && <span className="problem">{s.errors['model']}</span>}
          </label>
          <p className="caption">{info.data.used} of {info.data.ceiling} AI calls used today. At the ceiling it stops until tomorrow. Your AI provider charges for each call.</p>
          <SaveBar s={s} what="AI choice" onSave={() => void s.save(form)} />
        </>
      )}
    </Card>
  );
}

function Watchlist({ value, onSaved }: { value: Settings['watchlist']; onSaved: Saved }) {
  const [indices, setIndices] = useState<IndexName[]>(value.indices);
  const [stocks, setStocks] = useState(value.stocks.join(', '));
  const s = useSave('watchlist', onSaved, value, (v: Settings['watchlist']) => {
    setIndices(v.indices);
    setStocks(v.stocks.join(', '));
  });
  return (
    <Card title="Watchlist" note="Used by PAPER and LIVE">
      <fieldset>
        <legend>Indices (options are only ever bought)</legend>
        {(['NIFTY', 'BANKNIFTY', 'SENSEX'] as const).map((i) => (
          <label key={i} className="tick">
            <input type="checkbox" checked={indices.includes(i)} onChange={(e) => setIndices(e.target.checked ? [...indices, i] : indices.filter((x) => x !== i))} />
            {i}
          </label>
        ))}
      </fieldset>
      {s.errors['indices'] && <span className="problem">{s.errors['indices']}</span>}
      <label>
        NSE stock symbols, separated by commas (at most 20)
        <textarea rows={2} value={stocks} aria-invalid={'stocks' in s.errors} onChange={(e) => setStocks(e.target.value)} />
        {s.errors['stocks'] && <span className="problem">{s.errors['stocks']}</span>}
      </label>
      <SaveBar s={s} what="watchlist" onSave={() => void s.save({ indices, stocks: stocks.toUpperCase().split(/[\s,]+/).filter(Boolean) })} />
    </Card>
  );
}
