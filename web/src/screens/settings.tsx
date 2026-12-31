import { useEffect, useState, type ReactNode } from 'react';
import { inShort } from '../../../core/named.ts';
import { limitsText, type LimitsInRupees } from '../../../core/limits-in-rupees.ts';
import { LIMITS, LIVE_LIMITS, MAX_STOCKS, SIGNAL } from '../../../core/setting-names.ts';
import type { Mode } from '../../../core/types.ts';
import type { AiInfo, IndexName, LiveInfo, SettingErrors, Settings, SettingsPage, StrategySets, StrategyValues } from '../../../server/api-types.ts';
import { api, ApiError, useApi } from '../api.ts';
import { PastTable } from '../past.tsx';
import { Banner, Card, Failed, Icon, Loading } from '../ui.tsx';

/** O11: what the limits mean in rupees, so a percentage is never a surprise. The server works it out. */
function InRupees({ r }: { r: LimitsInRupees }) {
  const t = limitsText(r);
  return (
    <div className="in-rupees">
      <p><Amounts text={t.risk} /></p>
      <p><Amounts text={t.worst} /></p>
      {t.warning && <p className="caution"><Icon name="warn" size={16} /><span><strong>Warning.</strong> {t.warning}</span></p>}
      <p><Amounts text={t.breakEven} /></p>
      <p className="plain">{t.kept}</p>
    </div>
  );
}
/** The same sentence, with its amounts standing out. */
const Amounts = ({ text }: { text: string }) => text.split(/(₹\d[\d,]*\d|₹\d|\d+ in 100)/).map((part, i) => (i % 2 === 1 ? <b key={i}>{part}</b> : part));

/** What fills in some values by itself, or null. */
const setBy = (s: Settings): string | null => (s.strategy.both ? 'Each of the two sets brings' : s.strategy.switchDaily ? 'The daily switch sets' : null);

const listed = (names: string[]): string => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

export function SettingsScreen({ mode, onLogOut }: { mode: Mode; onLogOut: () => void }) {
  const { data, error, loading, reload, set } = useApi<SettingsPage>('/api/settings');
  const sets = useApi<StrategySets>('/api/settings/strategy');
  const locked = data && setBy(data);
  return (
    <div className="settings">
      <h1>Settings</h1>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="settings" />}
      {data && (
        <>
          <Jump />
          <div className="panel">
            <div className="basics">
              <ModeCard mode={mode} />
              <Watchlist value={data.watchlist} onSaved={set} />
            </div>
            {sets.data && <div className="run"><RunCard now={data} sets={sets.data} onSaved={set} /></div>}
            <div className="extras">
              <ProfitCheckCard value={data.profitCheck} onSaved={set} />
              <PaperTestsCard value={data.tests} onSaved={set} />
              <AiCard value={data.ai} onSaved={set} />
            </div>
          </div>
          <div className="lower">
            <NumbersCard id="set-limits" title="PAPER limits" note="Virtual money" section="paper" fields={LIMITS} value={data.paper} onSaved={set} short={<InRupees r={data.inRupees.paper} />} locked={locked ? { fields: OPTION_LIMITS.map(([k]) => k), why: `${locked} the stop-loss and target for options. You can change the rest.` } : undefined} />
            <StrategyCard now={data} loaded={sets} onSaved={set} />
          </div>
          <div className="abouts">
            {sets.data?.named.map(({ rules, about, past }) => (
              <Card key={rules.id} title={`About ${rules.name}`} className="about">
                <ul className="notes">{about.map((line) => <li key={line}>{line}</li>)}</ul>
                {past && <PastTable past={past} name={rules.name} />}
              </Card>
            ))}
            {sets.data?.tuned && (
              <Card title="About the tuned values" className="about">
                <ul className="notes">{[...sets.data.tuned.about, ...sets.data.tuned.limits].map((line) => <li key={line}>{line}</li>)}</ul>
              </Card>
            )}
          </div>
          <section className="real" aria-labelledby="real-money">
            <header>
              <h2 id="real-money">Real money</h2>
              <p className="caption">Everything above this line is virtual money, apart from the watchlist, which LIVE uses too.</p>
            </header>
            <NumbersCard title="LIVE limits" note="No defaults: enter your own" section="live" fields={LIVE_LIMITS} value={data.live} onSaved={set} short={data.inRupees.live ? <InRupees r={data.inRupees.live} /> : <p className="caption">Not filled in yet. LIVE stays locked until every field has a value.</p>}>
              <p className="caption">While LIVE is on, and for the rest of a day with a LIVE trade, you can make these limits stricter but not looser.</p>
            </NumbersCard>
            <LiveSwitch mode={mode} />
          </section>
        </>
      )}
      <LogOut onDone={onLogOut} />
    </div>
  );
}

