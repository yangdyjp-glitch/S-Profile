"use client";
import { useEffect, useState } from "react";
import { request, useSite } from "./ui";

export function CrmHints({ id }: { id: string }) {
  const { canImportCrmOrders, user } = useSite();
  const [hints, setHints] = useState<string[]>([]);
  useEffect(() => {
    if (!canImportCrmOrders) return;
    let active = true, busy = false;
    async function load() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const rows = await request<string[]>("services/" + encodeURIComponent(id) + "/crm-hints");
        if (active) setHints(rows);
      } catch {
        if (active) setHints(["备注提示暂时无法读取，请稍后刷新"]);
      } finally { busy = false; }
    }
    void load();
    const timer = window.setInterval(load, 300000);
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [id, user.id, canImportCrmOrders]);
  if (!canImportCrmOrders || !hints.length) return null;
  return <aside className="panel section-pad" aria-label="CRM 备注提示">
    <strong>CRM 备注提示</strong> · 仅供核对，服务记录未自动修改
    {hints.map(hint => <div key={hint}>{hint}</div>)}
  </aside>;
}
