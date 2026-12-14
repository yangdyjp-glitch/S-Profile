export function filterOptionLabel(label: string, count: number, unit = "") {
  return count > 0 ? label + "（" + count + unit + "）" : label;
}

export function CountedFilterOption({ value, label, count, selected, reset = "", unit, level }: {
  value: string; label: string; count: number; selected: string; reset?: string; unit?: string; level?: string;
}) {
  const unavailable = value !== reset && count <= 0;
  if (unavailable && value !== selected) return null;
  // A search, edit or category change can empty the current selection. Keep its
  // value in the controlled select so the user can see and clear the active filter.
  return <option value={value} hidden={unavailable} disabled={unavailable}
    data-project-level={level} data-filter-label={label} data-filter-count={count > 0 ? count + (unit ?? "") : undefined}>
    {filterOptionLabel(label, count, unit)}
  </option>;
}