const PARTS = [['set-mode', 'Mode'], ['set-run', 'Strategies'], ['set-watchlist', 'Watchlist'], ['set-profit', 'Profit check'], ['set-tests', 'Tests'], ['set-ai', 'AI'], ['set-limits', 'Limits'], ['set-strategy', 'Numbers'], ['live-switch', 'Real money']] as const;
/** The page is long on a phone, so every part is one tap away. Wide screens show the parts side by side. */
function Jump() {
  return (
    <div className="jump" role="group" aria-label="Go to">
      {PARTS.map(([id, word]) => <button key={id} onClick={() => document.getElementById(id)?.scrollIntoView()}>{word}</button>)}
    </div>
  );
}

const MODES: [Mode, string][] = [
  ['REPLAY', 'Made-up sample candles. Nothing is live.'],
  ['PAPER', 'Live prices, virtual money. No real order.'],
  ['LIVE', 'Real orders, real money. Switched on further down, under Real money.'],
];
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
    <Card title="Mode" id="set-mode">
      <div className="options" role="group" aria-label="Mode">
        {MODES.map(([m, about]) => (
          <button key={m} aria-label={m} aria-describedby={`about-${m}`} aria-pressed={mode === m} disabled={busy} onClick={() => (m === 'LIVE' ? document.getElementById('live-switch')?.scrollIntoView() : mode !== m && void pick(m))}>
            <strong>{m}</strong><small id={`about-${m}`}>{about}</small>
          </button>
        ))}
      </div>
      {problem && <Banner tone="warn" title="The mode did not change">{problem}</Banner>}
    </Card>
  );
}

