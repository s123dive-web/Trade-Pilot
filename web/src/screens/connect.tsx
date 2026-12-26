import type { ReactNode } from 'react';
import type { ConnectState } from '../../../server/api-types.ts';
import { useApi } from '../api.ts';
import { Card, Failed, Icon, Loading } from '../ui.tsx';

export function Connect() {
  const { data, error, loading, reload } = useApi<ConnectState>('/api/connect');
  return (
    <>
      <h1>Connect</h1>
      {error && <Failed error={error} retry={reload} />}
      {loading && <Loading what="connection status" />}
      {data && (
        <>
          <Card title="Zerodha session">
            <Status ok={data.kite.loggedIn}>{data.kite.text}</Status>
          </Card>
          <Card title="Live prices"><Status ok={data.feed.connected}>{data.feed.text}</Status></Card>
          <Card title="Charges file"><Status ok={data.charges.ok}>{data.charges.text}</Status></Card>
          <Card title="Holidays file"><Status ok={data.holidays.ok}>{data.holidays.text}</Status></Card>
          <Card title="Static IP"><Status ok={null}>{data.staticIp.text}</Status></Card>
        </>
      )}
    </>
  );
}

function Status({ ok, children }: { ok: boolean | null; children: ReactNode }) {
  return (
    <p className={`status ${ok === null ? 'flat' : ok ? 'good' : 'warn'}`}>
      <Icon name={ok === null ? 'info' : ok ? 'check' : 'warn'} />
      <span><strong>{ok === null ? 'Not needed now' : ok ? 'Ready' : 'Not ready'}.</strong> {children}</span>
    </p>
  );
}
