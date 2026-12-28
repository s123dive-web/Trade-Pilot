// D58: the daily copy of the database. All trades are made-up.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY, MINUTE, fromIst } from '../../core/time.ts';
import { Backup, KEEP_COPIES } from '../../server/backup.ts';
import { Db } from '../../server/db.ts';
import { closedPosition } from '../fixtures/live.ts';
import { testServer } from '../fixtures/server.ts';

let root: string;
let dir: string;
let db: Db;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tp-backup-'));
  dir = join(root, 'backups');
  db = new Db(join(root, 'tradepilot.db'));
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true });
});
const rig = (over: Partial<ConstructorParameters<typeof Backup>[0]> = {}) => {
  const said: string[] = [];
  return { said, backup: new Backup({ store: db, dir, say: (t) => said.push(t), ...over }) };
};
const at = (time: string, day = '2026-12-28') => fromIst(day, time);

describe('D58 daily backup', () => {
  it('the copy opens as a working database with the same trades, and holds no login', () => {
    db.savePosition(closedPosition(1, '2026-12-28'));
    db.addJournal({ mode: 'PAPER', ts: 1, day: '2026-12-28', kind: 'SYSTEM', reason: 'made-up' });
    db.setKv('settings', { made: 'up' });
    db.setKv('kite-session', { sealed: 'SEALED-TOKEN-MADE-UP', userMasked: '..12', expiresAt: 1 });
    db.addSession('OWNER-SESSION-MADE-UP', 9e12);
    rig().backup.second(at('15:35'));
    const file = join(dir, 'tradepilot-2026-12-28.db');
    expect(readdirSync(dir)).toEqual(['tradepilot-2026-12-28.db']);
    const raw = readFileSync(file, 'latin1');
    for (const secret of ['SEALED-TOKEN-MADE-UP', 'OWNER-SESSION-MADE-UP']) expect(raw).not.toContain(secret);
    const copy = new Db(file);
    expect(copy.positions('PAPER')).toEqual(db.positions('PAPER'));
    expect(copy.journal({ mode: 'PAPER' })).toEqual(db.journal({ mode: 'PAPER' }));
    expect(copy.getKv('settings')).toEqual({ made: 'up' });
    expect(copy.getKv('kite-session')).toBeNull();
    copy.close();
    // The running app keeps its own login.
    expect(db.getKv('kite-session')).not.toBeNull();
    expect(db.hasSession('OWNER-SESSION-MADE-UP', 1)).toBe(true);
  });
  it('runs once after the close, and catches up when the app was off then', () => {
    const copyTo = vi.fn<(p: string) => void>((p) => writeFileSync(p, ''));
    const store = { getKv: db.getKv.bind(db), setKv: db.setKv.bind(db), copyTo };
    const { backup } = rig({ store });
    backup.second(at('11:00')); // nothing was ever copied
    backup.second(at('11:01'));
    expect(copyTo).toHaveBeenCalledTimes(1);
    backup.second(at('15:34'));
    expect(copyTo).toHaveBeenCalledTimes(1);
    backup.second(at('15:35'));
    backup.second(at('23:59'));
    expect(copyTo).toHaveBeenCalledTimes(2);
    // A restart does not copy again.
    rig({ store }).backup.second(at('09:00', '2026-12-29'));
    expect(copyTo).toHaveBeenCalledTimes(2);
    rig({ store }).backup.second(at('09:00', '2026-12-30'));
    expect(copyTo).toHaveBeenCalledTimes(3);
  });
  it('keeps the newest 30 and never touches a file it did not make', () => {
    const { backup } = rig({ store: { getKv: db.getKv.bind(db), setKv: db.setKv.bind(db), copyTo: (p) => writeFileSync(p, '') } });
    backup.second(at('16:00', '2026-11-01'));
    writeFileSync(join(dir, 'my-own-copy.db'), '');
    for (let n = 1; n < 35; n++) backup.second(at('16:00', '2026-11-01') + n * DAY);
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(KEEP_COPIES + 1);
    expect(files[0]).toBe('my-own-copy.db');
    expect(files[1]).toBe('tradepilot-2026-11-06.db');
  });
  it('a copy that fails says so once, stops nothing, and is tried again after 10 minutes', () => {
    let broken = true;
    const { backup, said } = rig({ store: { getKv: db.getKv.bind(db), setKv: db.setKv.bind(db), copyTo: (p) => (broken ? expect.fail('disk full') : db.copyTo(p)) } });
    backup.second(at('15:35'));
    backup.second(at('15:36'));
    backup.second(at('15:46'));
    expect(said).toEqual(['The daily backup copy could not be made. Trading goes on. See Connect.']);
    expect(backup.status()).toMatchObject({ ok: false, text: expect.stringContaining('No copy yet. The last try failed at 28 Dec, 15:46') });
    broken = false;
    backup.second(at('15:46') + 9 * MINUTE);
    expect(backup.status().ok).toBe(false);
    backup.second(at('15:57'));
    expect(backup.status()).toMatchObject({ ok: true, text: expect.stringContaining('Last copy on 28 Dec, 15:57 IST') });
  });
  it('the app makes the copy by itself, and Connect shows it', async () => {
    const s = await testServer({ db, now: () => at('16:00'), backupDir: dir });
    expect(s.rt.connect().backup.ok).toBe(false);
    s.rt.second();
    expect(s.rt.connect().backup.ok).toBe(true);
    expect(readdirSync(dir)).toEqual(['tradepilot-2026-12-28.db']);
    await s.close();
  });
});
