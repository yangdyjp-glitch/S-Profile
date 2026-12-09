import { Funnel } from "lucide-react";
import { catalogOptionLabel, choices, type Workspace } from "../../lib/profile/model";
import {
  columnFilterKeys, filterColumns, missingFilterValue,
  type ColumnFilter, type FilterCounts, type Filters,
} from "../../lib/profile/list";
import { projectLevel } from "./project-names";

type FilterOption = { value: string; label: string; count: number };

export function columnFilterOptions(w: Workspace, filters: Filters, counts: Record<ColumnFilter, FilterCounts>) {
  function optionsFor(field: ColumnFilter): FilterOption[] {
    const { total, byValue } = counts[field];
    const labels = new Map<string, string>([[missingFilterValue, filterColumns[field].missing]]);
    const catalog = field === "teacher" || field === "manager" || field === "project";
    if (catalog) {
      for (const c of w.catalogs) {
        if (c.kind === field && (!c.deleted || byValue.has(c.id) || filters[field] === c.id)) {
          labels.set(c.id, catalogOptionLabel(c));
        }
      }
    } else {
      const values = field === "intake" ? [...new Set(w.services.flatMap(s => s.targets))].sort()
        : field === "status" ? [...choices.status, "暂停中"] : choices.progress;
      for (const value of values) if (value) labels.set(value, value);
    }
    for (const value of [...byValue.keys(), filters[field]]) {
      if (value && !labels.has(value)) labels.set(value, catalog ? "名册名称待核" : value);
    }
    return [
      { value: "", label: "全部", count: total },
      ...Array.from(labels, ([value, label]) => ({ value, label, count: byValue.get(value) ?? 0 })),
    ];
  }
  return Object.fromEntries(columnFilterKeys.map(field => [field, optionsFor(field)])) as Record<ColumnFilter, FilterOption[]>;
}

export function CountedOptions({ field, options }: { field: ColumnFilter; options: FilterOption[] }) {
  return options.map(({ value, label, count }) => (
    <option key={value} value={value} data-project-level={field === "project" ? projectLevel(label) : undefined}>
      {label}（{count}）
    </option>
  ));
}

export function ColumnFilterPicker({ field, value, options, change }: {
  field: ColumnFilter; value: string; options: FilterOption[]; change: (value: string) => void;
}) {
  const label = "筛选" + filterColumns[field].label;
  const selected = options.find(option => option.value === value);
  const title = value && selected ? label + " · " + selected.label + "（" + selected.count + "）" : label;
  return (
    <label className={"column-filter" + (value ? " applied" : "")} title={title}>
      <Funnel aria-hidden="true" size={13} />
      <select aria-label={label} value={value} onChange={e => change(e.target.value)}>
        <CountedOptions field={field} options={options} />
      </select>
    </label>
  );
}
