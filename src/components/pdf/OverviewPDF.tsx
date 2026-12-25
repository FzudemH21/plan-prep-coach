/**
 * OverviewPDF — an athlete's overview as a PDF: header with the coach's logo, the cards in two columns
 * and the coach's text blocks. Loaded on demand (like the other PDFs).
 */
import { Circle, Document, Font, Image, Line, Page, Polyline, StyleSheet, Svg, Text, View } from '@react-pdf/renderer';
import { cardDate, cardNumber, miniChart, overviewText, withCardUnit, type CardData, type Lang, type Side } from '@/utils/overviewCards';

Font.register({
  family: 'Geist',
  fonts: [
    { src: '/fonts/Geist-Regular.ttf', fontWeight: 400 },
    { src: '/fonts/Geist-Medium.ttf', fontWeight: 500 },
    { src: '/fonts/Geist-SemiBold.ttf', fontWeight: 600 },
    { src: '/fonts/Geist-Bold.ttf', fontWeight: 700 },
  ],
});
Font.registerHyphenationCallback((word) => [word]);

export type OverviewPdfItem = { kind: 'card'; data: CardData; numberOnly?: boolean } | { kind: 'text'; text: string };

export interface OverviewPdfProps {
  lang: Lang;
  athleteName: string;
  coachName?: string;
  branding?: { logoBase64?: string; primaryColor?: string; businessName?: string; businessAddress?: string };
  items: OverviewPdfItem[];
}

const L = {
  en: { title: 'Performance overview', by: 'Coach', date: 'Date', page: (p: number, n: number) => `Page ${p} of ${n}` },
  de: { title: 'Leistungsübersicht', by: 'Coach', date: 'Datum', page: (p: number, n: number) => `Seite ${p} von ${n}` },
} as const;

const C = { fg1: '#18181b', fg2: '#57534e', fg3: '#78716c', border: '#e7e5e4', left: '#1e293b', right: '#ea580c', good: '#15803d', bad: '#b91c1c' };
const SIDE: Record<Side, string> = { L: C.left, R: C.right };
const W = 234;
const H = 74;

const s = StyleSheet.create({
  page: { fontFamily: 'Geist', fontSize: 9, color: C.fg1, paddingTop: 36, paddingBottom: 48, paddingHorizontal: 36 },
  row: { flexDirection: 'row', marginBottom: 10 },
  card: { flex: 1, borderWidth: 0.8, borderColor: C.border, borderRadius: 6, padding: 10 },
  small: { fontSize: 7.5, color: C.fg3 },
});

function Card({ data, numberOnly, lang }: { data: CardData; numberOnly?: boolean; lang: Lang }) {
  const t = overviewText(lang);
  const chart = numberOnly ? null : miniChart(data, W, H, { pad: 5, charWidth: 3.8, lang });
  const name = (side?: Side) => (side === 'L' ? t.left : t.right);
  return (
    <View style={s.card}>
      <Text style={{ fontSize: 10, fontWeight: 600 }}>{data.title}{data.metric ? `\n${data.metric}` : ''}</Text>
      <Text style={[s.small, { marginTop: 1, marginBottom: 6 }]}>
        {[data.note, data.latestT !== undefined ? cardDate(data.latestT, lang) : t.noValues].filter(Boolean).join(' · ')}
      </Text>
      {data.latestT !== undefined && (
        <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
          {data.series.map((x, i) => (
            <View key={i} style={{ marginRight: 18 }}>
              {x.side ? <Text style={{ fontSize: 7.5, fontWeight: 500, color: SIDE[x.side] }}>{name(x.side)}</Text> : null}
              <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
                <Text style={{ fontSize: numberOnly ? 24 : x.side ? 14 : 17, fontWeight: 700 }}>{x.latest ?? '–'}</Text>
                {data.unit && x.latest ? <Text style={[s.small, { marginLeft: 2.5 }]}>{data.unit}</Text> : null}
                {x.change ? <Text style={{ fontSize: 7.5, marginLeft: 5, color: x.change.better === undefined ? C.fg3 : x.change.better ? C.good : C.bad }}>{x.change.text}</Text> : null}
              </View>
              {x.latestT !== undefined && x.latestT !== data.latestT ? <Text style={s.small}>{cardDate(x.latestT, lang)}</Text> : null}
              {numberOnly && x.previous ? <Text style={[s.small, { marginTop: 2 }]}>{t.previous} {withCardUnit(x.previous.text, data.unit)}{'\n'}{cardDate(x.previous.t, lang)}</Text> : null}
            </View>
          ))}
          {data.lsi !== null && (
            <View style={{ marginLeft: 'auto', alignItems: 'flex-end' }}>
              <Text style={s.small}>{t.lsi}</Text>
              <Text style={{ fontSize: 10, fontWeight: 600 }}>{cardNumber(data.lsi, lang)}{lang === 'de' ? ' %' : '%'}</Text>
            </View>
          )}
        </View>
      )}
      {chart && (
        <View style={{ marginTop: 6 }}>
          <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
            {chart.ticks.map((tick) => <Line key={`t${tick.label}`} x1={chart.left} x2={W} y1={tick.y} y2={tick.y} stroke={C.border} strokeWidth={0.6} />)}
            {chart.ticks.map((tick) => <Text key={`v${tick.label}`} x={chart.left - 4} y={tick.y + 2.2} textAnchor="end" style={{ fontSize: 6.5, fill: C.fg3 }}>{tick.label}</Text>)}
            {chart.goals.map((g, i) => (
              <Line key={`g${i}`} x1={chart.left} x2={W} y1={g.y} y2={g.y} stroke={g.side ? SIDE[g.side] : C.fg3} strokeWidth={0.8} strokeDasharray="4 3" opacity={0.7} />
            ))}
            {chart.lines.filter(l => l.dots.length > 1).map((l, i) => (
              <Polyline key={`l${i}`} points={l.dots.map(d => `${d.x},${d.y}`).join(' ')} fill="none" stroke={l.side ? SIDE[l.side] : C.left} strokeWidth={1.3} />
            ))}
            {chart.lines.flatMap((l, i) => l.dots.map((d, j) => <Circle key={`c${i}-${j}`} cx={d.x} cy={d.y} r={2} fill={l.side ? SIDE[l.side] : C.left} />))}
          </Svg>
          <View style={{ flexDirection: 'row', justifyContent: chart.first === chart.last ? 'center' : 'space-between', marginTop: 2, paddingLeft: chart.left }}>
            <Text style={{ fontSize: 6.5, color: C.fg3 }}>{cardDate(chart.first, lang)}</Text>
            {chart.first !== chart.last ? <Text style={{ fontSize: 6.5, color: C.fg3 }}>{cardDate(chart.last, lang)}</Text> : null}
          </View>
        </View>
      )}
      {data.goals.length > 0 && (
        <Text style={[s.small, { marginTop: 3 }]}>
          {t.goal} {data.goals.map((g) => `${g.side ? `${name(g.side)} ` : ''}${/^[-+]?[\d.,]+$/.test(g.text) ? withCardUnit(g.text, data.unit) : g.text}`).join(' · ')}
        </Text>
      )}
    </View>
  );
}

