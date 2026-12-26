"use client";
import { useState } from "react";

const labels = {
  missing: "校名缺失或占位",
  variant: "校名写法差异",
  distinct: "高校域名分开",
  linked: "跨校有共同线索",
  unresolved: "跨校待核实",
  placeholder: "姓名字段异常",
};
type Kind = keyof typeof labels;
type RowContext = {
  book: number;
  row: number;
  faculty: string;
  domain: string;
  blocked?: boolean;
  merge?: [number, number, string];
  above?: [number, string];
  below?: [number, string];
};
type School = {
  label: string;
  canonical: string;
  count: number;
  faculties: string[];
  domains: string[];
  labs: number[];
  emails: number[];
  sources: [string, number, number, number][];
  context?: RowContext[];
};
type Group = {
  category: Kind;
  name: string;
  count: number;
  schools: School[];
  sameLab: boolean;
  sameMail: boolean;
  sameFaculty: boolean;
  inconsistent: boolean;
  sharedUrl: boolean;
  gaps: number;
  distinct: number;
};
export type NameReviewData = {
  groups: Group[];
  counts: Record<Kind, number>;
  totals: Record<string, number>;
  baseline?: Record<string, number>;
};
const kinds = Object.keys(labels) as Kind[];
const key = (value: string) =>
  value.normalize("NFKC").replace(/\s/g, "").toLowerCase();
