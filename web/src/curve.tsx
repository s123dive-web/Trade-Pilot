import { useState } from 'react';
import { formatRupees } from '../../core/money.ts';
import { shortTime } from '../../core/time.ts';
import type { Results } from '../../server/api-types.ts';

/** Net result after each closed trade. One line, so no legend. The numbers beside it are always there; pointing at the line adds the exact one. */
export function Curve({ points }: { points: Results['curve'] }) {
  const [at, setAt] = useState<number | null>(null);
  const all = [{ ts: 0, net: 0 }, ...points];
  const lo = Math.min(...all.map((p) => p.net));
  const hi = Math.max(...all.map((p) => p.net));
  // In percent of the plot, so the line, the dot and the numbers share one scale at any width.
  const x = (i: number) => (i / Math.max(1, all.length - 1)) * 100;
  const y = (v: number) => ((hi - v) / (hi - lo || 1)) * 100;
  const last = all.length - 1;
  const here = Math.min(at ?? last, last);
  const seen = all[here]!;
  const move = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    setAt(Math.max(0, Math.min(last, Math.round(((clientX - r.left) / r.width) * last))));
  };
  // Zero always has its number. The highest and lowest get one where it does not sit on top of that.
  const marks = [0, ...[hi, lo].filter((v) => Math.abs(y(v) - y(0)) > 9)];
  return (
    <figure className="curve">
      <figcaption>{at === null ? 'Net result after each trade' : here === 0 ? 'Start: ₹0.00' : `After trade ${here}, ${shortTime(seen.ts)}: ${formatRupees(seen.net)}`}</figcaption>
      <div className="plot">
        <svg
          viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Net result after each closed trade. The list Trade by trade has the same numbers."
          onPointerMove={(e) => move(e.clientX, e.currentTarget)} onPointerDown={(e) => move(e.clientX, e.currentTarget)} onPointerLeave={() => setAt(null)}
        >
          <line x1="0" x2="100" y1={y(0)} y2={y(0)} className="zero" />
          <polyline points={all.map((p, i) => `${x(i)},${y(p.net)}`).join(' ')} />
          {at !== null && <line x1={x(here)} x2={x(here)} y1="0" y2="100" className="cross" />}
        </svg>
        <div className="dot" aria-hidden="true"><b style={{ left: `${x(here)}%`, top: `${y(seen.net)}%` }} /></div>
        {marks.map((v) => <span key={v} className="num" style={{ top: `${y(v)}%` }}>{formatRupees(v, 0)}</span>)}
      </div>
      <div className="ends2"><span>Start</span><span>{shortTime(all[last]!.ts)}</span></div>
    </figure>
  );
}
