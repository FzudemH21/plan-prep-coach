/**
 * InvoicePDF — an issued invoice or cancellation, printed from its stored content
 * (utils/invoiceDocument). A4, laid out like a German business letter (DIN 5008): the sender line
 * and the recipient in the envelope window, the invoice details on the right, the services, the VAT
 * per rate (or the small-business note), the payment request, and the business's details in the footer.
 * German or English, as set in the invoice details.
 *
 * Loaded on demand — do not import @react-pdf/renderer at the top level of components that are part
 * of the initial bundle.
 */
import { Document, Font, Image, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import { format, parseISO } from 'date-fns';
import type { CoachBranding } from '@/hooks/useCoachProfile';
import type { InvoiceDocument, InvoiceLang } from '@/utils/invoiceDocument';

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

const T = {
  de: {
    invoice: 'Rechnung', cancellation: 'Stornorechnung', number: 'Rechnungsnummer', date: 'Rechnungsdatum',
    servicePeriod: 'Leistungszeitraum', serviceDate: 'Leistungsdatum', due: 'Fällig am',
    cancels: (n: string, dt: string) => `Storno zur Rechnung Nr. ${n} vom ${dt}`,
    intro: 'Folgende Leistungen werden in Rechnung gestellt:',
    introCancel: (n: string, dt: string) => `Hiermit wird die Rechnung Nr. ${n} vom ${dt} vollständig storniert.`,
    pos: 'Pos.', description: 'Beschreibung', qty: 'Menge', unitPrice: 'Einzelpreis', vat: 'USt.', amount: 'Gesamt',
    subtotal: 'Zwischensumme', net: 'Summe netto', netRate: (r: string) => `Netto ${r} %`, netFree: 'Netto steuerfrei',
    vatRate: (r: string) => `zzgl. ${r} % USt.`, total: 'Gesamtbetrag',
    smallBusiness: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.',
    sameDay: 'Das Leistungsdatum entspricht dem Rechnungsdatum.',
    pay: (due: string, n: string) => `Bitte überweisen Sie den Gesamtbetrag bis zum ${due} unter Angabe der Rechnungsnummer ${n}.`,
    payNow: (n: string) => `Der Gesamtbetrag ist sofort ohne Abzug fällig. Bitte geben Sie bei der Überweisung die Rechnungsnummer ${n} an.`,
    refund: 'Bereits gezahlte Beträge werden erstattet.',
    thanks: 'Vielen Dank für Ihr Vertrauen.',
    taxNumber: 'Steuernummer', vatId: 'USt-IdNr.', bank: 'Bank', holder: 'Kontoinhaber', page: (p: number, n: number) => `Seite ${p} von ${n}`,
    owner: 'Inhaber',
    instalment: (i: number, n: number, total: string) => `Diese Rechnung ist Rate ${i} von ${n} des Paketpreises von ${total}.`,
    estimate: 'Kostenvoranschlag', estimateDate: 'Datum', validUntil: 'Gültig bis',
    introEstimate: 'Für die folgenden Leistungen ergeben sich voraussichtlich diese Kosten:',
    schedule: 'Zahlungsplan', scheduleRow: (i: number, dt: string) => `Rate ${i} · fällig am ${dt}`,
    estimateValid: (dt: string) => `Dieser Kostenvoranschlag ist unverbindlich und gültig bis ${dt}.`,
    test: 'TESTRECHNUNG – KEINE GÜLTIGE RECHNUNG',
  },
  en: {
    invoice: 'Invoice', cancellation: 'Cancellation invoice', number: 'Invoice number', date: 'Invoice date',
    servicePeriod: 'Service period', serviceDate: 'Date of service', due: 'Due on',
    cancels: (n: string, dt: string) => `Cancels invoice no. ${n} of ${dt}`,
    intro: 'We invoice the following services:',
    introCancel: (n: string, dt: string) => `Invoice no. ${n} of ${dt} is hereby cancelled in full.`,
    pos: 'No.', description: 'Description', qty: 'Qty', unitPrice: 'Unit price', vat: 'VAT', amount: 'Amount',
    subtotal: 'Subtotal', net: 'Net total', netRate: (r: string) => `Net ${r} %`, netFree: 'Net VAT-exempt',
    vatRate: (r: string) => `plus ${r} % VAT`, total: 'Total',
    smallBusiness: 'No VAT is charged under § 19 UStG (small business).',
    sameDay: 'The date of service is the invoice date.',
    pay: (due: string, n: string) => `Please transfer the total by ${due}, quoting invoice number ${n}.`,
    payNow: (n: string) => `The total is due immediately. Please quote invoice number ${n} with your payment.`,
    refund: 'Amounts already paid will be refunded.',
    thanks: 'Thank you for your trust.',
    taxNumber: 'Tax number', vatId: 'VAT ID', bank: 'Bank', holder: 'Account holder', page: (p: number, n: number) => `Page ${p} of ${n}`,
    owner: 'Owner',
    instalment: (i: number, n: number, total: string) => `This invoice is instalment ${i} of ${n} of the package price of ${total}.`,
    estimate: 'Cost estimate', estimateDate: 'Date', validUntil: 'Valid until',
    introEstimate: 'The expected costs of the following services:',
    schedule: 'Payment plan', scheduleRow: (i: number, dt: string) => `Instalment ${i} · due ${dt}`,
    estimateValid: (dt: string) => `This cost estimate is not binding and valid until ${dt}.`,
    test: 'TEST INVOICE – NOT A VALID INVOICE',
  },
};

/** Units from the price list (entered in English) in the invoice's language */
const UNITS_DE: Record<string, [string, string]> = {
  session: ['Einheit', 'Einheiten'], sessions: ['Einheit', 'Einheiten'],
  month: ['Monat', 'Monate'], months: ['Monat', 'Monate'],
  week: ['Woche', 'Wochen'], weeks: ['Woche', 'Wochen'],
  hour: ['Stunde', 'Stunden'], hours: ['Stunde', 'Stunden'],
  plan: ['Plan', 'Pläne'], plans: ['Plan', 'Pläne'],
  appointment: ['Termin', 'Termine'], appointments: ['Termin', 'Termine'],
  piece: ['Stück', 'Stück'], flat: ['pauschal', 'pauschal'],
};

function unitText(unit: string, qty: number, lang: InvoiceLang): string {
  const u = unit.trim();
  if (!u) return '';
  if (lang === 'de') {
    const m = UNITS_DE[u.toLowerCase()];
    if (m) return qty === 1 ? m[0] : m[1];
    return u;
  }
  // "2 sessions" (units written in the singular)
  return qty !== 1 && /^[a-z]+$/i.test(u) && !/s$/i.test(u) ? `${u}s` : u;
}

function money(cents: number, lang: InvoiceLang): string {
  return new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
}
const num = (n: number, lang: InvoiceLang) => new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-IE', { maximumFractionDigits: 2 }).format(n);
const date = (s: string | undefined, lang: InvoiceLang) => (s ? format(parseISO(`${s}T12:00:00`), lang === 'de' ? 'dd.MM.yyyy' : 'd MMM yyyy') : '');
const isHome = (country: string) => !country.trim() || /^(deutschland|germany|de)$/i.test(country.trim());

const C = { fg: '#111827', muted: '#6b7280', line: '#e5e7eb', soft: '#f9fafb' };

const s = StyleSheet.create({
  page: { fontFamily: 'Geist', fontSize: 9.5, color: C.fg, paddingTop: 40, paddingBottom: 96, paddingHorizontal: 56, lineHeight: 1.35 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', minHeight: 56 },
  brand: { fontSize: 14, fontWeight: 600 },
  logo: { maxHeight: 48, maxWidth: 160, objectFit: 'contain' },
  // The envelope window (DIN 5008 B: 45 mm from the top)
  window: { position: 'absolute', top: 127, left: 56, width: 240 },
  senderLine: { fontSize: 7, color: C.muted, borderBottomWidth: 0.5, borderBottomColor: C.muted, paddingBottom: 2, marginBottom: 8 },
  info: { position: 'absolute', top: 127, right: 56, width: 200 },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 2 },
  infoLabel: { color: C.muted },
  body: { marginTop: 190 },
  title: { fontSize: 16, fontWeight: 600, marginBottom: 4 },
  sub: { color: C.muted, marginBottom: 10 },
  th: { flexDirection: 'row', borderBottomWidth: 1, paddingBottom: 4, marginTop: 6, fontWeight: 600, fontSize: 8.5 },
  tr: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: C.line, paddingVertical: 5 },
  cPos: { width: 26 },
  cDesc: { flex: 1, paddingRight: 8 },
  cQty: { width: 70, textAlign: 'right' },
  cUnit: { width: 70, textAlign: 'right' },
  cVat: { width: 36, textAlign: 'right' },
  cAmt: { width: 70, textAlign: 'right' },
  detail: { color: C.muted, fontSize: 8, marginTop: 1 },
  totals: { marginTop: 8, marginLeft: 'auto', width: 230 },
  totRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 1.5 },
  grand: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, marginTop: 3, paddingTop: 4, fontWeight: 600, fontSize: 10.5 },
  note: { marginTop: 14 },
  footer: { position: 'absolute', bottom: 28, left: 56, right: 56, borderTopWidth: 0.5, borderTopColor: C.line, paddingTop: 6, flexDirection: 'row', fontSize: 7, color: C.muted, lineHeight: 1.4 },
  fCol: { flex: 1, paddingRight: 8 },
  test: { color: '#b91c1c', fontSize: 10, fontWeight: 700, textAlign: 'center', borderWidth: 1, borderColor: '#b91c1c', paddingVertical: 3, marginBottom: 8 },
  pageNo: { position: 'absolute', bottom: 14, right: 56, fontSize: 7, color: C.muted },
});