/** Two cards per row; a text block takes the full width */
function rowsOf(items: OverviewPdfItem[]): OverviewPdfItem[][] {
  const rows: OverviewPdfItem[][] = [];
  for (const item of items) {
    const last = rows[rows.length - 1];
    if (item.kind === 'card' && last?.length === 1 && last[0].kind === 'card') last.push(item);
    else rows.push([item]);
  }
  return rows;
}

export function OverviewPDF({ lang, athleteName, coachName, branding, items }: OverviewPdfProps) {
  const t = L[lang];
  const accent = branding?.primaryColor && /^#[0-9a-f]{6}$/i.test(branding.primaryColor) ? branding.primaryColor : '#e2522b';
  const studio = branding?.businessName || '';
  return (
    <Document title={`${t.title} – ${athleteName}`} author={studio || coachName || undefined}>
      <Page size="A4" style={s.page}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 10 }}>
          <View style={{ maxWidth: 260 }}>
            {branding?.logoBase64
              ? <Image src={branding.logoBase64} style={{ height: 34, objectFit: 'contain', objectPosition: 'left', marginBottom: 4 }} />
              : null}
            {studio ? <Text style={{ fontWeight: 600 }}>{studio}</Text> : null}
            {branding?.businessAddress ? <Text style={s.small}>{branding.businessAddress.replace(/\s*\n\s*/g, ', ')}</Text> : null}
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            {coachName ? <Text style={s.small}>{t.by}: {coachName}</Text> : null}
            <Text style={s.small}>{t.date}: {cardDate(Date.now(), lang)}</Text>
          </View>
        </View>
        <View style={{ height: 2, backgroundColor: accent, marginBottom: 14 }} />
        <Text style={{ fontSize: 18, fontWeight: 700 }}>{athleteName}</Text>
        <Text style={{ fontSize: 10, color: C.fg2, marginBottom: 12 }}>{t.title}</Text>
        {rowsOf(items).map((row, i) => (row[0].kind === 'text'
          ? <Text key={i} style={{ fontSize: 9.5, lineHeight: 1.5, marginBottom: 12 }}>{row[0].text}</Text>
          : (
            <View key={i} style={s.row} wrap={false}>
              {row.map((item, j) => (item.kind === 'card' ? (
                <View key={j} style={{ width: '50%', flexDirection: 'row', paddingRight: j === 0 ? 5 : 0, paddingLeft: j === 1 ? 5 : 0 }}>
                  <Card data={item.data} numberOnly={item.numberOnly} lang={lang} />
                </View>
              ) : null))}
            </View>
          )))}
        <Text fixed style={{ position: 'absolute', bottom: 22, left: 36, right: 36, textAlign: 'right', fontSize: 7.5, color: C.fg3 }}
          render={({ pageNumber, totalPages }) => t.page(pageNumber, totalPages)} />
      </Page>
    </Document>
  );
}
