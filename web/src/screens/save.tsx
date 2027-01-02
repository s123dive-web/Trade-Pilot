// How every card of Settings saves: the server checks it, says what is wrong, and one tap puts it back.
import { useState } from 'react';
import type { SettingErrors, Settings, SettingsPage } from '../../../server/api-types.ts';
import { api, ApiError } from '../api.ts';

export type Saved = (s: SettingsPage) => void;

/** before: the saved values, for Undo. show: puts values back into the form. */
export function useSave(section: keyof Settings, onSaved: Saved, before: unknown, show: (values: never) => void) {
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
export function SaveBar({ s, what, dirty, onSave }: { s: ReturnType<typeof useSave>; what: string; dirty: boolean; onSave: () => void }) {
  return (
    <div className="save">
      <button className={dirty ? 'main' : ''} disabled={s.busy} onClick={onSave}>{s.busy ? 'Saving…' : `Save ${what}`}</button>
      {(s.note ?? dirty) && <span role="status">{s.note ?? 'Not saved yet'}</span>}
      {s.undo && <button className="plain-button" onClick={s.undo}>Undo</button>}
    </div>
  );
}

/** "2,00,000", "₹500" and "2%" are numbers too. Text that is not a number goes to the server as it is, which refuses it. As null it would empty a LIVE limit. */
export function readNumber(text: string): number | string | null {
  const clean = text.replace(/[₹%,\s]/g, '');
  if (clean === '') return text.trim() === '' ? null : text;
  return Number.isNaN(Number(clean)) ? text : Number(clean);
}
