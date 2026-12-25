import { cn } from '@/lib/utils';
import { SIDE_COLORS, cardDate, overviewText, withCardUnit, type CardData, type CardSeries } from '@/utils/overviewCards';
import { MiniTrend } from './MiniTrend';

function Change({ change }: { change: CardSeries['change'] }) {
  if (!change) return null;
  return (
    <span title={`Since the first value${change.better === undefined ? '' : change.better ? ' – better' : ' – worse'}`} className={cn('text-xs tabular-nums', 
      change.better === undefined ? 'text-muted-foreground' : change.better ? 'text-green-600 dark:text-green-500' : 'text-red-600 dark:text-red-500')}>
      {change.text}
    </span>
  );
}

/** One card of the overview: latest value (left / right with LSI), change, small chart, goal */
export function OverviewCardView({ data, numberOnly, onOpen }: { data: CardData; numberOnly?: boolean; onOpen?: () => void }) {
  const t = overviewText();
  const sided = data.series.length > 1;
  // Without the chart: large numbers with the value before
  const previous = (s: CardSeries) => (numberOnly && s.previous
    ? <p className="mt-0.5 text-xs text-muted-foreground">{t.previous} {withCardUnit(s.previous.text, data.unit)}<span className="block text-[10px]">{cardDate(s.previous.t)}</span></p>
    : null);
  const sub = [data.note, data.latestT !== undefined ? cardDate(data.latestT) : null].filter(Boolean).join(' · ');
  const heading = <>{data.title}{data.metric && <span className="block">{data.metric}</span>}</>;
  return (
    <>
      {/* Room for the handle in the corner */}
      <div className="pr-6">
        {onOpen
          ? <button type="button" onClick={onOpen} className="text-left text-sm font-semibold leading-snug hover:underline">{heading}</button>
          : <p className="text-sm font-semibold leading-snug">{heading}</p>}
        {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
      </div>
      {data.latestT === undefined ? <p className="text-sm text-muted-foreground">{t.noValues}</p> : sided ? (
        <div className={cn('flex flex-wrap gap-x-5', numberOnly ? 'my-auto items-start gap-x-8 gap-y-3 py-2' : 'items-end gap-y-1')}>
          {data.series.map(s => (
            <div key={s.side}>
              <p className="flex items-baseline gap-1.5 text-xs font-medium" style={{ color: SIDE_COLORS[s.side!] }}>
                {s.side === 'L' ? t.left : t.right}<Change change={s.change} />
              </p>
              <p className={cn('font-bold tabular-nums leading-tight', numberOnly ? 'text-4xl' : 'text-xl')}>
                {s.latest ?? '–'}{s.latest && data.unit && <span className="ml-1 text-xs font-normal text-muted-foreground">{data.unit}</span>}
              </p>
              {/* Last tested on another day than the other side */}
              {s.latestT !== undefined && s.latestT !== data.latestT && <p className="text-[10px] text-muted-foreground">{cardDate(s.latestT)}</p>}
              {previous(s)}
            </div>
          ))}
          {data.lsi !== null && (
            <div className={numberOnly ? 'flex basis-full items-baseline gap-1.5' : 'ml-auto text-right'}>
              <p className="text-xs text-muted-foreground">{t.lsi}</p>
              <p className={cn('font-semibold tabular-nums leading-tight', numberOnly ? 'text-base' : 'text-sm')}>{data.lsi}%</p>
            </div>
          )}
        </div>
      ) : (
        <div className={cn(numberOnly && 'my-auto py-2')}>
          <p className="flex items-baseline gap-1.5">
            <span className={cn('font-bold tabular-nums leading-tight', numberOnly ? 'text-4xl' : 'text-2xl')}>{data.series[0].latest}</span>
            {data.unit && <span className="text-xs text-muted-foreground">{data.unit}</span>}
            <span className="ml-auto"><Change change={data.series[0].change} /></span>
          </p>
          {previous(data.series[0])}
        </div>
      )}
      {!numberOnly && <div className="mt-auto pt-1"><MiniTrend data={data} /></div>}
      {data.goals.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t.goal}{' '}
          {data.goals.map((g, i) => (
            <span key={i}>
              {i > 0 && ' · '}
              {g.side && <span style={{ color: SIDE_COLORS[g.side] }}>{g.side === 'L' ? t.left : t.right} </span>}
              {/^[-+]?[\d.,]+$/.test(g.text) ? withCardUnit(g.text, data.unit) : g.text}
            </span>
          ))}
        </p>
      )}
    </>
  );
}
