import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from 'lightweight-charts';

export interface ChartTag {
  time: Time;
  /** The price the tag sits next to: the low of the candle for a tag below it, the high for one above. */
  price: number;
  below: boolean;
  text: string;
  exit: boolean;
}

const HEIGHT = 17;
const GAP = 6;
const FONT = "700 11px 'JetBrains Mono Variable', monospace";

/** Small labels for entries and exits. A tag that would cover an earlier one moves further from its candle. */
export class ChartTags implements ISeriesPrimitive<Time> {
  private tags: ChartTag[] = [];
  private on: SeriesAttachedParameter<Time> | null = null;
  private readonly views: IPrimitivePaneView[] = [{ zOrder: () => 'top', renderer: () => ({ draw: (target) => this.draw(target) }) }];

  attached(on: SeriesAttachedParameter<Time>): void {
    this.on = on;
  }
  detached(): void {
    this.on = null;
  }
  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }
  set(tags: ChartTag[]): void {
    this.tags = tags;
    this.on?.requestUpdate();
  }

  private draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    const { on } = this;
    if (!on) return;
    target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
      c.font = FONT;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const drawn: { left: number; right: number; top: number }[] = [];
      for (const t of this.tags) {
        const x = on.chart.timeScale().timeToCoordinate(t.time);
        const y = on.series.priceToCoordinate(t.price);
        if (x === null || y === null || x < 0 || x > mediaSize.width) continue;
        const width = c.measureText(t.text).width + 10;
        const left = Math.max(0, Math.min(mediaSize.width - width, x - width / 2));
        const step = t.below ? HEIGHT + 2 : -HEIGHT - 2;
        let top = t.below ? y + GAP : y - GAP - HEIGHT;
        while (drawn.some((d) => left < d.right && left + width > d.left && Math.abs(top - d.top) < HEIGHT)) top += step;
        top = Math.max(0, Math.min(mediaSize.height - HEIGHT, top));
        drawn.push({ left, right: left + width, top });
        c.beginPath();
        c.roundRect(left + 0.5, top + 0.5, width - 1, HEIGHT - 1, 4);
        c.fillStyle = t.exit ? '#17181b' : '#f5f1e8';
        c.fill();
        c.strokeStyle = t.exit ? '#a3a29b' : '#f5f1e8';
        c.stroke();
        c.fillStyle = t.exit ? '#f5f1e8' : '#0b0b0b';
        c.fillText(t.text, left + width / 2, top + HEIGHT / 2 + 0.5);
      }
    });
  }
}
