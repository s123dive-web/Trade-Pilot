// Owner settings, checked on the server (S6).
import { MAX_STOCKS } from '../core/setting-names.ts';
import { parseHhmm } from '../core/time.ts';
import type { Limits } from '../core/types.ts';
import type { IndexName, SettingErrors, Settings, StrategySets, StrategyValues } from './api-types.ts';
import type { StrategyFile } from './config.ts';
import type { Db } from './db.ts';

export const INDICES: IndexName[] = ['NIFTY', 'BANKNIFTY', 'SENSEX'];
export type Section = keyof Settings;

const KEY = 'settings';
const WHOLE: (keyof Limits)[] = ['max_open_positions', 'max_trades_per_day'];
const LIMIT_KEYS: (keyof Limits)[] = [
  'capital_rupees', 'risk_per_trade_pct', 'max_position_pct', 'max_daily_loss_pct', 'stop_loss_pct_options', 'target_pct_options',
  'stop_loss_pct_stocks', 'target_pct_stocks', 'max_open_positions', 'max_trades_per_day',
];
/** Only LIVE has these (D57). */
const LIVE_KEYS: (keyof Limits)[] = [...LIMIT_KEYS, 'max_weekly_loss_pct', 'max_total_loss_pct'];
/** A higher value of one of these lets the app lose more. */
const LOOSER_WHEN_HIGHER = LIVE_KEYS.filter((k) => !k.startsWith('stop_loss') && !k.startsWith('target'));

export function defaultSettings(s: StrategyFile): Settings {
  const { square_off: _fixed, ...signal } = s.signal;
  const live = Object.fromEntries(LIVE_KEYS.map((k) => [k, k.startsWith('stop_loss') || k.startsWith('target') ? s.paper_limits[k] : null])) as Settings['live'];
  return { watchlist: { indices: ['NIFTY'], stocks: [] }, paper: { ...s.paper_limits }, live, signal, strategy: { switchDaily: false, named: ['shraddha-1', 'shraddha-2', 'shraddha-3'] }, tests: { ...s.paper_tests }, profitCheck: { enabled: true }, ai: { enabled: false, model: '' }, server: { static_ip: '' } };
}

export function loadSettings(db: Db, s: StrategyFile): Settings {
  const saved = db.getKv<Partial<Settings>>(KEY) ?? {};
  const base = defaultSettings(s);
  // A limit that is newer than the saved values is empty, so L3 asks for it.
  // The owner asked for Shraddha 1 to run, so it is on until they turn it off (D103).
  return { ...base, ...saved, live: { ...base.live, ...saved.live }, strategy: { ...base.strategy, ...saved.strategy } };
}

/** How the two sets are used: one of them, one after the other each day (D59), or both at once (D78). */
export type SetUse = 'one' | 'switch' | 'both';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** While real money is in play today, a LIVE limit can only get stricter (D57). `when` says why. */
export function looserLimits(now: Settings['live'], values: unknown, when: string): SettingErrors {
  const v = isObject(values) ? values : {};
  const errors: SettingErrors = {};
  for (const k of LIVE_KEYS) {
    const [old, next] = [now[k], v[k]];
    if (next === null) errors[k] = `Cannot be empty ${when}`;
    else if (LOOSER_WHEN_HIGHER.includes(k) && old != null && typeof next === 'number' && next > old) errors[k] = `Cannot be raised ${when}. Enter ${old} or less`;
  }
  return errors;
}

function checkLimits(v: Record<string, unknown>, live: boolean): SettingErrors {
  const errors: SettingErrors = {};
  for (const k of live ? LIVE_KEYS : LIMIT_KEYS) {
    const n = v[k];
    if (n === null && live) continue;
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) errors[k] = 'Enter a number above 0';
    else if (k === 'capital_rupees' && n > 1e9) errors[k] = 'Enter ₹100 crore or less';
    // At 100% the stop-loss, or the target of a SHORT, would sit at a price of zero (D46).
    else if ((k.startsWith('stop_loss') || k === 'target_pct_stocks') && n > 90) errors[k] = 'Enter 90 or less';
    else if (k.includes('_pct') && !k.startsWith('target') && n > 100) errors[k] = 'Enter 100 or less';
    else if (k.startsWith('target') && n > 1000) errors[k] = 'Enter 1000 or less';
    else if (WHOLE.includes(k) && (!Number.isInteger(n) || n > 100)) errors[k] = 'Enter a whole number up to 100';
  }
  return errors;
}

