import { useEffect, useState, type FormEvent } from 'react';
import { MAX_RULES, ruleText, type AlertRule, type AlertSwitches } from '../../../core/alerts.ts';
import { shortTime } from '../../../core/time.ts';
import type { AlertsPage, Settings } from '../../../server/api-types.ts';
import { api, useApi } from '../api.ts';
import { Banner, Card, Empty, Failed, Loading } from '../ui.tsx';
import { readNumber, useSave, type Saved } from './save.tsx';

const SWITCHES: [keyof AlertSwitches, string, string][] = [
  ['live_trades', 'LIVE trades', 'When one opens and when it closes'],
  ['paper_trades', 'PAPER trades', 'The same for virtual money'],
  ['morning', 'Morning status at 09:00', 'Login, mode, strategies, kill switch'],
  ['summary', 'Day summary at 15:40', 'Trades of the day, won and lost'],
  ['filings', 'Filings of watched stocks', 'Each new one that NSE lists'],
  ['amounts', 'Rupee results in the text', 'Off: results stay on this computer'],
];
const RECHECK_MS = 10_000;

/** O19. The alert channel only sends (S12). */
export function AlertsCard({ value, names, onSaved }: { value: Settings['alerts']; names: string[]; onSaved: Saved }) {
  const { data, error, loading, reload } = useApi<AlertsPage>('/api/alerts');
  const s = useSave('alerts', onSaved, value, () => undefined);
  // What was saved is said next to where it was changed.
  const [inRules, setInRules] = useState(false);
  const put = (values: unknown, rules: boolean) => {
    setInRules(rules);
    void s.save(values);
  };
  const note = (quiet: string, rules: boolean) => (
    <div className="save">
      <span role="status">{(inRules === rules && s.note) || quiet}</span>
      {inRules === rules && s.undo && <button className="plain-button" onClick={s.undo}>Undo</button>}
    </div>
  );
  const [testing, setTesting] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    reload();
    const t = setInterval(reload, RECHECK_MS);
    return () => clearInterval(t);
  }, [value, reload]);
  const test = async () => {
    setTesting(true);
    setSaid(null);
    try {
      await api('/api/alerts/test', 'POST');
      setSaid({ ok: true, text: 'Sent. Look at Telegram on your phone.' });
    } catch (err) {
      setSaid({ ok: false, text: (err as Error).message });
    }
    reload();
    setTesting(false);
  };
  return (
    <Card title="Alerts" note={data ? (data.set ? 'Telegram is set up' : 'Not set up yet') : undefined} id="set-alerts" className="alerts">
      <div>
        {error && <Failed error={error} retry={reload} />}
        {loading && <Loading what="alerts" />}
        {data && !data.set && <Steps missing={data.missing} />}
        {data?.set && (
          <>
            <p>{data.last ? data.last.ok ? <>Last alert: sent {shortTime(data.last.ts)}.</> : <>Last alert, {shortTime(data.last.ts)}: <strong>{data.last.text}.</strong></> : 'No alert has been sent yet.'} {data.today} of {data.mostADay} today{data.waiting > 0 && `, ${data.waiting} waiting`}.</p>
            <div className="save">
              <button className={data.last ? '' : 'main'} disabled={testing} onClick={() => void test()}>{testing ? 'Sending…' : 'Send a test alert'}</button>
              {said?.ok && <span role="status">{said.text}</span>}
            </div>
            {said && !said.ok && <p className="problem" role="alert">{said.text}</p>}
          </>
        )}
        <h3>What to send{data && !data.set && ', once it is set up'}</h3>
        <div className="switches" role="group" aria-label="What to send">
          {SWITCHES.map(([k, name, text]) => (
            <label key={k} className="tick">
              <input type="checkbox" checked={value[k]} disabled={s.busy} onChange={(e) => put({ ...value, [k]: e.target.checked }, false)} />
              <span>{name}<small>{text}</small></span>
            </label>
          ))}
        </div>
        {note('Problems that need you are always sent.', false)}
      </div>
      <div>
        <h3>Your own alerts <span className="num">{value.rules.length} of {MAX_RULES}</span></h3>
        {value.rules.length === 0 && <Empty title="None yet">Add one below. It only tells you. It never trades.</Empty>}
        <ul className="rules">
          {value.rules.map((r) => (
            <li key={r.id}>
              <span>{ruleText(r)}<small>{stateOf(r, data)}</small></span>
              <button disabled={s.busy} aria-label={`Remove the alert ${ruleText(r)}`} onClick={() => put({ ...value, rules: value.rules.filter((x) => x.id !== r.id) }, true)}>Remove</button>
            </li>
          ))}
        </ul>
        {note('', true)}
        {value.rules.length < MAX_RULES && <NewRule names={names} busy={s.busy} problem={s.errors['rules']} onAdd={(rule) => put({ ...value, rules: [...value.rules, rule] }, true)} />}
        <p className="caption">Alerts go through Telegram. They stop when this computer is off, asleep or offline. Activity on this site has everything.</p>
      </div>
    </Card>
  );
}

