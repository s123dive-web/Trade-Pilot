import { useState } from 'react';
import { api } from '../api.ts';
import { Brand, Credit, Logo } from '../ui.tsx';

export function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/login', 'POST', { password });
      onDone();
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <form
      className="login"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h1><Logo /><Brand /></h1>
      <Credit />
      <p>This is your TradePilot password, not your Zerodha password. This app never asks for your Zerodha password, PIN or TOTP.</p>
      <label>
        TradePilot password
        <input type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {problem && <p className="problem" role="alert">{problem}</p>}
      <button className="main" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
    </form>
  );
}