function checkSignal(v: Record<string, unknown>, squareOff: string): SettingErrors {
  const errors: SettingErrors = {};
  const num = (k: string, min: number, max: number, whole = false) => {
    const n = v[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) errors[k] = `Enter a ${whole ? 'whole ' : ''}number from ${min} to ${max}`;
  };
  num('ema_fast', 2, 50, true);
  num('ema_slow', 3, 100, true);
  num('rsi_period', 2, 50, true);
  num('adx_period', 2, 50, true);
  for (const k of ['long_rsi_min', 'long_rsi_max', 'short_rsi_min', 'short_rsi_max', 'adx_min']) num(k, 0, 100);
  // O2 allows at most the previous 5 trading days.
  num('warmup_trading_days', 1, 5, true);
  for (const k of ['entry_from', 'entry_to']) {
    try {
      parseHhmm(String(v[k]));
    } catch {
      errors[k] = 'Enter a time as HH:MM';
    }
  }
  if (Object.keys(errors).length > 0) return errors;
  if (Number(v['ema_fast']) >= Number(v['ema_slow'])) errors['ema_fast'] = 'The fast EMA must be shorter than the slow EMA';
  if (Number(v['long_rsi_min']) > Number(v['long_rsi_max'])) errors['long_rsi_min'] = 'The lowest value must not be above the highest';
  if (Number(v['short_rsi_min']) > Number(v['short_rsi_max'])) errors['short_rsi_min'] = 'The lowest value must not be above the highest';
  if (parseHhmm(String(v['entry_from'])) > parseHhmm(String(v['entry_to']))) errors['entry_from'] = 'The start must not be after the end';
  if (parseHhmm(String(v['entry_to'])) >= parseHhmm(squareOff)) errors['entry_to'] = `Must be before ${squareOff}, when everything is closed`;
  return errors;
}

function checkStrategyValues(raw: unknown, s: StrategyFile): { values: StrategyValues; errors: SettingErrors } {
  const v = isObject(raw) ? raw : {};
  const signal = isObject(v['signal']) ? v['signal'] : {};
  const paper = isObject(v['paper']) ? v['paper'] : {};
  const base = defaultStrategyValues(s);
  const values = {
    signal: Object.fromEntries(Object.keys(base.signal).map((k) => [k, signal[k]])),
    paper: Object.fromEntries(Object.keys(base.paper).map((k) => [k, paper[k]])),
  } as unknown as StrategyValues;
  return { values, errors: { ...checkSignal({ ...values.signal }, s.signal.square_off), ...checkLimits({ ...s.paper_limits, ...values.paper }, false) } };
}
function defaultStrategyValues(s: StrategyFile): StrategyValues {
  const { stop_loss_pct_options, target_pct_options } = s.paper_limits;
  return { signal: defaultSettings(s).signal, paper: { stop_loss_pct_options, target_pct_options } };
}

/** The two sets in config/. A tuned file that fails a check is left out, never half used. */
export function strategySets(s: StrategyFile, tunedFile: unknown, named: StrategySets['named'] = [], past: StrategySets['past'] = { default: null, tuned: null }): StrategySets {
  const sets: StrategySets = { default: defaultStrategyValues(s), tuned: null, named, past };
  if (!isObject(tunedFile)) return sets;
  const { values, errors } = checkStrategyValues(tunedFile, s);
  const { tuned_on: tunedOn, about, limits } = tunedFile;
  const isText = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every((t) => typeof t === 'string');
  if (Object.keys(errors).length > 0 || typeof tunedOn !== 'string' || !isText(about) || !isText(limits)) return sets;
  return { ...sets, tuned: { ...values, tunedOn, about, limits } };
}

/** Saves the entry rules and the two PAPER option limits in one write, so no trade can see half of a set. */
export function saveStrategyValues(db: Db, strategy: StrategyFile, raw: unknown, how: SetUse = 'one'): { settings: Settings; errors: SettingErrors } {
  const current = loadSettings(db, strategy);
  const { values, errors } = checkStrategyValues(raw, strategy);
  if (Object.keys(errors).length > 0) return { settings: current, errors };
  const settings: Settings = { ...current, signal: values.signal, paper: { ...current.paper, ...values.paper }, strategy: { switchDaily: how === 'switch', ...(how === 'both' ? { both: true } : {}), named: current.strategy.named ?? [], ...(current.strategy.namedOnly ? { namedOnly: true } : {}) } };
  db.setKv(KEY, settings);
  return { settings, errors: {} };
}
/** D103: which named strategies trade, and whether the set of values chosen above them trades too. */
export function saveNamed(db: Db, strategy: StrategyFile, named: string[], namedOnly: boolean): Settings {
  const current = loadSettings(db, strategy);
  const { namedOnly: _was, ...rest } = current.strategy;
  const settings: Settings = { ...current, strategy: { ...rest, named, ...(namedOnly ? { namedOnly: true } : {}) } };
  db.setKv(KEY, settings);
  return settings;
}