const bookNumber = (n: number) => "表 " + String(n).padStart(3, "0");
function layoutHint(item: RowContext) {
  if (item.blocked) return "原格需复查";
  const { merge, above, below } = item;
  if (merge) return "合并区 " + merge[0] + "–" + merge[1] + " 行 · " + merge[2];
  return [
    above && "上方 " + above[0] + " 行 " + above[1],
    below && "下方 " + below[0] + " 行 " + below[1],
  ].filter(Boolean).join(" ／ ");
}
function exportContext(groups: Group[]) {
  const rows = groups.flatMap(g => g.schools.flatMap(s =>
    (s.context || []).map(({book, row, faculty, domain, merge, above, below, blocked}, i) => ({
      name: g.name, school: s.label, book, row, faculty, domain, merge, above, below, blocked,
      page: s.sources[i][2],
    }))
  ));
  const url = URL.createObjectURL(new Blob([JSON.stringify({format: 1, groups: groups.length, rows})],
    {type: "application/json"}));
  const a = document.createElement("a");
  a.href = url;
  a.download = "教授库_逐行核对_" + groups.length + "组.json";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function evidence(g: Group) {
  return (
    [
      g.gaps && "缺校名 " + g.gaps + " 行",
      g.sameMail && "邮箱相同",
      g.inconsistent && "邮箱不一致",
      g.sameLab && "学术页面路径相同",
      g.sameFaculty && "院系名称相同",
      g.sharedUrl && "网址由多人使用",
    ]
      .filter(Boolean)
      .join(" · ") || "未发现共同线索"
  );
}
function exportRows(rows: Group[]) {
  const clean = (v: string | number) => {
    const t = String(v).replace(/[\u0000-\u001f]/g, " ");
    const prefix = /^[\s\uFEFF]*[=+@-]/.test(t.normalize("NFKC")) ? "'" : "";
    return '"' + prefix + t.replaceAll('"', '""') + '"';
  };
  const grid = [
    [
      "组号",
      "原表姓名（组内代表）",
      "初步分类",
      "原表校名",
      "校名对照",
      "行数",
      "院系",
      "高校域名",
      "学术页面编号（组内）",
      "邮箱编号（组内）",
      "核对线索",
    ].join(","),
  ];
  rows.forEach((g, i) =>
    g.schools.forEach((s) =>
      grid.push(
        [
          i + 1,
          g.name,
          labels[g.category],
          s.label,
          s.canonical,
          s.count,
          s.faculties.join(" / "),
          s.domains.join(" / "),
          s.labs.map((n) => "L" + n).join(" / "),
          s.emails.map((n) => "E" + n).join(" / "),
          evidence(g),
        ]
          .map(clean)
          .join(","),
      ),
    ),
  );
  const a = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", grid.join("\r\n")], { type: "text/csv;charset=utf-8" }),
  );
  a.download = "教授库_同名核对_" + rows.length + "组.csv";
  a.href = url;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function frequent(groups: Group[]) {
  const pairs = new Map<string, number>();
  for (const g of groups) {
    const k = g.schools
      .map((s) => s.label)
      .sort()
      .join(" ／ ");
    pairs.set(k, (pairs.get(k) || 0) + 1);
  }
  return [...pairs]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"))
    .slice(0, 60);
}

export function NameReview({ data }: { data: NameReviewData }) {
  const [query, search] = useState(""),
    [kind, select] = useState(""),
    [limit, more] = useState(40);
  const { counts, totals: t, baseline: b } = data;
  const term = key(query);
  const groups = data.groups.filter(
    (g) =>
      (!kind || g.category === kind) &&
      (!term ||
        key(g.name).includes(term) ||
        g.schools.some((s) =>
          [s.label, s.canonical, ...s.faculties, ...s.domains].some((x) =>
            key(x).includes(term),
          ),
        )),
  );
  const top = frequent(groups);
  const withLayout = groups.length > 0 && groups.every(g => g.schools.every(
    s => s.context?.length === s.sources.length && s.context.every((c, i) =>
      Number.isInteger(c.book) && c.row === s.sources[i][1])
  ));
  if (!t.groups) return null;
  return (
    <details className="pf-names">
      <summary>
        同名跨校核对 · {t.groups} 组 · {t.rows} 行
      </summary>
      <p>
        按统一空格、大小写和字符宽度后的姓名分组。{t.blankGroups} 组含空白校名，
        {t.nonEmptyMultiple}{" "}
        组有多个非空校名，两者可能重叠。未合并人员或修改原表。
      </p>
      {b && (
        <small>
          对比 {new Date(b.started).toLocaleString("zh-CN", { hour12: false })}{" "}
          的 {b.groups} 组　新增文件 {b.added}，移出 {b.removed}，版本变化{" "}
          {b.changed}，版本未知 {b.unverified}，有效行数或读取结果变化{" "}
          {b.changedOutcome}。
        </small>
      )}
      <div className="pf-bar">
        {kinds.map((k) => (
          <button
            key={k}
            className="btn"
            aria-pressed={kind === k}
            onClick={() => {
              select(kind === k ? "" : k);
              more(40);
            }}
          >
            {labels[k]} {counts[k]}
          </button>
        ))}
      </div>
      <p>
        校名对照只处理字形、法人前缀和大学院后缀。不同域名也可能来自转任或兼任。请核对院系和任职年份后再判断身份。
      </p>
      <small>
        组内相同编号表示同一学术页面路径（L）或非共用邮箱（E）。排除被多个姓名使用的路径、主页及通用索引。仅比较
        .ac.jp
        学术页面的域名和路径，未访问外部网页。原表链接对应「邮件发送情况」等页签的行号。
      </small>
      <div className="pf-bar">
        <input
          placeholder="姓名、学校、院系或高校域名"
          aria-label="搜索同名核对记录"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            more(40);
          }}
        />
        <button
          className="btn"
          onClick={() => {
            select("");
            search("");
            more(40);
          }}
        >
          全部分组
        </button>
        <button
          className="btn"
          disabled={!groups.length}
          onClick={() => exportRows(groups)}
        >
          导出核对清单（{groups.length} 组）
        </button>
        {withLayout && <button className="btn" onClick={() => exportContext(groups)}>
          导出逐行依据（JSON）
        </button>}
      </div>
      {withLayout && <small>表号只在本次扫描内有效。逐行依据包含合并区域和空白校名上下方的学校，不含学生姓名、文件链接、邮箱、回信或备注。邻行仅供核对，不自动填入。</small>}
      <details>
        <summary>常见校名组合 · 当前筛选前 {top.length} 项</summary>
        <ol>
          {top.map(([names, n]) => (
            <li key={names}>
              {names}　{n} 组
            </li>
          ))}
        </ol>
      </details>
      <div className="pf-scroll">
        <table aria-label="同名跨校核对明细">
          <thead>
            <tr>
              <th>姓名与分类</th>
              <th>原表校名与行数</th>
              <th>院系与高校域名</th>
              <th>核对线索与原表</th>
            </tr>
          </thead>
          <tbody>
            {groups.slice(0, limit).map((g, i) => (
              <tr key={i + g.name + kind}>
                <td>
                  <strong>{g.name}</strong>
                  <small>
                    {labels[g.category]} · {g.count} 行
                  </small>
                </td>
                <td>
                  {g.schools.map((s, j) => (
                    <div key={j}>
                      {s.label} × {s.count}
                      {s.canonical !== s.label && (
                        <small>对照　{s.canonical}</small>
                      )}
                    </div>
                  ))}
                </td>
                <td>
                  {g.schools.map((s, j) => (
                    <div key={j}>
                      {s.label}
                      <small>
                        {s.faculties.join("、") || "院系缺失"}　
                        {s.domains.join("、")}
                      </small>
                    </div>
                  ))}
                </td>
                <td>
                  {evidence(g)}
                  <details>
                    <summary>查看来源（{g.count}）</summary>
                    {g.schools.map((s, j) => (
                      <div key={j}>
                        <b>{s.label}</b>
                        {s.sources.map(([file, row, lab, mail], idx) => (
                          <small key={idx}>
                            <a
                              target="_blank"
                              rel="noreferrer"
                              href={
                                "https://drive.google.com/open?id=" +
                                encodeURIComponent(file)
                              }
                            >
                              {s.context?.[idx] ? bookNumber(s.context[idx].book) : "表 " + (j + 1) + "." + (idx + 1)} 第 {row} 行
                            </a>
                            {lab ? " · L" + lab : ""}
                            {mail ? " · E" + mail : ""}
                            {s.context?.[idx] && layoutHint(s.context[idx]) && " · " + layoutHint(s.context[idx])}
                          </small>
                        ))}
                      </div>
                    ))}
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!groups.length && <p>没有符合筛选条件的分组。</p>}
        {groups.length > limit && (
          <button className="btn" onClick={() => more(limit + 100)}>
            再显示 {Math.min(groups.length - limit, 100)} 组
          </button>
        )}
      </div>
    </details>
  );
}
