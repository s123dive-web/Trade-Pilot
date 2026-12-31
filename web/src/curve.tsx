import { useState } from 'react';
import { formatRupees } from '../../core/money.ts';
import { shortTime } from '../../core/time.ts';
import type { ModeResults } from '../../server/api-types.ts';
import { Money } from './ui.tsx';

/** One line, with a total for every moment. */
export interface Line {
  name: string;
  className: string;
  at: number[];
}

/** The sets of rules to tell apart: default and tuned while there are two, and each named strategy that has traded (D86, D103). */
export function setsOf(r: ModeResults): { id: string; name: string; title: string; className: string }[] {
  if (!r.sets && !r.named) return [];
  const base = [{ id: 'default', name: 'Default', title: 'Default values', className: 'default' }, { id: 'tuned', name: 'Tuned', title: 'Tuned values', className: 'tuned' }];
  return [...base.filter((b) => r.sets || r.list.some((t) => t.set === b.id)), ...(r.named ?? []).map(({ name }) => ({ id: name, name, title: name, className: `named ${name.toLowerCase().split(' ').slice(0, 2).join('-')}` }))];
}

/** The running total after each closed trade of every trade together, and of each set on its own while there are two (D86).
    Every line has a point for every trade, so a set stays level while the other one closes a trade. */
export function Curve({ r }: { r: ModeResults }) {
  const times = [0, ...r.list.map((t) => t.ts)];
  const totalOf = (set?: string) => {
    let sum = 0;
    return [0, ...r.list.map((t) => (sum += !set || t.set === set ? t.net : 0))];
  };
  return (
    <Lines
      lines={[
        ...setsOf(r).toReversed().map((s) => ({ name: s.name, className: s.className, at: totalOf(s.id) })),
        { name: 'All trades', className: 'all', at: totalOf() },
      ]}
      title="Net result after each trade" when={(i) => `After trade ${i}, ${shortTime(times[i]!)}`} end={shortTime(times.at(-1)!)}
      label={`Net result after each closed trade${setsOf(r).length > 0 ? `: all trades, and ${setsOf(r).map((s) => s.title).join(', ')}` : ''}. The list Trade by trade has the same numbers.`}
    />
  );
}

/** The last line is drawn on top and named first. The numbers beside it are always there; pointing at the lines shows the exact ones of that moment. */
export function Lines({ lines, title, when, end, label }: { lines: Line[]; title: string; when: (i: number) => string; end: string; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const lo = Math.min(...lines.flatMap((l) => l.at));
  const hi = Math.max(...lines.flatMap((l) => l.at));
  // In percent of the plot, so the lines, the dots and the numbers share one scale at any width.
  const last = lines[0]!.at.length - 1;
  const x = (i: number) => (i / Math.max(1, last)) * 100;
  const y = (v: number) => ((hi - v) / (hi - lo || 1)) * 100;
  const here = Math.min(at ?? last, last);
  const move = (clientX: number, el: Element) => {
    const box = el.getBoundingClientRect();
    setAt(Math.max(0, Math.min(last, Math.round(((clientX - box.left) / box.width) * last))));
  };
  // Zero always has its number. The highest and lowest get one where it does not sit on top of that.
  const marks = [0, ...[hi, lo].filter((v) => Math.abs(y(v) - y(0)) > 9)];
  const words = at === null ? title : here === 0 ? 'Start' : when(here);
  return (
    <figure className="curve">
      <figcaption>{words}{lines.length === 1 && at !== null && `: ${formatRupees(lines[0]!.at[here]!)}`}</figcaption>
      {lines.length > 1 && (
        <ul className="legend3">
          {lines.toReversed().map((l) => <li key={l.name} className={l.className}><span>{l.name}</span><Money paise={l.at[here]!} signed /></li>)}
        </ul>
      )}
      <div className="plot">
        <svg
          viewBox="0 0 100 100" preserveAspectRatio="none" role="img"
          aria-label={label}
          onPointerMove={(e) => move(e.clientX, e.currentTarget)} onPointerDown={(e) => move(e.clientX, e.currentTarget)} onPointerLeave={() => setAt(null)}
        >
          <line x1="0" x2="100" y1={y(0)} y2={y(0)} className="zero" />
          {lines.map((l) => <polyline key={l.name} className={l.className} points={l.at.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />)}
          {at !== null && <line x1={x(here)} x2={x(here)} y1="0" y2="100" className="cross" />}
        </svg>
        <div className="dot" aria-hidden="true">{lines.map((l) => <b key={l.name} className={l.className} style={{ left: `${x(here)}%`, top: `${y(l.at[here]!)}%` }} />)}</div>
        {marks.map((v) => <span key={v} className="num" style={{ top: `${y(v)}%` }}>{formatRupees(v, 0)}</span>)}
      </div>
      <div className="ends2"><span>Start</span><span>{end}</span></div>
    </figure>
  );
}
