import type { AppState } from '../../server/api-types.ts';

/** O21: what is going on with a watched stock. For looking at only. */
export function Marks({ of }: { of: AppState['marks'][string] | undefined }) {
  if (!of) return null;
  return (
    <p className="marks">
      {of.moving !== undefined && <span className="tag">Moving {of.moving > 0 ? '+' : '−'}{Math.abs(of.moving).toFixed(1)}%</span>}
      {of.results && <span className="tag exit">Results today</span>}
    </p>
  );
}
