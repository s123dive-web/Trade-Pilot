import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState } from '../../server/api-types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** Set by the app: called when the session has ended. */
export const session = { onEnded: (): void => undefined };

export async function api<T>(path: string, method: 'GET' | 'POST' | 'PUT' = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, method === 'GET' ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new ApiError(0, 'The server did not answer. Check your connection, then try again.', null);
  }
  const data = (await res.json().catch(() => null)) as unknown;
  if (res.ok) return data as T;
  if (res.status === 401 && path !== '/api/login') session.onEnded();
  const said = data as { error?: string; why?: string; errors?: Record<string, string> } | null;
  throw new ApiError(res.status, said?.error ?? said?.why ?? Object.values(said?.errors ?? {})[0] ?? 'The server gave an unexpected answer. Try again.', data);
}

export type Load<T> = { data: T | null; error: string | null; loading: boolean; reload: () => void; set: (v: T) => void };

export function useApi<T>(path: string): Load<T> {
  const [got, setGot] = useState<{ path: string; data: T | null; error: string | null } | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    api<T>(path).then(
      (data) => live && setGot({ path, data, error: null }),
      (err: Error) => live && setGot((was) => ({ path, data: was?.path === path ? was.data : null, error: err.message })),
    );
    return () => {
      live = false;
    };
  }, [path, round]);
  const current = got?.path === path ? got : null;
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    loading: current === null,
    reload: useCallback(() => setRound((n) => n + 1), []),
    set: useCallback((data: T) => setGot({ path, data, error: null }), [path]),
  };
}

const QUIET_MS = 12_000;

/** Live state. The server sends one at least every 5 seconds, so silence means the link is down. */
export function useLiveState(on: boolean): { state: AppState | null; connected: boolean; error: string | null } {
  const [state, setState] = useState<AppState | null>(null);
  const [connected, setConnected] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const tries = useRef(0);

  useEffect(() => {
    if (!on) return;
    let socket: WebSocket | null = null;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let done = false;

    const again = (): void => {
      if (done) return;
      setConnected(false);
      clearTimeout(retry);
      retry = setTimeout(open, Math.min(1000 * 2 ** tries.current++, 15_000));
    };
    const heard = (): void => {
      clearTimeout(quiet);
      quiet = setTimeout(() => socket?.close(), QUIET_MS);
    };
    const open = (): void => {
      // A plain request first: it shows the page fast, and tells a closed session from a dead server.
      api<AppState>('/api/state').then(
        (s) => {
          if (done) return;
          setState(s);
          setError(null);
          socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
          socket.onopen = () => {
            tries.current = 0;
            setConnected(true);
            heard();
          };
          socket.onmessage = (e) => {
            heard();
            setState(JSON.parse(String(e.data)) as AppState);
          };
          socket.onclose = again;
        },
        (err: Error) => {
          if (done) return;
          setError(err.message);
          again();
        },
      );
    };
    open();
    return () => {
      done = true;
      clearTimeout(quiet);
      clearTimeout(retry);
      if (socket) socket.onclose = null;
      socket?.close();
    };
  }, [on]);

  return { state, connected, error };
}
