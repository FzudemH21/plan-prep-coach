import { useState } from 'react';
import { SIDE_COLORS, cardDate, cardNumber, miniChart, overviewText, withCardUnit, type CardData, type Side } from '@/utils/overviewCards';

const W = 260;
const H = 92;

/** The small chart of an overview card: a few values on the y-axis, first and last date below, exact values and date on hover */
export function MiniTrend({ data }: { data: CardData }) {
  const [hover, setHover] = useState<number | null>(null);
  const chart = miniChart(data, W, H);
  if (!chart) return null;
  const t = overviewText();
  const color = (side?: Side) => (side ? SIDE_COLORS[side] : 'hsl(var(--primary))');
  const dots = chart.lines.flatMap(l => l.dots.map(d => ({ ...d, side: l.side })));
  const active = dots.filter(d => d.t === hover);

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    setHover(dots.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a)).t);
  };
  const label = chart.lines.map(l => [
    l.side ? (l.side === 'L' ? t.left : t.right) : '',
    l.dots.map(d => `${cardDate(d.t)}: ${withCardUnit(cardNumber(d.v), data.unit)}`).join(', '),
  ].filter(Boolean).join(' ')).join('; ');

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full touch-pan-y" role="img" aria-label={`${data.title}. ${label}`}
        onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)}>
        {chart.ticks.map(tick => (
          <g key={tick.label}>
            <line x1={chart.left} x2={W} y1={tick.y} y2={tick.y} className="stroke-border" strokeWidth={0.8} />
            <text x={chart.left - 5} y={tick.y} dy="0.35em" textAnchor="end" fontSize={9} className="fill-muted-foreground">{tick.label}</text>
          </g>
        ))}
        {chart.goals.map((g, i) => (
          <line key={i} x1={chart.left} x2={W} y1={g.y} y2={g.y} strokeDasharray="5 4" strokeWidth={1.2} opacity={0.6}
            stroke={g.side ? SIDE_COLORS[g.side] : 'hsl(var(--muted-foreground))'} />
        ))}
        {active[0] && <line x1={active[0].x} x2={active[0].x} y1={0} y2={H} className="stroke-border" />}
        {chart.lines.map((l, i) => (
          <g key={i}>
            <polyline points={l.dots.map(d => `${d.x},${d.y}`).join(' ')} fill="none" stroke={color(l.side)} strokeWidth={1.8} strokeLinejoin="round" />
            {l.dots.map((d, j) => <circle key={j} cx={d.x} cy={d.y} r={d.t === hover ? 4.2 : 2.8} fill={color(l.side)} />)}
          </g>
        ))}
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground" style={{ paddingLeft: `${(chart.left / W) * 100}%` }}>
        {chart.first === chart.last
          ? <span className="mx-auto">{cardDate(chart.first)}</span>
          : <><span>{cardDate(chart.first)}</span><span>{cardDate(chart.last)}</span></>}
      </div>
      {active.length > 0 && (
        <div className="pointer-events-none absolute bottom-full z-20 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-xs shadow-md"
          style={{ left: `${Math.min(78, Math.max(22, (active[0].x / W) * 100))}%` }}>
          <p className="text-muted-foreground">{data.weekly ? `${t.to} ` : ''}{cardDate(active[0].t)}</p>
          {active.map((d, i) => (
            <p key={i} className="font-medium">
              {d.side && <span className="mr-1.5" style={{ color: SIDE_COLORS[d.side] }}>{d.side === 'L' ? t.left : t.right}</span>}
              {withCardUnit(cardNumber(d.v), data.unit)}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
