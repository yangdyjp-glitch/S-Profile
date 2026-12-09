import type { ReactNode } from "react";
import { Funnel } from "lucide-react";
import { catalogOptionLabel, choices, type Workspace } from "../../lib/profile/model";
import { institutionFilterLabel, missingInstitution, missingOrderMonth, orderPeriodLabel } from "../../lib/profile/student-list";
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

function HeaderFilter({ label, value, selected, change, children }: {
  label: string; value: string; selected: string; change: (value: string) => void; children: ReactNode;
}) {
  return (
    <label className={"column-filter" + (value ? " applied" : "")} title={value && selected ? label + " · " + selected : label}>
      <Funnel aria-hidden="true" size={13} />
      <select aria-label={label} value={value} onChange={e => change(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

export function ColumnFilterPicker({ field, value, options, change }: {
  field: ColumnFilter; value: string; options: FilterOption[]; change: (value: string) => void;
}) {
  const item = options.find(option => option.value === value);
  return <HeaderFilter label={"筛选" + filterColumns[field].label} value={value} change={change}
    selected={item ? item.label + "（" + item.count + "）" : ""}>
    <CountedOptions field={field} options={options} />
  </HeaderFilter>;
}

const monthNumbers = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
export function OrderPeriodPicker({ value, years, counts, change }: {
  value: string; years: string[]; counts: ReadonlyMap<string, number>; change: (value: string) => void;
}) {
  const text = (period: string) => orderPeriodLabel(period) + "（" + (counts.get(period) ?? 0) + "人）";
  const option = (period: string) => <option key={period} value={period}>{text(period)}</option>;
  return <HeaderFilter label="筛选首次签单" value={value} selected={text(value)} change={change}>
    {option("")}
    {option(missingOrderMonth)}
    {years.length > 0 && <optgroup label="按年">{years.map(option)}</optgroup>}
    {years.map(year => <optgroup key={year} label={year + "年 · 按月"}>
      {monthNumbers.map(month => option(year + "-" + month))}
    </optgroup>)}
  </HeaderFilter>;
}

export function InstitutionPicker({ value, names, counts, change }: {
  value: string; names: ReadonlyMap<string, string>; counts: ReadonlyMap<string, number>; change: (value: string) => void;
}) {
  const text = (id: string) => institutionFilterLabel(id, names) + "（" + (counts.get(id) ?? 0) + "人）";
  const options = new Set(names.keys());
  if (value && value !== missingInstitution) options.add(value);
  const option = (id: string) => <option key={id} value={id}>{text(id)}</option>;
  return <HeaderFilter label="筛选签约机构" value={value} selected={text(value)} change={change}>
    {option("")}
    {option(missingInstitution)}
    {options.size > 0 && <optgroup label="服务登记的甲方渠道">{Array.from(options, option)}</optgroup>}
  </HeaderFilter>;
}
