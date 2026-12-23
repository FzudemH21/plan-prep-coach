/**
 * The coach's own formulas for the exercise charts (Performance tab → Exercise Metrics), e.g.
 * "Sets × Reps × Weight". Kept as tokens, so parameter names may hold any characters
 * ("Inter-Rep Rest Duration", "Time 10m") and nothing is ever run as code.
 *
 * Per session: worked out for every completed set, with "Sets" = the number of completed sets. A
 * formula with "Sets" gives one session value, the average over the sets — so Sets × Reps is
 * exactly the reps of all sets together, also when they differ (7 + 7 + 5 = 19). A formula without
 * "Sets" gives a value per set; the chart shows their max / min / average / sum.
 */
import type { ChartAggregation } from '@/utils/exerciseChart';

type Operator = '+' | '-' | '*' | '/' | '(' | ')';
export type FormulaToken =
  | { t: 'sets' }
  | { t: 'param'; name: string }
  | { t: 'num'; value: number }
  | { t: 'op'; op: Operator };

export interface MetricFormula {
  id: string;
  name: string;
  tokens: FormulaToken[];
}

export const SETS_NAME = 'Sets';
const OPERATORS = '+-*/()';
const TYPED: Record<string, Operator> = { '×': '*', '·': '*', '÷': '/', ':': '/', '−': '-', '–': '-' };
const SHOWN: Record<Operator, string> = { '+': '+', '-': '−', '*': '×', '/': '÷', '(': '(', ')': ')' };

export const usesSets = (f: Pick<MetricFormula, 'tokens'>) => f.tokens.some(k => k.t === 'sets');
export const paramsOf = (f: Pick<MetricFormula, 'tokens'>) =>
  Array.from(new Set(f.tokens.flatMap(k => (k.t === 'param' ? [k.name] : []))));

export function formulaText(tokens: FormulaToken[]): string {
  return tokens
    .map(k => (k.t === 'sets' ? SETS_NAME : k.t === 'param' ? k.name : k.t === 'num' ? String(k.value) : SHOWN[k.op]))
    .join(' ').replace(/\( /g, '(').replace(/ \)/g, ')');
}

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);

/** Splits typed text into tokens; the longest matching parameter name wins */
export function parseFormula(text: string, paramNames: string[]): { tokens: FormulaToken[] } | { error: string } {
  const names = Array.from(new Set([...paramNames, SETS_NAME])).filter(Boolean).sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  const tokens: FormulaToken[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    const name = names.find(n => lower.startsWith(n.toLowerCase(), i)
      && !(isWordChar(n[n.length - 1]) && isWordChar(text[i + n.length])));
    if (name) {
      tokens.push(name === SETS_NAME ? { t: 'sets' } : { t: 'param', name });
      i += name.length;
      continue;
    }
    const number = /^\d+(?:[.,]\d+)?/.exec(text.slice(i));
    if (number && !isWordChar(text[i + number[0].length])) {
      tokens.push({ t: 'num', value: parseFloat(number[0].replace(',', '.')) });
      i += number[0].length;
      continue;
    }
    const op = TYPED[c] ?? (OPERATORS.includes(c) ? c as Operator : undefined);
    if (op) { tokens.push({ t: 'op', op }); i++; continue; }
    return { error: `“${text.slice(i).split(/[\s+\-*/()×÷−]/)[0] || c}” is not a logged value` };
  }
  if (tokens.length === 0) return { error: '' };
  if (!tokens.some(k => k.t === 'param')) return { error: 'Add at least one logged value' };
  if (evaluate(tokens, () => 1) === undefined) return { error: 'The formula is not complete' };
  return { tokens };
}

/** The result (may be infinite or NaN, e.g. ÷ 0) — undefined when the tokens are no valid formula */
function evaluate(tokens: FormulaToken[], valueOf: (token: FormulaToken) => number): number | undefined {
  let pos = 0;
  let invalid = false;
  const isOp = (...ops: Operator[]) => {
    const k = tokens[pos];
    return k?.t === 'op' && ops.includes(k.op) ? k.op : undefined;
  };
  const factor = (): number => {
    if (isOp('-')) { pos++; return -factor(); }
    if (isOp('(')) {
      pos++;
      const inner = sum();
      if (isOp(')')) pos++; else invalid = true;
      return inner;
    }
    const k = tokens[pos];
    if (!k || k.t === 'op') { invalid = true; return NaN; }
    pos++;
    return k.t === 'num' ? k.value : valueOf(k);
  };
  const product = (): number => {
    let value = factor();
    for (let op = isOp('*', '/'); op && !invalid; op = isOp('*', '/')) {
      pos++;
      const next = factor();
      value = op === '*' ? value * next : value / next;
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    for (let op = isOp('+', '-'); op && !invalid; op = isOp('+', '-')) {
      pos++;
      const next = product();
      value = op === '+' ? value + next : value - next;
    }
    return value;
  };
  const result = sum();
  return invalid || pos < tokens.length ? undefined : result;
}

interface SetValues { completed: boolean; values: Record<string, string> }

export function aggregate(values: number[], how: ChartAggregation): number {
  if (how === 'max') return Math.max(...values);
  if (how === 'min') return Math.min(...values);
  const total = values.reduce((a, b) => a + b, 0);
  return how === 'sum' ? total : total / values.length;
}

/** The formula's value for one session; null when nothing can be worked out. Values in % count as
 *  a share (80 % → 0.8), like in the toolbox's calculated parameters. */
export function sessionValue(
  formula: Pick<MetricFormula, 'tokens'>, sets: SetValues[], units: Record<string, string>, how: ChartAggregation,
): number | null {
  const params = paramsOf(formula);
  const numberOf = (set: SetValues, name: string) =>
    parseFloat(set.values[name] ?? '') / (units[name]?.trim().startsWith('%') ? 100 : 1);
  // Only sets with every value the formula needs
  const usable = sets.filter(s => s.completed && params.every(p => !isNaN(numberOf(s, p))));
  const values = usable
    .map(s => evaluate(formula.tokens, k => (k.t === 'param' ? numberOf(s, k.name) : usable.length)))
    .filter((v): v is number => v !== undefined && isFinite(v));
  return values.length ? aggregate(values, usesSets(formula) ? 'avg' : how) : null;
}

const FORMULA = 'formula:';
export const formulaMetric = (id: string) => FORMULA + id;
export const formulaIdOf = (metric: string) => (metric.startsWith(FORMULA) ? metric.slice(FORMULA.length) : null);

export function isMetricFormula(value: unknown): value is MetricFormula {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<MetricFormula>;
  return typeof v.id === 'string' && typeof v.name === 'string' && Array.isArray(v.tokens)
    && v.tokens.every(k => !!k && (k.t === 'sets' || (k.t === 'param' && typeof k.name === 'string')
      || (k.t === 'num' && typeof k.value === 'number') || (k.t === 'op' && OPERATORS.includes(k.op))));
}