const TEST_SWITCHES = ['pause_on', 'vwap_exit_on'] as const;
/** The switches that `values` turns on and that are off now. */
export const testsTurnedOn = (now: Settings['tests'], values: unknown): string[] => TEST_SWITCHES.filter((k) => isObject(values) && values[k] === true && !now[k]);
export const testIsOn = (t: Settings['tests']): boolean => TEST_SWITCHES.some((k) => t[k]);

function checkTests(v: Record<string, unknown>, now: Settings['tests']): SettingErrors {
  const errors: SettingErrors = {};
  for (const k of TEST_SWITCHES) if (typeof v[k] !== 'boolean') errors[k] = 'Choose on or off';
  for (const k of ['pause_from', 'pause_to'] as const) {
    if (v[k] === '' && v['pause_on'] !== true) continue;
    try {
      parseHhmm(String(v[k]));
    } catch {
      errors[k] = 'Enter a time as HH:MM';
    }
  }
  if (Object.keys(errors).length > 0) return errors;
  if (v['pause_from'] !== '' && v['pause_to'] !== '' && parseHhmm(String(v['pause_from'])) >= parseHhmm(String(v['pause_to']))) errors['pause_from'] = 'The start must be before the end';
  if (v['pause_on'] === true && v['vwap_exit_on'] === true) errors[testsTurnedOn(now, v)[0] ?? 'vwap_exit_on'] = 'Turn the other test off first, so the results can be told apart.';
  return errors;
}

function checkWatchlist(v: Record<string, unknown>): SettingErrors {
  const errors: SettingErrors = {};
  const { indices, stocks } = v;
  if (!Array.isArray(indices) || !indices.every((i) => INDICES.includes(i as IndexName)) || new Set(indices).size !== indices.length) errors['indices'] = `Choose from ${INDICES.join(', ')}`;
  if (!Array.isArray(stocks) || !stocks.every((s) => typeof s === 'string' && /^[A-Z0-9&-]{1,20}$/.test(s))) errors['stocks'] = 'Use NSE symbols in capital letters, for example INFY';
  else if (stocks.length > MAX_STOCKS) errors['stocks'] = `At most ${MAX_STOCKS} stocks`;
  else if (new Set(stocks).size !== stocks.length) errors['stocks'] = 'A stock is listed twice';
  return errors;
}

/** Checks one section and saves it. Unknown fields are dropped. */
export function saveSection(db: Db, strategy: StrategyFile, section: string, values: unknown): { settings: Settings; errors: SettingErrors } {
  const current = loadSettings(db, strategy);
  if (!Object.hasOwn(current, section) || !isObject(values)) return { settings: current, errors: { section: 'Unknown setting' } };
  const key = section as Section;
  const known = Object.fromEntries(Object.keys(defaultSettings(strategy)[key]).map((k) => [k, values[k]]));
  let errors: SettingErrors = {};
  switch (key) {
    case 'watchlist':
      errors = checkWatchlist(known);
      break;
    case 'paper':
      errors = checkLimits(known, false);
      break;
    case 'live':
      errors = checkLimits(known, true);
      break;
    case 'signal':
      errors = checkSignal(known, strategy.signal.square_off);
      break;
    case 'strategy':
      errors['switchDaily'] = 'Use the buttons under Numbers for Default and Tuned';
      break;
    case 'tests':
      errors = checkTests(known, current.tests);
      break;
    case 'profitCheck':
      if (typeof known['enabled'] !== 'boolean') errors['enabled'] = 'Choose on or off';
      break;
    case 'ai':
      if (typeof known['enabled'] !== 'boolean') errors['enabled'] = 'Choose on or off';
      if (typeof known['model'] !== 'string' || !/^[a-z0-9.@:_-]{0,80}$/.test(known['model'])) errors['model'] = 'Not a valid model ID';
      else if (known['enabled'] === true && known['model'] === '') errors['model'] = 'Pick a model first';
      break;
    case 'server':
      if (typeof known['static_ip'] !== 'string' || !/^$|^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]{3,39}$/.test(known['static_ip'])) errors['static_ip'] = 'Enter an IP address';
      break;
  }
  if (Object.keys(errors).length > 0) return { settings: current, errors };
  const settings = { ...current, [key]: known } as Settings;
  db.setKv(KEY, settings);
  return { settings, errors: {} };
}