function LogOut({ onDone }: { onDone: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Card title="This device" className="device">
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
  const ask = async (body: { mode: Mode; phrase?: string; closePaper?: boolean }) => {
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
  const open = data?.paperOpen ?? 0;
  const trades = `${open} PAPER trade${open === 1 ? '' : 's'}`;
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
              void ask({ mode: 'LIVE', phrase, ...(open > 0 ? { closePaper: true } : {}) });
            }}
          >
            {open > 0 && <p><strong>{trades} {open === 1 ? 'is' : 'are'} open.</strong> The button closes {open === 1 ? 'it' : 'them'} at the current price, with the result kept in PAPER, and then starts LIVE.</p>}
            <label>
              Type {data.phrase} to switch on
              <input value={phrase} autoComplete="off" autoCapitalize="characters" spellCheck={false} onChange={(e) => setPhrase(e.target.value)} />
            </label>
            <button className="danger" disabled={busy || phrase !== data.phrase}>{busy && open > 0 ? `Closing ${trades}…` : open > 0 ? `Close ${trades} and switch to LIVE` : 'Switch to LIVE'}</button>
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

/** The button turns gold while something typed is not saved yet. */
function SaveBar({ s, what, dirty, onSave }: { s: ReturnType<typeof useSave>; what: string; dirty: boolean; onSave: () => void }) {
  return (
    <div className="save">
      <button className={dirty ? 'main' : ''} disabled={s.busy} onClick={onSave}>{s.busy ? 'Saving…' : `Save ${what}`}</button>
      {(s.note ?? dirty) && <span role="status">{s.note ?? 'Not saved yet'}</span>}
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

type Numbers = 'paper' | 'live' | 'signal';
/** The form behind a list of numbers: what is typed, what is saved, and what the server said about it. */
function useNumbers<S extends Numbers>(section: S, fields: [keyof Settings[S] & string, string][], value: Settings[S], onSaved: Saved) {
  const asText = (v: Settings[S]): Record<string, string> => Object.fromEntries(fields.map(([k]) => [k, v[k] === null ? '' : String(v[k])]));
  const [form, setForm] = useState(() => asText(value));
  const s = useSave(section, onSaved, value, (v: Settings[S]) => setForm(asText(v)));
  const typed = (k: string) => (k.startsWith('entry_') ? form[k] : readNumber(form[k]!));
  // Another card can change these values (D55). Only the fields that changed are refreshed, so nothing half typed is lost.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    const changed = fields.map(([k]) => k).filter((k) => seen[k] !== value[k] && typed(k) !== value[k]);
    if (changed.length > 0) {
      const now = asText(value);
      setForm({ ...form, ...Object.fromEntries(changed.map((k) => [k, now[k]!])) });
      s.touched();
    }
  }
  const input = (k: string, disabled = false) => ({
    inputMode: k.startsWith('entry_') ? ('text' as const) : ('decimal' as const), value: form[k], disabled, 'aria-invalid': k in s.errors, 'aria-describedby': k in s.errors ? `${section}-${k}` : undefined,
    onChange: (e: { target: { value: string } }) => {
      setForm({ ...form, [k]: e.target.value });
      s.touched();
    },
  });
  const problem = (k: string) => s.errors[k] && <span className="problem" id={`${section}-${k}`}>{s.errors[k]}</span>;
  const dirty = fields.some(([k]) => typed(k) !== value[k]);
  return { s, input, problem, dirty, save: () => void s.save(Object.fromEntries(fields.map(([k]) => [k, typed(k)]))) };
}

/** Limits that belong together. Every field of LIVE_LIMITS is in one of them. */
const GROUPS: [string, (k: string) => boolean][] = [
  ['Money', (k) => k === 'capital_rupees' || k === 'risk_per_trade_pct' || k === 'max_position_pct'],
  ['Stop for the day or longer', (k) => k.endsWith('_loss_pct')],
  ['How many', (k) => k === 'max_open_positions' || k === 'max_trades_per_day'],
  ['When a trade closes', (k) => /_(options|stocks)$/.test(k)],
];

function NumbersCard<S extends 'paper' | 'live'>(p: {
  id?: string; title: string; note: string; section: S; fields: [keyof Settings[S] & string, string][]; value: Settings[S]; onSaved: Saved; short: ReactNode; children?: ReactNode;
  /** Fields something else fills in. */
  locked?: { fields: string[]; why: string } | undefined;
}) {
  const f = useNumbers(p.section, p.fields, p.value, p.onSaved);
  return (
    <Card title={p.title} note={p.note} className="numbers" {...(p.id && { id: p.id })}>
      {p.short}
      <div className="rows">
        {GROUPS.map(([name, has]) => (
          <div key={name} role="group" aria-label={name}>
            <h3>{name}</h3>
            {p.fields.filter(([k]) => has(k)).map(([k, label]) => (
              <label key={k}><span>{label}</span><input {...f.input(k, p.locked?.fields.includes(k))} />{f.problem(k)}</label>
            ))}
          </div>
        ))}
      </div>
      {p.locked && <p className="caption">{p.locked.why}</p>}
      {p.children}
      <SaveBar s={f.s} what={p.title} dirty={f.dirty} onSave={f.save} />
    </Card>
  );
}

const OPTION_LIMITS: [keyof StrategyValues['paper'], string][] = [['stop_loss_pct_options', 'PAPER options: stop-loss (%)'], ['target_pct_options', 'PAPER options: target (%)']];
const flat = (v: StrategyValues): Record<string, string> => Object.fromEntries([...SIGNAL.map(([k]) => [k, String(v.signal[k])]), ...OPTION_LIMITS.map(([k]) => [k, String(v.paper[k])])]);
const same = (a: StrategyValues, b: StrategyValues): boolean => JSON.stringify(flat(a)) === JSON.stringify(flat(b));
const NAMES = { default: 'Default values', tuned: 'Tuned values', own: 'Your own values', switch: 'Tuned values, then default values', both: 'Default and tuned values, side by side' };
const howUsed = (s: Settings) => (s.strategy.both ? 'both' : s.strategy.switchDaily ? 'switch' : null);
const SWITCH_LOOK_MS = 30_000;

/** Every value of both sets next to the one in use, so nothing has to be opened to compare them. */
function StrategyCard({ now, loaded, onSaved }: { now: Settings; loaded: ReturnType<typeof useApi<StrategySets>>; onSaved: Saved }) {
  const { data: sets, error, loading, reload } = loaded;
  const f = useNumbers('signal', SIGNAL, now.signal, onSaved);
  const locked = setBy(now) !== null;
  const own = sets?.named.map((n) => n.rules.name) ?? [];
  const [d, t] = [sets && flat(sets.default), sets?.tuned && flat(sets.tuned)];
  const row = (k: string, label: string, use: ReactNode) => (
    <tr key={k} className={d && t && d[k] !== t[k] ? 'differs' : ''}><th scope="row">{label}</th>{d && <td>{d[k]}</td>}{t && <td>{t[k]}</td>}<td>{use}</td></tr>
  );
  return (
    <Card title="Numbers for Default and Tuned" note="Unproven. REPLAY ignores changes here" id="set-strategy" className="strategy">
      <p>These buttons only choose the numbers that Default and Tuned trade by.{own.length > 0 && ` They never change ${listed(own)}.`} What trades is ticked above, under "Strategies that trade".</p>
      {loading ? <Loading what="the two sets of values" /> : sets ? <StrategyChoice now={now} sets={sets} onSaved={onSaved} /> : <Failed error={error ?? 'The two sets of values did not load.'} retry={reload} />}
      <table className="values">
        <thead><tr><th scope="col">Value</th>{d && <th scope="col">Default</th>}{t && <th scope="col">Tuned</th>}<th scope="col">In use</th></tr></thead>
        <tbody>
          {SIGNAL.map(([k, label]) => row(k, label, <><input aria-label={label} {...f.input(k, locked)} />{f.problem(k)}</>))}
          {OPTION_LIMITS.map(([k, label]) => row(k, label, now.paper[k]))}
        </tbody>
      </table>
      <p className="caption">{locked ? `There is nothing to type here. ${now.strategy.both ? 'Both sets are in use, and the last column shows the default one.' : 'The daily switch fills these in, and it moves to the default values by itself.'} To use your own values, first press "Use default values" or "Use tuned values" above.` : 'Type in the last column to use your own values. The two option rows are changed with the limits.'} Every position closes at 15:10 IST. That time cannot be changed.</p>
      {!locked && <SaveBar s={f.s} what="these numbers" dirty={f.dirty} onSave={f.save} />}
    </Card>
  );
}

/** D55, D59 and D78: two ready sets, one after the other each day, or both at once. One tap each. The server fills in the values. */
function StrategyChoice({ now, sets, onSaved }: { now: Settings; sets: StrategySets; onSaved: Saved }) {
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
  const options: [keyof typeof NAMES, string, string][] = [['default', 'Use default values', `The first set. New trades until ${sets.default.signal.entry_to}.`]];
  if (sets.tuned) {
    options.push(
      ['tuned', 'Use tuned values', `The best of a search on past prices. New trades until ${until}.`],
      ['switch', `Use tuned until ${until}, then default`, 'Every day starts on the tuned values. The default values take over once all trades opened before then have closed. PAPER only: LIVE stays locked while this is on.'],
      ['both', 'Use both side by side', 'The same as ticking both Default and Tuned above. Each set takes its own trades, so both can hold the same instrument. Capital, open positions, trades per day and the daily loss limit are shared.'],
    );
  }
  return (
    <div className="choice">
      <p>In use: <strong>{NAMES[inUse]}</strong>{now.strategy.namedOnly && ', but waiting: only your own strategy opens new trades now.'}</p>
      <div className="options" role="group" aria-label="Numbers in use">
        {options.map(([id, name, about]) => <button key={id} aria-pressed={inUse === id} disabled={busy} onClick={() => inUse !== id && void use(id)}><strong>{name}</strong><small>{about}</small></button>)}
      </div>
      <div className="save" role="status">
        {said ? said.note : inUse === 'switch' ? `Right now: ${NAMES[right].toLowerCase()}.` : 'Trades already open keep their stop-loss and target.'}
        {said?.undo && <button className="plain-button" disabled={busy} onClick={() => void use(howUsed(said.before) ?? 'own', said.before)}>Undo</button>}
      </div>
      <p className="caption">Another set starts the PAPER count for LIVE again. Going back brings the old count back. These buttons never change LIVE limits, or your PAPER capital, risk and daily loss limit.</p>
      {problem && <Banner tone="warn" title="The values did not change">{problem}</Banner>}
      {!sets.tuned && <Banner tone="info" title="The tuned values cannot be used">config/strategy-tuned.json is missing or has a wrong value. The default values still work.</Banner>}
    </div>
  );
}

/** O17, D103: what may trade, one tick each. The server refuses what cannot be and says why. */
function RunCard({ now, sets, onSaved }: { now: Settings; sets: StrategySets; onSaved: Saved }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [last, setLast] = useState<{ before: Settings; after: Settings; undo: boolean } | null>(null);
  const known = sets.named.map((n) => n.rules);
  const broken = (now.strategy.named ?? []).filter((id) => !known.some((r) => r.id === id));
  const own = !howUsed(now) && !same(now, sets.default) && !(sets.tuned && same(now, sets.tuned));
  const ticked = (s: Settings): string[] => {
    const tuned = sets.tuned !== null && same(s, sets.tuned);
    const base = s.strategy.namedOnly ? [] : howUsed(s) ? ['default', 'tuned'] : [tuned ? 'tuned' : 'default'];
    return [...base, ...known.map((r) => r.id).filter((id) => s.strategy.named?.includes(id))];
  };
  const on = ticked(now);
  const stocksToo = known.filter((r) => r.kind === 'day-break');
  const indexOnly = known.filter((r) => r.kind !== 'day-break');
  const save = async (body: { run: string[]; use?: string; values?: Settings }) => {
    setBusy(true);
    setProblem(null);
    try {
      const { settings } = await api<{ settings: SettingsPage }>('/api/settings/strategy', 'POST', body);
      onSaved(settings);
      setLast({ before: now, after: settings, undo: body.use === undefined });
    } catch (err) {
      setLast(null);
      setProblem((err as Error).message);
    }
    setBusy(false);
  };
  const said = last && ticked(last.after).join() === on.join() ? last : null;
  const rows: [string, string, string][] = [
    ['default', own ? 'Your own values' : 'Default', 'Stocks and indices.'],
    ...(sets.tuned ? [['tuned', 'Tuned', 'Stocks and indices.'] satisfies [string, string, string]] : []),
    ...known.map((r): [string, string, string] => [r.id, r.name, inShort(r)]),
  ];
  return (
    <Card title="Strategies that trade" note="Unproven. Not for REPLAY" id="set-run">
      <div className="choice" role="group" aria-label="Strategies that trade">
        {rows.map(([id, name, text]) => (
          <label key={id} className="tick">
            <input type="checkbox" checked={on.includes(id)} disabled={busy} onChange={(e) => void save({ run: e.target.checked ? [...on, id] : on.filter((x) => x !== id) })} />
            <span><strong>{name}</strong><small>{text}</small></span>
          </label>
        ))}
        <div className="save" role="status">
          {said ? (said.undo ? 'Saved. It counts from the next candle.' : 'Put back.') : now.strategy.switchDaily && !now.strategy.namedOnly ? 'Default and tuned take turns each day.' : `${on.length} ${on.length === 1 ? 'strategy trades' : 'strategies trade'} now.`}
          {said?.undo && <button className="plain-button" disabled={busy} onClick={() => void save({ run: ticked(said.before), use: howUsed(said.before) ?? 'own', values: said.before })}>Undo</button>}
        </div>
        {problem && <Banner tone="warn" title="Nothing changed">{problem}</Banner>}
        {broken.map((id) => <Banner key={id} tone="warn" title={`${id} does not trade`}>config/{id}.json is missing or has a wrong value.</Banner>)}
        <p className="caption">Tick several to run them at the same time, in PAPER and in LIVE. Each takes its own trades and has its own figures on Results. Capital, open positions, trades per day and the loss limits are shared by all of them.</p>
        <p className="caption">In LIVE two of them never hold the same stock, or two index trades in the same direction. With more than ₹50,000 each one first needs its own good PAPER result (10 days, 30 closed trades, money made). Up to ₹50,000 LIVE trades stocks only: Default and Tuned need no PAPER result there{indexOnly.length > 0 && `, ${listed(indexOnly.map((r) => r.name))} ${indexOnly.length === 1 ? 'does' : 'do'} not trade`}{stocksToo.length > 0 && `, and ${listed(stocksToo.map((r) => r.name))} still ${stocksToo.length === 1 ? 'waits' : 'wait'} for a good PAPER result`}. Pick before you go LIVE: nothing can be added while it is on.</p>
      </div>
    </Card>
  );
}

/** O15. One tap saves it. */
function ProfitCheckCard({ value, onSaved }: { value: Settings['profitCheck']; onSaved: Saved }) {
  const s = useSave('profitCheck', onSaved, value, () => undefined);
  return (
    <Card title="Hourly profit check" note="Stocks only. Unproven" id="set-profit">
      <label className="tick">
        <input type="checkbox" checked={value.enabled} disabled={s.busy} onChange={(e) => void s.save({ enabled: e.target.checked })} />
        Close a few stock trades early when their profit gets weak
      </label>
      <div className="save">
        <span role="status">{s.note ?? (value.enabled ? 'On' : 'Off')}</span>
        {s.undo && <button className="plain-button" onClick={s.undo}>Undo</button>}
      </div>
      {s.errors['enabled'] && <span className="problem">{s.errors['enabled']}</span>}
      <p className="caption">Each hour from 10:00 to 15:00. A trade is closed only with a good profit and two signs of weakness, and never more than a third of the open stock trades at once (one is always allowed).</p>
      <p className="caption">Counts for trades opened from now on, in PAPER and LIVE. Open trades keep the rule they started with. LIVE counts only PAPER stock trades made with this switch as it is now.</p>
    </Card>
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
    <Card title="PAPER tests" note="Unproven. One at a time" id="set-tests">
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
      <SaveBar s={s} what="PAPER tests" dirty={JSON.stringify(form) !== JSON.stringify(value)} onSave={() => void s.save(form)} />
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
    <Card title="AI explainer" note="Optional" id="set-ai">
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
          <SaveBar s={s} what="AI choice" dirty={form.enabled !== value.enabled || form.model !== value.model} onSave={() => void s.save(form)} />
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
  const names = stocks.toUpperCase().split(/[\s,]+/).filter(Boolean);
  const dirty = names.join() !== value.stocks.join() || [...indices].sort().join() !== [...value.indices].sort().join();
  return (
    <Card title="Watchlist" note="Used by PAPER and LIVE" id="set-watchlist">
      <fieldset className="picks">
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
        <span className="line"><span>NSE stock symbols, separated by commas (at most {MAX_STOCKS})</span><b className="num">{names.length}</b></span>
        <textarea rows={6} spellCheck={false} value={stocks} aria-invalid={'stocks' in s.errors} onChange={(e) => setStocks(e.target.value)} />
        {s.errors['stocks'] && <span className="problem">{s.errors['stocks']}</span>}
      </label>
      <SaveBar s={s} what="watchlist" dirty={dirty} onSave={() => void s.save({ indices, stocks: names })} />
    </Card>
  );
}
