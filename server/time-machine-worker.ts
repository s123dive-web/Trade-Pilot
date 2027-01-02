// O22: the replay runs in a thread of its own, so prices, checks and screens never wait for it. It opens timemachine.db and nothing else.
import { parentPort, workerData } from 'node:worker_threads';
import { fiveMinuteBars, poolOf, replay, type Trade } from '../core/timemachine.ts';
import { HistoryStore } from './history-store.ts';

export interface ReplayJob {
  path: string;
  underlying: string;
  day: string;
  trade: Trade;
}
export type ReplayAnswer = ReturnType<typeof replay>;

export function playTrade({ path, underlying, day, trade }: ReplayJob): ReplayAnswer {
  const store = new HistoryStore(path);
  try {
    const id = store.named(underlying)?.id;
    const days = id === undefined ? [] : store.days(id, 'minute').filter((d) => d.day < day).map((d) => ({ day: d.day, bars: fiveMinuteBars(store.bars(id, 'minute', d.day) ?? []) }));
    return replay(trade, poolOf(days, day));
  } finally {
    store.close();
  }
}

if (parentPort) parentPort.postMessage(playTrade(workerData as ReplayJob));
