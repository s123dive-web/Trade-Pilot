// D62: the app starts again by itself, and one failed step does not stop it.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepRunning, type KeepOptions } from '../../scripts/keep-running.ts';
import { autostart, startupFile, startupScript } from '../../scripts/start-with-windows.ts';
import { BAD_SETUP, PORT_BUSY } from '../../server/exit-codes.ts';
import { paperServer } from '../fixtures/paper.ts';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tp-keep-'));
});
afterEach(() => rmSync(root, { recursive: true }));

/** A stand-in for the server: `body` can use `run`, the number of this start, from 1. */
const rig = (body: string, over: Partial<KeepOptions> = {}) => {
  const count = join(root, 'count');
  const file = join(root, 'app.mjs');
  writeFileSync(count, '');
  writeFileSync(file, `import { appendFileSync, readFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(count)}, 'x');\nconst run = readFileSync(${JSON.stringify(count)}, 'utf8').length;\n${body}`);
  const said: string[] = [];
  const keeper = keepRunning({ file, say: (t) => said.push(t), firstWait: 10, longestWait: 40, portWait: 10, beat: 30, ...over });
  return { keeper, said, starts: () => readFileSync(count, 'utf8').length };
};

describe('D62 the keeper', () => {
  it('starts the app again after a crash, waits longer each time, and ends when the owner closes it', async () => {
    const r = rig('process.exit(run < 4 ? 1 : 0);');
    expect(await r.keeper.done).toBe(0);
    expect(r.starts()).toBe(4);
    expect(r.said).toHaveLength(3);
  });
  it('does not try again when a value in .env is missing', async () => {
    const r = rig(`process.exit(${BAD_SETUP});`);
    expect(await r.keeper.done).toBe(BAD_SETUP);
    expect(r.starts()).toBe(1);
  });
  it('waits while another copy runs, says so once, and takes over', async () => {
    const r = rig(`process.exit(run < 4 ? ${PORT_BUSY} : 0);`);
    expect(await r.keeper.done).toBe(0);
    expect(r.starts()).toBe(4);
    expect(r.said).toEqual([expect.stringContaining('This one takes over if it stops')]);
  });
  it('closes an app that stopped answering and starts it again', async () => {
    const r = rig("if (run === 2) process.exit(0);\nprocess.send('up');\nsetTimeout(() => { for (;;); }, 20);");
    expect(await r.keeper.done).toBe(0);
    expect(r.starts()).toBe(2);
    expect(r.said[0]).toContain('stopped answering');
  });
  it('stop lets the app end properly and starts nothing', async () => {
    const r = rig("process.send('up');\nsetInterval(() => undefined, 1000);\nprocess.once('disconnect', () => process.exit(0));", { beat: 5000 });
    await vi.waitFor(() => expect(r.starts()).toBe(1), { timeout: 5000 });
    await new Promise((done) => setTimeout(done, 200));
    r.keeper.stop();
    expect(await r.keeper.done).toBe(0);
    expect(r.starts()).toBe(1);
  });
  it('a second copy never opens the database', async () => {
    const other = createServer();
    const port = await new Promise<number>((done) => other.listen(0, '127.0.0.1', () => done((other.address() as { port: number }).port)));
    const env = { ...process.env, OWNER_PASSWORD_HASH: 'scrypt$made-up', SESSION_SECRET: 'x'.repeat(32), DATA_KEY: Buffer.alloc(32).toString('base64'), DATA_DIR: join(root, 'data'), PORT: String(port) };
    const code = await new Promise((done) => spawn(process.execPath, ['server/main.ts'], { env, stdio: 'ignore' }).once('close', done));
    other.close();
    expect(code).toBe(PORT_BUSY);
    expect(() => readFileSync(join(root, 'data', 'tradepilot.db'))).toThrow('ENOENT');
  }, 20_000);
});

describe('D62 start with Windows', () => {
  it('writes one small file for this folder, and takes it away again', () => {
    mkdirSync(dirname(startupFile(root)), { recursive: true });
    expect(autostart(true, root, 'C:\\Users\\A B\\Trade-Pilot')).toContain('now starts when you sign in');
    expect(readFileSync(startupFile(root), 'utf8').split('\r\n')).toEqual(['@echo off', 'chcp 65001 >nul', 'cd /d "C:\\Users\\A B\\Trade-Pilot"', 'start "TradePilot" /min cmd /k npm.cmd start', '']);
    expect(autostart(false, root, '')).toContain('no longer');
    expect(autostart(false, root, '')).toContain('already off');
    expect(startupScript('C:\\100%')).toContain('"C:\\100%%"');
  });
});

describe('D62 a failed step', () => {
  it('a save that fails is shown, the later steps still run, and the app recovers', async () => {
    const p = await paperServer({ at: '10:00' });
    try {
      await p.rt.switchMode('PAPER');
      const full = vi.spyOn(p.db, 'getKv').mockImplementation(() => {
        throw new Error('database or disk is full');
      });
      const events = vi.spyOn(p.db, 'livePositions');
      expect(() => p.rt.second()).not.toThrow();
      expect(events).toHaveBeenCalled(); // the PAPER timer comes after the step that failed
      full.mockRestore();
      expect(p.rt.state().conditions.map((c) => c.id)).toContain('STEP_FAILED');
      p.advance(61_000);
      await p.step();
      expect(p.rt.state().conditions.map((c) => c.id)).not.toContain('STEP_FAILED');
    } finally {
      await p.close();
    }
  });
});
