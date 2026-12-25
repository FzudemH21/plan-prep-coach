/**
 * GoalSideTable — goals of a parameter recorded left / right: baseline and target of each side and of
 * the LSI in one table. The LSI's baseline and target are calculated from left and right (the target can
 * be changed or emptied); every target filled in becomes a goal of its own.
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ParameterMeasure } from "@/types/parametersV2";
import { cn } from "@/lib/utils";
import type { SideRows } from "@/utils/goalMeasures";
import { limbSymmetryIndex } from "@/utils/parameterMeasures";

const ROW_LABELS = { L: "Left", R: "Right", lsi: "LSI" } as const;

export function GoalSideTable({ measure, unit, rows, lsiNow, onChange }: {
  measure: ParameterMeasure;
  unit: string;
  rows: SideRows;
  /** LSI of the two baselines — null while one of them is missing */
  lsiNow: number | null;
  onChange: (rows: SideRows) => void;
}) {
  const { kind } = measure;
  const isNumber = kind === "number";
  const lsiOf = (r: SideRows) => (isNumber ? limbSymmetryIndex(r.L.target || undefined, r.R.target || undefined) : null);
  const set = (side: keyof SideRows, field: "baseline" | "target", value: number | "") => {
    const next: SideRows = { ...rows, [side]: { ...rows[side], [field]: value } };
    // The LSI target follows from left and right until the coach sets it (or empties it: no LSI goal)
    if (field === "target") {
      if (side === "lsi") next.lsi.typed = true;
      else if (!rows.lsi.typed) next.lsi = { ...rows.lsi, target: lsiOf(next) ?? "" };
    }
    onChange(next);
  };
  const lsiOfTargets = lsiOf(rows);
  const shownUnit = isNumber ? (measure.unit || unit) : kind === "scale" ? `${measure.scaleMin ?? 0}–${measure.scaleMax ?? 10}` : "";
  const best = measure.scaleMin ?? 0;

  const field = (side: keyof SideRows, name: "baseline" | "target") => {
    const value = rows[side][name];
    const label = `${ROW_LABELS[side]} ${name}`;
    // A target without a baseline can't be saved yet
    const missing = name === "baseline" && value === "" && rows[side].target !== "";
    if (kind === "levels" || kind === "passFail") {
      const options = kind === "levels" ? (measure.levels ?? []) : name === "baseline" ? ["Not passed", "Passed"] : [undefined, "Passed"];
      return (
        <Select value={value === "" ? (name === "target" ? "none" : "") : String(value)} onValueChange={(v) => set(side, name, v === "none" ? "" : Number(v))}>
          <SelectTrigger aria-label={label} className={cn("min-w-0", missing && "border-destructive")}><SelectValue placeholder="Pick" /></SelectTrigger>
          <SelectContent>
            {name === "target" && <SelectItem value="none">No goal</SelectItem>}
            {options.map((o, i) => o !== undefined && <SelectItem key={i} value={String(i)}>{o}</SelectItem>)}
          </SelectContent>
        </Select>
      );
    }
    return (
      <Input type="number" step="any" value={value} aria-label={label} aria-invalid={missing || undefined}
        className={cn("min-w-0", missing && "border-destructive")}
        placeholder={name === "baseline" ? "Current" : "Optional"}
        onChange={(e) => set(side, name, e.target.value ? parseFloat(e.target.value) : "")} />
    );
  };
  const change = (baseline: number | "", target: number | "") => {
    if (!isNumber || baseline === "" || target === "" || baseline <= 0) return "";
    const pct = ((target - baseline) / baseline) * 100;
    return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
  };

  return (
    <div className="space-y-2">
      <div className={cn("grid items-center gap-x-3 gap-y-2 text-sm", isNumber ? "grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)_3.25rem]" : "grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)]")}>
        <span />
        <span className="font-medium">Baseline{shownUnit && <span className="font-normal text-muted-foreground"> ({shownUnit})</span>}</span>
        <span className="font-medium">Target</span>
        {isNumber && <span />}
        {(["L", "R"] as const).map((side) => (
          <div key={side} className="contents">
            <span>{ROW_LABELS[side]}</span>
            {field(side, "baseline")}
            {field(side, "target")}
            {isNumber && <span className="text-right text-xs tabular-nums text-muted-foreground">{change(rows[side].baseline, rows[side].target)}</span>}
          </div>
        ))}
        {isNumber && (
          <div className="contents">
            <span title="Limb symmetry index: weaker ÷ stronger side">LSI</span>
            {lsiNow !== null ? <span className="px-3 tabular-nums">{lsiNow} %</span> : field("lsi", "baseline")}
            <div className="relative">
              {field("lsi", "target")}
              {rows.lsi.target !== "" && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground">%</span>}
            </div>
            <span className="text-right text-xs tabular-nums text-muted-foreground">{change(lsiNow ?? rows.lsi.baseline, rows.lsi.target)}</span>
          </div>
        )}
      </div>
      {lsiOfTargets !== null && rows.lsi.typed && rows.lsi.target !== lsiOfTargets && <p className="text-xs text-muted-foreground">Left and right targets: {lsiOfTargets} % LSI</p>}
      {kind === "scale" && measure.betterWhen !== "higher" && (
        <Button type="button" variant="outline" size="sm" className="h-7 text-xs"
          onClick={() => onChange({ ...rows, L: { ...rows.L, target: best }, R: { ...rows.R, target: best } })}>
          Target: {best}{measure.scaleMinLabel ? ` (${measure.scaleMinLabel})` : ""}
        </Button>
      )}
    </div>
  );
}
