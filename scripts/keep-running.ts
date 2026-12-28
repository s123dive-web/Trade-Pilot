// D62: starts TradePilot and starts it again when it stops by itself or stops answering. `npm start` runs this.
import { fork } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { BAD_SETUP, BEAT_MS, PORT_BUSY } from '../server/exit-codes.ts';

export interface KeepOptions {
  file: string;
  execArgv?: string[];
  say?: (text: string) => void;
  /** Waits between tries, in ms. Only tests change these. */
  firstWait?: number;
  longestWait?: number;
  portWait?: number;
  /** After this long without a fault, the waits start small again. */
  settled?: number;
  beat?: number;
}
export interface Keeper {
  /** Resolves with the exit code once nothing is started again. */
  done: Promise<number>;
  stop: () => void;
}
/** Twelve silent looks in a row: a minute. Looks are counted instead of time, so a night of sleep is not silence. */
const SILENT_LOOKS = 12;
/** Closing waits for a request that is on its way to Zerodha, but not for ever. */
const STOP_GRACE_MS = 30_000;

export function keepRunning(o: KeepOptions): Keeper {
  const { say = (t) => console.log(t), firstWait = 2_000, longestWait = 60_000, portWait = 30_000, settled = 5 * 60_000, beat = BEAT_MS } = o;
  let stopping = false;
  let wait = firstWait;
  let busySaid = false;
  let kill = (): void => undefined;
  let wake = (): void => undefined;

  const once = () =>
    new Promise<number>((resolve) => {
      const child = fork(o.file, [], { execArgv: o.execArgv ?? [], stdio: 'inherit' });
      let silent = 0;
      let heard = false;
      child.on('message', () => {
        heard = true;
        silent = 0;
      });
      const look = setInterval(() => {
        // Before the first sign of life it is still starting.
        if (!heard || ++silent < SILENT_LOOKS) return;
        say('TradePilot stopped answering. Closing it to start it again.');
        child.kill('SIGKILL');
      }, beat);
      // The server ends itself properly when this line drops. On Windows a signal would cut it off.
      kill = () => {
        if (child.connected) child.disconnect();
        setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS).unref();
      };
      child.once('error', () => undefined);
      child.once('exit', (code) => {
        clearInterval(look);
        kill = () => undefined;
        resolve(code ?? 1);
      });
    });
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const run = async (): Promise<number> => {
    for (;;) {
      const began = performance.now();
      const code = await once();
      if (stopping || code === 0) return 0;
      if (code === BAD_SETUP) return code;
      if (code === PORT_BUSY) {
        if (!busySaid) say('If another TradePilot window is open, use that one. This one takes over if it stops.');
        busySaid = true;
        await pause(portWait);
      } else {
        busySaid = false;
        if (performance.now() - began >= settled) wait = firstWait;
        say(`TradePilot stopped. Starting it again in ${Math.round(wait / 1000)} seconds.`);
        await pause(wait);
        wait = Math.min(wait * 2, longestWait);
      }
      if (stopping) return 0;
    }
  };
  return {
    done: run(),
    stop: () => {
      stopping = true;
      kill();
      wake();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keeper = keepRunning({ file: 'server/main.ts', execArgv: ['--env-file-if-exists=.env'] });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, keeper.stop);
  process.exitCode = await keeper.done;
}
