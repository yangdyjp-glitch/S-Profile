import type { ReactNode } from "react";
import { Funnel } from "lucide-react";
import { catalogOptionLabel, choices, closureKinds, type Catalog } from "../../lib/profile/model";
import { institutionFilterLabel, missingInstitution, missingOrderMonth, orderPeriodLabel } from "../../lib/profile/student-list";
import {
  columnFilterKeys, filterColumns, missingFilterValue,
  type ColumnFilter, type FilterCounts, type Filters,
} from "../../lib/profile/list";
import { projectLevel } from "./project-names";
import { CountedFilterOption, filterOptionLabel } from "./counted-filter-option";

type FilterOption = { value: string; label: string; count: number };

export function columnFilterOptions(catalogs: Catalog[], filters: Filters, counts: Record<ColumnFilter, FilterCounts>) {
  function optionsFor(field: ColumnFilter): FilterOption[] {
    const { total, byValue } = counts[field];
    const labels = new Map<string, string>();
    function add(value: string, label: string) {
      if (value && !labels.has(value) && (byValue.has(value) || value === filters[field])) labels.set(value, label);
    }
    add(missingFilterValue, filterColumns[field].missing);
    const catalog = field === "teacher" || field === "manager" || field === "project" || field === "channel";
    if (catalog) {
      for (const c of catalogs) if (c.kind === field) add(c.id, catalogOptionLabel(c));
    } else if (field === "closure") {
      for (const [value, label] of Object.entries(closureKinds)) add(value, label);
    } else {
      const values = field === "intake" ? [...byValue.keys()].sort()
        : field === "status" ? [...choices.status, "暂停中"] : choices[field];
      for (const value of values) add(value, value);
    }
    for (const value of [...byValue.keys(), filters[field]]) add(value, catalog ? "名册名称待核" : value);
    return [
      { value: "", label: "全部", count: total },
      ...Array.from(labels, ([value, label]) => ({ value, label, count: byValue.get(value) ?? 0 })),
    ];
  }
  return Object.fromEntries(columnFilterKeys.map(field => [field, optionsFor(field)])) as Record<ColumnFilter, FilterOption[]>;
}

export function CountedOptions({ field, options, selected }: { field: ColumnFilter; options: FilterOption[]; selected: string }) {
  return options.map(({ value, label, count }) => (
    <CountedFilterOption key={value} value={value} label={label} count={count} selected={selected}
      level={field === "project" ? projectLevel(label) : undefined} />
  ));
}

function HeaderFilter({ label, value, selected, change, children }: {
  label: string; value: string; selected: string; change: (value: string) => void; children: ReactNode;
}) {
  return (
    <label className={"column-filter" + (value ? " applied" : "")} title={value && selected ? label + " · " + selected : label}>
      <Funnel aria-hidden="true" size={13} />
      <select data-filter-menu={label.replace(/^筛选/, "")} aria-label={label} value={value} onChange={e => change(e.target.value)}>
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
    selected={item ? filterOptionLabel(item.label, item.count) : ""}>
    <CountedOptions field={field} options={options} selected={value} />
  </HeaderFilter>;
}

const monthNumbers = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
export function OrderPeriodPicker({ value, years, counts, change }: {
  value: string; years: string[]; counts: ReadonlyMap<string, number>; change: (value: string) => void;
}) {
  const option = (period: string) => <CountedFilterOption key={period} value={period} selected={value}
    label={orderPeriodLabel(period)} count={counts.get(period) ?? 0} unit="人" />;
  return <HeaderFilter label="筛选首次签单" value={value} selected={filterOptionLabel(orderPeriodLabel(value), counts.get(value) ?? 0, "人")} change={change}>
    {option("")}
    {option(missingOrderMonth)}
    {value && value !== missingOrderMonth && !counts.get(value) && option(value)}
    {years.length > 0 && <optgroup label="按年">{years.map(option)}</optgroup>}
    {years.map(year => <optgroup key={year} label={year + "年 · 按月"}>
      {monthNumbers.map(month => year + "-" + month).filter(period => (counts.get(period) ?? 0) > 0).map(option)}
    </optgroup>)}
  </HeaderFilter>;
}

export function InstitutionPicker({ value, names, counts, change }: {
  value: string; names: ReadonlyMap<string, string>; counts: ReadonlyMap<string, number>; change: (value: string) => void;
}) {
  const option = (id: string) => <CountedFilterOption key={id} value={id} selected={value}
    label={institutionFilterLabel(id, names)} count={counts.get(id) ?? 0} unit="人" />;
  const options = [...names.keys()].filter(id => (counts.get(id) ?? 0) > 0);
  return <HeaderFilter label="筛选签约机构" value={value}
    selected={filterOptionLabel(institutionFilterLabel(value, names), counts.get(value) ?? 0, "人")} change={change}>
    {option("")}
    {option(missingInstitution)}
    {value && value !== missingInstitution && !options.includes(value) && option(value)}
    {options.length > 0 && <optgroup label="签约机构">{options.map(option)}</optgroup>}
  </HeaderFilter>;
}