function stateOf(r: AlertRule, page: AlertsPage | null): string {
  const now = page?.rules[r.id];
  if (!page || !now) return 'Saved';
  if (!page.set) return 'Waits until Telegram is set up';
  const rang = now.rangAt === null ? '' : `Rang ${shortTime(now.rangAt)}. `;
  const daily = r.type === 'pct_move' || r.type === 'time';
  const next = !now.armed ? (r.rearm ? (daily ? 'Ready again on a later day.' : 'Ready again once the price has gone back.') : 'Done. It rings once.') : now.notChecked ? `Not checked now: ${now.notChecked}.` : 'Ready.';
  return `${rang}${next}`;
}

function Steps({ missing }: { missing: string[] }) {
  return (
    <Banner tone="info" title="Set up Telegram once. It takes about five minutes">
      <span className="steps">
        <span>1. In Telegram, open <b>@BotFather</b>, send <code>/newbot</code> and follow it. It gives you a token.</span>
        <span>2. Put the token in the file <code>.env</code> after <code>TELEGRAM_BOT_TOKEN=</code></span>
        <span>3. Send your new bot any message, for example &ldquo;hi&rdquo;.</span>
        <span>4. In the TradePilot folder run <code>npm run telegram-setup</code>. Put the number it shows after <code>TELEGRAM_CHAT_ID=</code></span>
        <span>5. Restart TradePilot, then press &ldquo;Send a test alert&rdquo; here.</span>
        <span>Still empty: {missing.join(' and ')}. Never share the token.</span>
      </span>
    </Banner>
  );
}

const TYPES = [['above', 'Price at or above'], ['below', 'Price at or below'], ['pct_move', 'Moves by a percentage'], ['time', 'At a time']] as const;
function NewRule({ names, busy, problem, onAdd }: { names: string[]; busy: boolean; problem: string | undefined; onAdd: (r: never) => void }) {
  const [form, setForm] = useState({ type: 'above' as AlertRule['type'], name: names[0] ?? '', number: '', direction: 'any', at: '', rearm: false });
  const put = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  // The watchlist can change while this form is open.
  const name = names.includes(form.name) ? form.name : (names[0] ?? '');
  const add = (e: FormEvent) => {
    e.preventDefault();
    const { type, direction, at, rearm } = form;
    const number = readNumber(form.number);
    onAdd({ type, rearm, ...(type === 'time' ? { at: at.trim() } : type === 'pct_move' ? { name, pct: number, direction } : { name, price_rupees: number }) } as never);
  };
  const time = form.type === 'time';
  return (
    <form className="new-rule" onSubmit={add} aria-label="New alert">
      <div className="fields pair">
        <label>Alert me when<select value={form.type} onChange={(e) => put({ type: e.target.value as AlertRule['type'], number: '' })}>{TYPES.map(([id, word]) => <option key={id} value={id}>{word}</option>)}</select></label>
        {time
          ? <label>Time (IST)<input inputMode="text" value={form.at} placeholder="e.g. 14:30" onChange={(e) => put({ at: e.target.value })} /></label>
          : <label>Name<select value={name} onChange={(e) => put({ name: e.target.value })}>{names.map((n) => <option key={n}>{n}</option>)}</select></label>}
        {!time && <label>{form.type === 'pct_move' ? 'Move (%)' : 'Price (₹)'}<input inputMode="decimal" value={form.number} placeholder={form.type === 'pct_move' ? 'e.g. 3' : 'e.g. 1500'} onChange={(e) => put({ number: e.target.value })} /></label>}
        {form.type === 'pct_move' && <label>Direction<select value={form.direction} onChange={(e) => put({ direction: e.target.value })}><option value="any">Up or down</option><option value="up">Up</option><option value="down">Down</option></select></label>}
      </div>
      {form.type === 'pct_move' && <p className="caption">Counted from yesterday&rsquo;s last price. At most once a day.</p>}
      <label className="tick"><input type="checkbox" checked={form.rearm} onChange={(e) => put({ rearm: e.target.checked })} />Ring again later, not only once</label>
      {problem && <p className="problem" role="alert">{problem}</p>}
      <button disabled={busy || (!time && name === '')}>{busy ? 'Saving…' : 'Add this alert'}</button>
    </form>
  );
}