export function InvoicePDF({ doc, branding }: { doc: InvoiceDocument; branding?: CoachBranding }) {
  const lang = doc.lang;
  const t = T[lang];
  const accent = branding?.primaryColor || C.fg;
  const cancel = doc.kind === 'cancellation';
  const estimate = doc.kind === 'estimate';
  const heading = estimate ? t.estimate : `${cancel ? t.cancellation : t.invoice} ${doc.number ?? ''}`;
  const { issuer, recipient } = doc;
  const showVat = !doc.smallBusiness;
  const cityLine = (p: { postalCode: string; city: string }) => [p.postalCode, p.city].filter(Boolean).join(' ');
  const sender = [issuer.name, issuer.street, cityLine(issuer)].filter(Boolean).join(' · ');
  const servicePeriod = doc.serviceFrom
    ? (doc.serviceUntil && doc.serviceUntil !== doc.serviceFrom
      ? `${date(doc.serviceFrom, lang)} – ${date(doc.serviceUntil, lang)}`
      : date(doc.serviceFrom, lang))
    : '';
  const rateText = (r: number) => num(r, lang);
  const netTotal = doc.taxes.reduce((x, y) => x + y.net, 0);

  return (
    <Document title={heading} author={issuer.name}>
      <Page size="A4" style={s.page}>
        {doc.test ? <Text style={s.test} fixed>{t.test}</Text> : null}
        <View style={s.head} fixed>
          <Text style={[s.brand, { color: accent }]}>{issuer.name}</Text>
          {branding?.logoBase64 ? <Image src={branding.logoBase64} style={s.logo} /> : null}
        </View>

        <View style={s.window}>
          <Text style={s.senderLine}>{sender}</Text>
          <Text>{recipient.name}</Text>
          {recipient.street ? <Text>{recipient.street}</Text> : null}
          {cityLine(recipient) ? <Text>{cityLine(recipient)}</Text> : null}
          {!isHome(recipient.country) ? <Text>{recipient.country}</Text> : null}
        </View>

        <View style={s.info}>
          {!estimate ? <View style={s.infoRow}><Text style={s.infoLabel}>{t.number}</Text><Text>{doc.number ?? ''}</Text></View> : null}
          <View style={s.infoRow}><Text style={s.infoLabel}>{estimate ? t.estimateDate : t.date}</Text><Text>{date(doc.issuedOn, lang)}</Text></View>
          {estimate && doc.validUntil ? <View style={s.infoRow}><Text style={s.infoLabel}>{t.validUntil}</Text><Text>{date(doc.validUntil, lang)}</Text></View> : null}
          {servicePeriod ? (
            <View style={s.infoRow}>
              <Text style={s.infoLabel}>{doc.serviceUntil && doc.serviceUntil !== doc.serviceFrom ? t.servicePeriod : t.serviceDate}</Text>
              <Text>{servicePeriod}</Text>
            </View>
          ) : null}
          {!cancel && doc.dueOn ? <View style={s.infoRow}><Text style={s.infoLabel}>{t.due}</Text><Text>{date(doc.dueOn, lang)}</Text></View> : null}
        </View>

        <View style={s.body}>
          <Text style={[s.title, { color: accent }]}>{heading}</Text>
          {cancel && doc.cancelsNumber
            ? <Text style={s.sub}>{t.cancels(doc.cancelsNumber, date(doc.cancelsIssuedOn, lang))}</Text>
            : doc.title ? <Text style={s.sub}>{doc.title}</Text> : <Text style={s.sub}> </Text>}
          <Text style={{ marginBottom: 4 }}>
            {cancel && doc.cancelsNumber ? t.introCancel(doc.cancelsNumber, date(doc.cancelsIssuedOn, lang)) : estimate ? t.introEstimate : t.intro}
          </Text>

          <View style={[s.th, { borderBottomColor: accent }]}>
            <Text style={s.cPos}>{t.pos}</Text>
            <Text style={s.cDesc}>{t.description}</Text>
            <Text style={s.cQty}>{t.qty}</Text>
            <Text style={s.cUnit}>{t.unitPrice}</Text>
            {showVat ? <Text style={s.cVat}>{t.vat}</Text> : null}
            <Text style={s.cAmt}>{t.amount}</Text>
          </View>
          {doc.lines.map((l, i) => (
            <View key={i} style={s.tr} wrap={false}>
              <Text style={s.cPos}>{i + 1}</Text>
              <View style={s.cDesc}>
                <Text>{l.description}</Text>
                {l.detail ? <Text style={s.detail}>{l.detail}</Text> : null}
              </View>
              <Text style={s.cQty}>{[num(l.quantity, lang), unitText(l.unit, l.quantity, lang)].filter(Boolean).join(' ')}</Text>
              <Text style={s.cUnit}>{money(l.unitPrice, lang)}</Text>
              {showVat ? <Text style={s.cVat}>{rateText(l.taxRate)} %</Text> : null}
              <Text style={s.cAmt}>{money(l.total, lang)}</Text>
            </View>
          ))}

          <View style={s.totals} wrap={false}>
            {doc.discount ? (
              <>
                <View style={s.totRow}><Text>{t.subtotal}</Text><Text>{money(doc.subtotal, lang)}</Text></View>
                <View style={s.totRow}><Text>{doc.discount.label}</Text><Text>{money(-doc.discount.amount, lang)}</Text></View>
              </>
            ) : null}
            {showVat && doc.taxes.length > 0 ? (
              <>
                {doc.taxes.length > 1 ? doc.taxes.map(x => (
                  <View key={`n${x.rate}`} style={s.totRow}>
                    <Text>{x.rate === 0 ? t.netFree : t.netRate(rateText(x.rate))}</Text><Text>{money(x.net, lang)}</Text>
                  </View>
                )) : null}
                <View style={s.totRow}><Text>{doc.taxes.length === 1 && doc.taxes[0].rate === 0 ? t.netFree : t.net}</Text><Text>{money(netTotal, lang)}</Text></View>
                {doc.taxes.filter(x => x.rate > 0).map(x => (
                  <View key={`v${x.rate}`} style={s.totRow}><Text>{t.vatRate(rateText(x.rate))}</Text><Text>{money(x.tax, lang)}</Text></View>
                ))}
              </>
            ) : null}
            <View style={[s.grand, { borderTopColor: accent }]}><Text>{t.total}</Text><Text>{money(doc.total, lang)}</Text></View>
          </View>

          <View style={s.note} wrap={false}>
            {doc.instalment && !cancel
              ? <Text>{t.instalment(doc.instalment.index, doc.instalment.count, money(doc.instalment.packageTotal, lang))}</Text>
              : null}
            {doc.smallBusiness ? <Text>{t.smallBusiness}</Text> : null}
            {doc.exemptNote ? <Text>{doc.exemptNote}</Text> : null}
            {!servicePeriod && !estimate ? <Text>{t.sameDay}</Text> : null}
            {estimate && doc.schedule && doc.schedule.length > 1 ? (
              <View style={{ marginTop: 10, width: 260 }}>
                <Text style={{ fontWeight: 600, marginBottom: 2 }}>{t.schedule}</Text>
                {doc.schedule.map((x, i) => (
                  <View key={i} style={s.totRow}><Text>{t.scheduleRow(i + 1, date(x.date, lang))}</Text><Text>{money(x.amount, lang)}</Text></View>
                ))}
              </View>
            ) : null}
            {estimate && doc.note ? <Text style={{ marginTop: 8 }}>{doc.note}</Text> : null}
            {estimate ? (
              doc.validUntil ? <Text style={{ marginTop: 8 }}>{t.estimateValid(date(doc.validUntil, lang))}</Text> : null
            ) : (
              <Text style={{ marginTop: 8 }}>
                {cancel ? t.refund
                  : doc.dueOn && doc.dueOn !== doc.issuedOn ? t.pay(date(doc.dueOn, lang), doc.number ?? '') : t.payNow(doc.number ?? '')}
              </Text>
            )}
            {!cancel ? <Text style={{ marginTop: 8 }}>{t.thanks}</Text> : null}
          </View>
        </View>

        <View style={s.footer} fixed>
          <View style={s.fCol}>
            <Text>{issuer.name}</Text>
            {issuer.ownerName ? <Text>{t.owner}: {issuer.ownerName}</Text> : null}
            <Text>{issuer.street}</Text>
            <Text>{[cityLine(issuer), isHome(issuer.country) ? '' : issuer.country].filter(Boolean).join(', ')}</Text>
          </View>
          <View style={s.fCol}>
            {issuer.phone ? <Text>{issuer.phone}</Text> : null}
            {issuer.email ? <Text>{issuer.email}</Text> : null}
            {issuer.website ? <Text>{issuer.website}</Text> : null}
            {issuer.taxNumber ? <Text>{t.taxNumber}: {issuer.taxNumber}</Text> : null}
            {issuer.vatId ? <Text>{t.vatId}: {issuer.vatId}</Text> : null}
          </View>
          <View style={s.fCol}>
            {issuer.iban ? (
              <>
                {issuer.bankName ? <Text>{issuer.bankName}</Text> : null}
                {issuer.bankHolder ? <Text>{t.holder}: {issuer.bankHolder}</Text> : null}
                <Text>IBAN: {issuer.iban}</Text>
                {issuer.bic ? <Text>BIC: {issuer.bic}</Text> : null}
              </>
            ) : null}
          </View>
        </View>
        <Text style={s.pageNo} fixed render={({ pageNumber, totalPages }) => (totalPages > 1 ? t.page(pageNumber, totalPages) : '')} />
      </Page>
    </Document>
  );
}
