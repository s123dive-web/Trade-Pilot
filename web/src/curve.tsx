import { useState } from 'react';
import { formatRupees } from '../../core/money.ts';
import { istDateTime } from '../../core/time.ts';
import type { Results } from '../../server/api-types.ts';

const W = 320;
const H = 140;
const PAD = 8;

/** Net result after each closed trade. One line, so no legend. */
export function Curve({ points }: { points: Results['curve'] }) {
  const [at, setAt] = useState<number | null>(null);
  const all = [{ ts: 0, net: 0 }, ...points];
  const lo = Math.min(...all.map((p) => p.net));
  const hi = Math.max(...all.map((p) => p.net));
  const x = (i: number) => PAD + (i / Math.max(1, all.length - 1)) * (W - 2 * PAD);
  const y = (v: number) => PAD + ((hi - v) / (hi - lo || 1)) * (H - 2 * PAD);
  const seen = at === null ? null : all[at]!;
  const move = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const i = Math.round((((clientX - r.left) / r.width) * W - PAD) / ((W - 2 * PAD) / Math.max(1, all.length - 1)));
    setAt(Math.max(0, Math.min(all.length - 1, i)));
  };
  return (
    <figure className="curve">
      <figcaption>
        {seen ? (at === 0 ? 'Start: ₹0.00' : `Trade ${at}, ${istDateTime(seen.ts)}: ${formatRupees(seen.net)}`) : `Net result after each trade, from ${formatRupees(lo, 0)} to ${formatRupees(hi, 0)}`}
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Net result after each closed trade. The table below has the same numbers."
        onPointerMove={(e) => move(e.clientX, e.currentTarget)} onPointerDown={(e) => move(e.clientX, e.currentTarget)} onPointerLeave={() => setAt(null)}
      >
        <line x1={PAD} x2={W - PAD} y1={y(0)} y2={y(0)} className="zero" />
        <polyline points={all.map((p, i) => `${x(i)},${y(p.net)}`).join(' ')} />
        {seen && (
          <>
            <line x1={x(at!)} x2={x(at!)} y1={PAD} y2={H - PAD} className="cross" />
            <circle cx={x(at!)} cy={y(seen.net)} r="4" />
          </>
        )}
      </svg>
      <details>
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr><th>Trade</th><th>Closed (IST)</th><th>Net so far</th></tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={i}><td>{i + 1}</td><td>{istDateTime(p.ts)}</td><td className="num">{formatRupees(p.net)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
