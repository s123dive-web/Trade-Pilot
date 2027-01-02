import type { ReactNode } from 'react';
import type { Tone } from '../../server/api-types.ts';
import { formatRupees } from '../../core/money.ts';

const ICONS = {
  today: 'M4 19V10M10 19V5M16 19v-7M22 19H2',
  charts: 'M7 3v4M7 15v5M4 7h6v8H4zM17 4v5M17 17v4M14 9h6v8h-6z',
  scan: 'M10 17a7 7 0 100-14 7 7 0 000 14zM15 15l6 6M7 10h6M10 7v6',
  journal: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h3',
  results: 'M3 17l6-6 4 4 8-9M15 6h6v6',
  connect: 'M9 15l6-6M8 11l-2 2a4 4 0 006 6l2-2M16 13l2-2a4 4 0 00-6-6l-2 2',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  warn: 'M12 4l9 16H3zM12 10v4M12 17v.5',
  info: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 11v5M12 8v.5',
  stop: 'M8 3h8l5 5v8l-5 5H8l-5-5V8zM12 8v5M12 16v.5',
  check: 'M5 12l5 5 9-10',
  end: 'M7 7h10v10H7z',
  cross: 'M6 6l12 12M18 6L6 18',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  dash: 'M6 12h12',
  SCANNER: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 12l5-5M12 16a4 4 0 110-8',
  RISK: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM9 12l2 2 4-4',
  SIZER: 'M4 20h16M6 20v-5M11 20V10M16 20V5',
  EXECUTOR: 'M5 6l6 6-6 6M12 6l6 6-6 6',
  LOGGER: 'M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
  EQUITY: 'M4 4v16h16M8 15l4-5 3 3 5-7',
  EXPLAINER: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
} as const;
export type IconName = keyof typeof ICONS;
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

/** Profit or loss: arrow, sign and colour together, so colour is never the only signal. */
export function Money({ paise, signed = false }: { paise: number; signed?: boolean }) {
  if (!signed) return <span className="num">{formatRupees(paise)}</span>;
  const tone = paise > 0 ? 'good' : paise < 0 ? 'bad' : 'flat';
  return (
    <span className={`num money ${tone}`}>
      <Icon name={paise > 0 ? 'up' : paise < 0 ? 'down' : 'dash'} size={14} />
      {paise > 0 ? '+' : ''}
      {formatRupees(paise)}
    </span>
  );
}

/** A paper plane on gold. The same drawing as public/icon.svg. */
export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="logo-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff0b0" /><stop offset="0.45" stopColor="#f3cf4e" /><stop offset="1" stopColor="#c98a1b" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#logo-gold)" />
      <path d="M26 6 5.5 14.7l8.7 3.1z" fill="#1a1403" />
      <path d="M26 6l-8.7 20.5-3.1-8.7z" fill="#5c430c" />
    </svg>
  );
}
export function Brand() {
  return <span className="brand">Trade<b>Pilot</b></span>;
}
/** The owner's own line, asked for under the logo. */
export function Credit() {
  return <small className="credit">Built with AI, architected by Suresh Dongardive</small>;
}

export function Banner({ tone, title, children, action }: { tone: Tone; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`banner ${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <Icon name={tone === 'info' ? 'info' : tone === 'warn' ? 'warn' : 'stop'} />
      <div>
        <strong>{title}</strong>
        {children && <p>{children}</p>}
        {action}
      </div>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <div className="loading" role="status" aria-label={`Loading ${what}`}>
      <span /> <span /> <span />
    </div>
  );
}
export function Failed({ error, retry }: { error: string; retry: () => void }) {
  return (
    <Banner tone="bad" title="This page did not load" action={<button onClick={retry}>Try again</button>}>
      {error}
    </Banner>
  );
}
export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Card({ title, note, children, id, className = '' }: { title?: ReactNode; note?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  return (
    <section className={`card ${className}`} id={id}>
      {title && (
        <header>
          <h2>{title}</h2>
          {note && <span className="note">{note}</span>}
        </header>
      )}
      {children}
    </section>
  );
}
