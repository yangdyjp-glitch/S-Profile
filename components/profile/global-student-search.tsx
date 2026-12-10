"use client";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Search, X } from "lucide-react";
import { admissionsByService, workbenchGroup, workbenchGroups } from "../../lib/profile/list";
import { durationLabel, servicePhaseLabel } from "../../lib/profile/model";
import { searchStudentIndex, studentSearchIndex } from "../../lib/profile/student-list";
import { studentPath, useSite } from "./ui";

const batch = 24;
export function GlobalStudentSearch() {
  const { w, go } = useSite();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(-1);
  const [limit, setLimit] = useState(batch);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const hasQuery = !!query.trim();
  const index = useMemo(() => hasQuery ? studentSearchIndex(w.students, w.services) : null, [hasQuery, w.students, w.services]);
  const matches = useMemo(() => index ? searchStudentIndex(index, query) : [], [index, query]);
  const admissions = useMemo(() => admissionsByService(w.applications), [w.applications]);
  const names = useMemo(() => new Map(w.catalogs.map(c => [c.id, c.name])), [w.catalogs]);
  const open = expanded && !!query.trim();
  const selected = Math.min(active, matches.length - 1);

  useEffect(() => {
    if (open && selected >= 0) list.current?.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [open, selected]);

  function change(value: string) {
    setQuery(value);
    setActive(-1);
    setLimit(batch);
    if (list.current) list.current.scrollTop = 0;
    setExpanded(!!value.trim());
  }
  function choose(index: number) {
    const { student, service } = matches[index];
    change("");
    go(studentPath(student.id, service?.id));
  }
  function keyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape" && open) {
      e.preventDefault();
      setExpanded(false);
      setActive(-1);
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && matches.length) {
      e.preventDefault();
      setExpanded(true);
      setActive(e.key === "ArrowDown" ? Math.min(selected + 1, matches.length - 1)
        : selected < 0 ? matches.length - 1 : Math.max(0, selected - 1));
    } else if (e.key === "Enter" && open && matches.length) {
      e.preventDefault();
      choose(Math.max(0, selected));
    }
  }

  return (
    <div className="global-student-search" role="search" aria-label="全局搜索学生"
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false); }}>
      <div className="input-icon">
        <Search size={17} aria-hidden="true" />
        <input ref={input} role="combobox" aria-label="全局搜索学生" placeholder="全局搜索学生"
          autoComplete="off" aria-autocomplete="list" aria-expanded={open} aria-controls={listId}
          aria-activedescendant={open && selected >= 0 ? listId + "-" + selected : undefined}
          value={query} onChange={e => change(e.target.value)} onKeyDown={keyDown}
          onFocus={() => setExpanded(true)} onClick={() => setExpanded(true)} />
        {query && <button type="button" className="eye" aria-label="清除全局搜索"
          onClick={() => { change(""); input.current?.focus(); }}><X size={14} aria-hidden="true" /></button>}
      </div>
      <div className="global-student-results" hidden={!open}>
        <ul id={listId} ref={list} role="listbox" aria-label="全局学生搜索结果" onScroll={e => {
          const el = e.currentTarget;
          if (limit < matches.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 40)
            setLimit(n => Math.min(n + batch, matches.length));
        }}>
          {open && matches.slice(0, Math.max(limit, selected + 1)).map(({ student, service }, index) => {
            const teaching = service?.serviceType === "teaching";
            const group = service && (teaching ? service.phase : workbenchGroup(service, admissions));
            const category = teaching ? servicePhaseLabel(service) : group ? workbenchGroups[group] : "学生档案";
            const detail = service && (teaching
              ? ["授课服务", service.teaching && durationLabel(service.teaching.totalMinutes)]
              : [service.projects.map(id => names.get(id)).filter(Boolean).join("、") || "申请服务", service.targets.join(" / ")]);
            return (
              <li key={service?.id ?? student.id} id={listId + "-" + index} role="option" aria-posinset={index+1} aria-setsize={matches.length} aria-selected={selected === index}
                onMouseDown={e => e.preventDefault()} onClick={() => choose(index)}>
                <strong>{student.name}</strong>
                <span className={group ? "stage-pill " + group : "tag"}>{category}</span>
                {detail && <small>{detail.filter(Boolean).join(" · ")}</small>}
              </li>
            );
          })}
        </ul>
        {open && Math.max(limit, selected + 1) < matches.length && <button className="link search-more" type="button"
          onMouseDown={e => e.preventDefault()} onClick={() => { setLimit(n => Math.min(matches.length, Math.max(n, selected + 1) + batch)); input.current?.focus(); }}>
          显示更多（共 {matches.length} 条）</button>}
        {open && !matches.length && <p role="status">没有找到匹配的学生</p>}
      </div>
    </div>
  );
}
