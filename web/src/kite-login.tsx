import { useState } from 'react';
import { api } from './api.ts';

/** One tap from anywhere. The login itself happens on Zerodha's own page (S4). */
export function KiteLoginButton({ disabled = false }: { disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { url } = await api<{ url: string }>('/api/kite/login-url', 'POST');
      location.assign(url);
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <>
      <button className="main" disabled={busy || disabled} onClick={() => void go()}>{busy ? 'Opening Zerodha…' : 'Log in to Zerodha'}</button>
      {problem && <p className="problem" role="alert">{problem}</p>}
    </>
  );
}
