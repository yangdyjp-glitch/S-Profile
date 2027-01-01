"use client";
import { schoolTableLabel } from "../../lib/profile/universities.mjs";
import { useEffect, useState } from "react";
import { GraduationCap } from "lucide-react";
import { request, useSite } from "./ui";
import type { Service } from "../../lib/profile/model";
import "./professors.css";

export const endpoint = "mail/directory";
export const getDirectory = <T,>(action: string, values: Record<string, string> = {}, signal?:AbortSignal) =>
  request<T>(endpoint + "?" + new URLSearchParams({ action, ...values }),"GET",undefined,undefined,undefined,signal);
export const postDirectory = (action: string, data: object = {}) =>
  request(endpoint, "POST", { action, ...data });
export type Professor = {
  manual?: boolean;
  extra?: {col:string;label:string;value:string}[];
  id: string;
  name: string;
  school: string;
  schoolDisplay?: string;
  schoolProof?: string;
  faculty: string;
  major: string;
  title: string;
  email: string;
  emailType?: "personal"|"office"|"lab"|"pending";
  emailBasis?:string;
  emailState?: "verified"|"unverified"|"lab"|"office"|"pending"|"conflict"|"missing";
  identityState?: "confirmed"|"basic"|"pending"|"conflict"|"legacy";
  identityBasis?:string;
  identityUrl?:string;
  identityDate?:string;
  emailProof?:string;
  publicEmail?:string;
  publicEmailUrl?:string;
  personalHomepage?:string;
  personalRoute?:"email"|"homepage"|"both"|"missing";
  labName: string;
  lab: string;
  keywords: string;
  field: string;
  intro: string;
  note: string;
  status: string;
  batch: string;
  until: string;
  reference: string;
  rate: number | null;
  contacts: number;
  replies: number;
  offers: number | null;
  last: number | null;
  first: number | null;
  mailSource?:boolean; bounceCount?:number; sentCount: number | null;
  replyCount: number | null;
  verifiedAt: number | null;
  researchAt: number | null;
  reviewDate?: string;
  reviewBasis?: string;
  reviewUrl?: string;
  sourceCount: number;
};
export const mailLabels={verified:"个人邮箱已核实",unverified:"个人邮箱待核实",lab:"研究室共用邮箱",office:"学校事务窗口",pending:"邮箱归属待核实",conflict:"邮箱冲突",missing:"暂无邮箱"};
type Candidate = Professor & { reason: string; prior: boolean };
type Candidates = {
  candidates: Candidate[];
  contacted: Candidate[];
  favorites: Candidate[];
  words: string;
  seq: number;
};

function Recommend({ s }: { s: Service }) {
  const { close, notice } = useSite();
  const [data, setData] = useState<Candidates>(),
    [selected, select] = useState<string[]>([]),
    [words, setWords] = useState("");
  const [tab, switchTab] = useState<"candidates" | "favorites" | "contacted">("candidates");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const student = s.studentId,
    service = s.id;
  useEffect(() => {
    let valid = true;
    getDirectory<Candidates>("recommend", { student, service })
      .then((result) => {
        if (valid) {
          setData(result);
          setWords(result.words);
          select(result.favorites.map((p) => p.id));
        }
      })
      .catch((e) => {
        if (valid) setError(e.message);
      });
    return () => {
      valid = false;
    };
  }, [student, service]);
  async function update(save: boolean) {
    setBusy(true);
    setError("");
    try {
      if (save) {
        await postDirectory("save", { service, student, words, ids: selected, seq: data?.seq });
        window.dispatchEvent(new Event("professor-queue-change"));
        notice("已更新待发教授，已发记录会自动排除");
        close();
      } else {
        const result = await getDirectory<Candidates>("recommend", { student, service, words });
        if (data && result.seq !== data.seq) throw new Error("资料已更新，请重新打开");
        setData(result);
        switchTab("candidates");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="prof prof-dialog">
      <div className="pf-note">
        {s.major || "专业方向待补充"} · {s.targets.join("、") || "入学批次未填"}
        　保存候选不会发信或改变联系统计。
      </div>
      <form
        className="pf-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void update(false);
        }}
      >
        <input
          aria-label="研究关键词"
          placeholder="补充研究关键词，用空格或顿号分隔"
          value={words}
          onChange={(e) => setWords(e.target.value)}
        />
        <button className="btn" disabled={busy || !data}>
          匹配教授
        </button>
      </form>
      <div className="pf-tabs">
        {(["candidates", "favorites", "contacted"] as const).map((key, i) => (
          <button key={key} aria-pressed={key === tab} onClick={() => switchTab(key)}>
            {["推荐候选", "已保存", "已联系"][i]} {data?.[key].length ?? "…"}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {data && !data[tab].length && (
        <div className="pf-empty">
          {tab === "candidates" ? "暂无匹配教授，可调整关键词或核对资料。" : "暂无记录"}
        </div>
      )}
      <div className="pf-results">
        {data?.[tab].map((p) => (
          <label key={p.id} className="pf-result">
            <input
              type="checkbox"
              checked={selected.includes(p.id)}
              disabled={(!selected.includes(p.id) && (p.prior || p.status !== "可联系")) || busy}
              onChange={(e) =>
                select(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
              }
            />
            <span>
              <b>
                {p.name}　{schoolTableLabel(p.schoolDisplay || p.school, p.email)}
              </b>
              　{p.faculty}{" "}
                {p.publicEmail?<small> · 校方个人邮箱 {p.publicEmail}</small>:p.emailState&&<small> · {mailLabels[p.emailState]}</small>}
                {p.personalHomepage&&<a href={p.personalHomepage} target="_blank" rel="noreferrer"> 个人主页 ↗</a>}
              {p.lab && (
                <a href={p.lab} target="_blank" rel="noreferrer">
                  研究室官网
                </a>
              )}
              <small>{[p.field, p.keywords, p.intro].filter(Boolean).join(" · ")}</small>
              {p.reason}
            </span>
          </label>
        ))}
      </div>
      <div className="pf-bar">
        <button className="btn" onClick={close}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={busy || !data || words !== data.words}
          onClick={() => update(true)}
        >
          更新待发教授（{selected.length}）
        </button>
      </div>
    </div>
  );
}
export function RecommendButton({ service: s }: { service: Service }) {
  const { open } = useSite();
  return (
    <button className="btn" onClick={() => open("推荐教授", <Recommend s={s} />, true)}>
      <GraduationCap size={16} />
      推荐教授
    </button>
  );
}
