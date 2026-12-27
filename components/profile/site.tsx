"use client";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createElement } from 'react'
import { Density } from "./Density";
import { MailEntry } from "./mail";
import { installFilterMenus } from "./filter-menu.js";
import "./filter-menu.css";
import {
  ChartColumn,
  CalendarDays,
  ChevronRight,
  ContactRound,
  GraduationCap,
  Download,
  FolderInput,
  LayoutDashboard,
  Menu,
  ShieldCheck,
  UsersRound,
  Wallet,
  X,
} from "lucide-react";
import {
  emptyWorkspace,
  type Account,
  type Workspace,
} from "../../lib/profile/model";
import { defaultFilters, type Filters } from "../../lib/profile/list";
import { managesAcademics, profileRoleLabel } from "../../lib/profile/account-access.mjs";
import type { StudentSort } from "../../lib/profile/student-list";
import { logoutTyai, openTyaiLogin, profilePath, usesTyai } from "../../lib/profile/portal";
import { mergeWorkspace, type WorkspaceUpdate } from "../../lib/profile/sync";
import { Accounts, CatalogPage } from "./admin";
import { StudentDetail } from "./detail";
import { TeachingWorkbench } from "./teaching";
import { CrmOrders } from "./crm-orders";
import { SguHandoff } from "./sgu-handoff";
import { GlobalStudentSearch } from "./global-student-search";
import { TailPaymentsProvider, TailReminder, type TailNotice } from "./tail-payments";
import { PerformancePrompt } from "./performance";
import { PasswordEditor } from "./editors";
import { Login } from "./login";
import {
  ApiError,
  Dialog,
  Empty,
  ErrorBox,
  request,
  SiteContext,
  type View,
  type WorkspaceWrite,
} from "./ui";
import { ExportDialog, Students, Workbench } from "./workbench";
const adminImportsRoute = "admin/imports";
const tyaiWorkspaceHref = "/?view=workspace";
const SyncMonitor = lazy(() => import("./sync-monitor"));
function MonitorCount() {
  const [n,set]=useState(0);
  useEffect(()=>{
    let active=true;
    const read=()=>request<{notices?:unknown[]}>("mail/monitor?brief=1")
      .then(data=>{if(active)set(data.notices?.length||0)}).catch(()=>{if(active)set(0)});
    void read();
    const timer=setInterval(()=>{if(!document.hidden)void read()},60000);
    return ()=>{active=false;clearInterval(timer)};
  },[]);
  return n?<b aria-label="同步监控未读提醒"> · {n}</b>:null;
}
const ImportPage = lazy(() => import("./import-page"));
const RewardsPage = lazy(() => import("./rewards-page"));
const StatisticsPage = lazy(() => import("./statistics-page"));
const Professors = lazy(() => import("./professors"));
const servicePages = ["services", "teaching", "crm-orders"];
const detailSources = [...servicePages, "students", "statistics", "rewards"];
type CrmAccess = "none" | "import" | "orders";
type SiteAccess = { user: Account | null; canSetup: boolean; canManageAccounts: boolean; canViewCrmOrders: boolean; canImportCrmOrders: boolean; workspace?: WorkspaceUpdate };
function crmAccessFor(a: SiteAccess): CrmAccess {
  if (!a.user || a.canImportCrmOrders !== true) return "none";
  return managesAcademics(a.user) && a.canViewCrmOrders === true ? "orders" : "import";
}
const businessNav = [
  { key: "services", name: "服务工作台", en: "Services", icon: LayoutDashboard },
  { key: "students", name: "学生档案", en: "Students", icon: UsersRound },
  { key: "professors", name: "教授库", en: "Professors", icon: GraduationCap },
  { key: "statistics", name: "数据统计", en: "Statistics", icon: ChartColumn },
  { key: "rewards", name: "奖励结算", en: "Rewards", icon: Wallet },
];
const managementNav = [
  { key: "catalogs", name: "业务名册", en: "Catalogs", icon: ContactRound },
  { key: "accounts", name: "账号管理", en: "Accounts", icon: ShieldCheck },
];
const nav = [...businessNav, ...managementNav];
export default function Site() {
  useEffect(() => installFilterMenus("profile"), []);
  const [user, setUser] = useState<Account | null>(null),
    [canSetup, setCan] = useState(false),
    [canManageAccounts, setCanManageAccounts] = useState(false),
    [crmAccess, setCrmAccess] = useState<CrmAccess>("none"),
    [w, setW] = useState<Workspace>(emptyWorkspace),
    [loaded, setLoaded] = useState(false),
    [checking, setChecking] = useState(true),
    [error, setError] = useState("");
  const canViewCrmOrders = crmAccess === "orders", canImportCrmOrders = crmAccess !== "none";
  const [route, setRoute] = useState("services"),
    [detailList, setDetailList] = useState("students"),
    [filters, setFilters] = useState<Filters>(defaultFilters),
    [restoreServiceScroll, setRestoreServiceScroll] = useState(false),
    [studentQuery, setStudentQuery] = useState(""),
    [studentOrderPeriod, setStudentOrderPeriod] = useState(""),
    [studentInstitution, setStudentInstitution] = useState(""),
    [studentListPage, setStudentListPage] = useState(1),
    [studentSort, setStudentSort] = useState<StudentSort | null>(null),
    [view, setView] = useState<View | null>(null),
    [toast, notice] = useState(""),
    [menu, setMenu] = useState(false);
  const [tailNotice, setTailNotice] = useState<TailNotice | null>(null);
  const [performanceNotice, setPerformanceNotice] = useState("");
  const canConfirmPerformance = user?.canConfirmPerformance === true;
  const promptService = canConfirmPerformance && performanceNotice ? w.services.find(s => s.id === performanceNotice) : undefined;
  const dismissPerformance = useCallback(() => setPerformanceNotice(""), []);
  const lastTailKey = useRef("");
  const dismissTail = useCallback(() => setTailNotice(null), []);
  const serviceListScrollRef = useRef({ top: 0, left: 0 });
  const navToggle = useRef<HTMLButtonElement>(null);
  const navClose = useRef<HTMLButtonElement>(null);
  const sidebarDialogTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const trigger = sidebarDialogTrigger.current;
    if (view || !trigger) return;
    sidebarDialogTrigger.current = null;
    const target = window.matchMedia("(max-width: 780px)").matches ? navToggle.current : trigger;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [view]);
  const dismissMenu = useCallback(() => {
    setMenu(false);
    requestAnimationFrame(() => navToggle.current?.focus());
  }, []);
  useEffect(() => {
    if (!menu) return;
    navClose.current?.focus();
    const mobile = window.matchMedia("(max-width: 780px)");
    const resized = () => {
      if (!mobile.matches) setMenu(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) dismissMenu();
    };
    mobile.addEventListener("change", resized);
    document.addEventListener("keydown", escape);
    return () => {
      mobile.removeEventListener("change", resized);
      document.removeEventListener("keydown", escape);
    };
  }, [menu, dismissMenu]);
  const cursor = useRef<number | null>(null);
  const session = useRef(0);
  const refreshing = useRef<Promise<void> | null>(null);
  const planViewer = useRef("");
  const apply = useCallback(function acceptUpdate(update: WorkspaceUpdate, base: number | null, generation: number) {
    if (session.current !== generation) return;
    // A delayed focus request must not replace a newer edit or another user's workspace.
    const current = cursor.current;
    // A full response to the current cursor can also signal a restored database.
    const reset = update.full && current !== null && base === current && update.cursor < current;
    if (current !== null && (update.cursor < current || (update.cursor === current && base !== current)) && !reset) return;
    // An account's school access can change without a service revision. Discard
    // the previous view and fetch its replacement before showing school details.
    const scope = update.data.planAccess;
    const viewer = scope ? JSON.stringify([scope.manager, scope.teacher]) : "";
    if (!update.full && viewer !== planViewer.current) {
      cursor.current = null;
      setView(null);
      setW(emptyWorkspace);
      setLoaded(false);
      void request<WorkspaceUpdate>("workspace?sync=1")
        .then(full => acceptUpdate(full, null, generation))
        .catch(e => { if (session.current === generation) setError(e.message); });
      return;
    }
    planViewer.current = viewer;
    cursor.current = update.cursor;
    setW((current) => mergeWorkspace(current, update));
    setLoaded(true);
  }, []);
  const refresh = useCallback((): Promise<void> => {
    if (refreshing.current) return refreshing.current;
    const base = cursor.current, generation = session.current;
    const path = base === null ? "workspace?sync=1" : "workspace?since=" + base;
    const task = request<WorkspaceUpdate | Workspace>(path)
      .then((update) => {
        if (session.current !== generation) return;
        if ("cursor" in update) apply(update, base, generation);
        else {
          setW(update);
          setLoaded(true);
        }
      })
      .finally(() => {
        if (refreshing.current === task) refreshing.current = null;
      });
    refreshing.current = task;
    return task;
  }, [apply]);
  const dialogSource = useRef<Element | null>(null);
  const write: WorkspaceWrite = useCallback(async (path, method, data, key = crypto.randomUUID()) => {
    const base = cursor.current, generation = session.current;
    // Keep the opener itself so two services with the same student name cannot be confused.
    const active = document.activeElement;
    const source = active?.closest("dialog") ? dialogSource.current : active;
    const target = source?.closest("tbody tr, .facts > div, .timeline article, .panel, .page-head, .detail-field-value");
    const result = await request(path, method, data, key, base);
    if (generation !== session.current) throw new Error("登录状态已变更，请重新打开资料");
    if (result.workspace) apply(result.workspace, base, generation);
    else await refresh();
    if (generation === session.current && (result.tailEvent === "admitted" || result.tailEvent === "closed")
      && typeof result.serviceId === "string" && lastTailKey.current !== key) {
      lastTailKey.current = key;
      setTailNotice({ key, serviceId: result.serviceId, event: result.tailEvent });
      if (canConfirmPerformance && result.performancePending === true) setPerformanceNotice(result.serviceId);
    }
    if (target && generation === session.current && method !== "DELETE") {
      requestAnimationFrame(() => {
        if (!target.isConnected || generation !== session.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        const cells = target.matches("tr") ? Array.from(target.children) : [target];
        for (const cell of cells) {
          cell.animate?.([{ backgroundColor: "#e0f3e6", offset: 0.2 }, {}], { duration: 740, easing: "ease-out" });
        }
      });
    }
    return result;
  }, [apply, refresh, canConfirmPerformance]);
  const clear = useCallback(() => {
    session.current++;
    cursor.current = null;
    refreshing.current = null;
    setChecking(false);
    setUser(null);
    setW(emptyWorkspace);
    setLoaded(false);
    setView(null);
    setTailNotice(null);
    setPerformanceNotice("");
    lastTailKey.current = "";
    setMenu(false);
    setCan(false);
    setCanManageAccounts(false);
    setCrmAccess("none");
    setFilters(defaultFilters);
    setRestoreServiceScroll(false);
    setStudentQuery("");
    setStudentOrderPeriod("");
    setStudentInstitution("");
    setStudentListPage(1);
    setStudentSort(null);
    serviceListScrollRef.current = { top: 0, left: 0 };
  }, []);
  const access = useCallback(async () => {
    const generation = session.current;
    setError("");
    try {
      const a = await request<SiteAccess>("access?workspace=1");
      if (session.current !== generation) return;
      if (!a.user && usesTyai()) {
        openTyaiLogin();
        return;
      }
      setCan(a.canSetup);
      setCanManageAccounts(a.canManageAccounts === true);
      setCrmAccess(crmAccessFor(a));
      setUser(a.user);
      if (a.workspace) apply(a.workspace, null, generation);
      else if (a.user) await refresh();
    } catch (e) {
      if (session.current === generation) setError((e as Error).message);
    } finally {
      if (session.current === generation) setChecking(false);
    }
  }, [refresh, apply]);
  const lastList = useRef("students");
  const selectLocation = useCallback(() => {
    if (location.hash === "#imports") window.history.replaceState(window.history.state, "", "#" + adminImportsRoute);
    const path = location.hash.slice(1) || "services", section = path.split("/")[0];
    if (section === "services") setRestoreServiceScroll(serviceListScrollRef.current.top > 0);
    if (detailSources.includes(section)) lastList.current = section;
    if (section === "student" || section === "service") {
      const saved = window.history.state?.profileList;
      if (detailSources.includes(saved)) lastList.current = saved;
      else if (section === "service") lastList.current = "services";
      if (saved !== lastList.current) {
        window.history.replaceState({ ...window.history.state, profileList: lastList.current }, "");
      }
      setDetailList(lastList.current);
    }
    setRoute(path);
    setMenu(false);
    setView(null);
  }, []);
  useEffect(() => {
    void access();
    selectLocation();
    window.addEventListener("hashchange", selectLocation);
    window.addEventListener("profile-session-expired", clear);
    return () => {
      window.removeEventListener("hashchange", selectLocation);
      window.removeEventListener("profile-session-expired", clear);
    };
  }, [access, clear, selectLocation]);
  const accountId = user?.id;
  useEffect(() => {
    if (!accountId) return;
    let sequence = 0;
    const updateAccount = (next?: Account | null) => {
      const allowed = next?.canConfirmPerformance === true;
      const canDeleteStudents = next?.canDeleteStudents === true;
      const isAcademicSupervisor = next?.isAcademicSupervisor === true;
      if (!allowed) setPerformanceNotice("");
      setUser(old => {
        if (!old || old.id !== accountId) return old;
        const role = next?.role ?? old.role;
        return old.role === role && old.canConfirmPerformance === allowed && old.canDeleteStudents === canDeleteStudents &&
          old.isAcademicSupervisor === isAcademicSupervisor ? old : { ...old, role, canConfirmPerformance: allowed, canDeleteStudents, isAcademicSupervisor };
      });
    };
    let focusTask: Promise<void> | null = null;
    const checkAccess = async (withChanges = false) => {
      if (document.visibilityState !== "visible") return;
      const current = ++sequence, generation = session.current;
      const base = withChanges ? cursor.current : null;
      const a = await request<SiteAccess>(base !== null ? "access?since=" + base : "access").catch((e) => {
        if (current === sequence && generation === session.current) {
          if (e instanceof ApiError && e.status === 403) { clear(); setError(e.message); }
          else if (withChanges) setError(e.message);
        }
        return null;
      });
      if (generation !== session.current) return;
      // A newer permission poll may finish first. Its result must take
      // precedence, but a workspace delta for the same session is still useful.
      if (a?.user?.id === accountId && a.workspace) apply(a.workspace, base, generation);
      if (current !== sequence) return;
      if (a?.user?.id === accountId) {
        setCrmAccess(crmAccessFor(a));
        setCanManageAccounts(a.canManageAccounts === true);
        updateAccount(a.user);
        if (withChanges) {
          setError("");
          if (!a.workspace) await refresh().catch(e => setError(e.message));
        }
      } else if (a) {
        clear();
        void access();
      } else {
        setCanManageAccounts(false);
        setCrmAccess("none");
        updateAccount(null);
      }
    };
    const denied = (event: Event) => {
      sequence++;
      const pageOnly = (event as CustomEvent).detail === "page";
      setCrmAccess(current => pageOnly && current !== "none" ? "import" : "none");
    };
    const performanceDenied = () => { sequence++; updateAccount(null); };
    const focus = () => {
      if (document.visibilityState !== "visible" || focusTask) return;
      focusTask = checkAccess(true).finally(() => { focusTask = null; });
    };
    const permissionChanged = () => { void checkAccess(); };
    const timer = window.setInterval(() => { if (!focusTask) permissionChanged(); }, 30000);
    window.addEventListener("focus", focus);
    window.addEventListener("profile-account-access-changed", permissionChanged);
    window.addEventListener("profile-performance-access-denied", performanceDenied);
    window.addEventListener("profile-crm-access-denied", denied);
    return () => {
      sequence++;
      window.clearInterval(timer);
      window.removeEventListener("focus", focus);
      window.removeEventListener("profile-account-access-changed", permissionChanged);
      window.removeEventListener("profile-performance-access-denied", performanceDenied);
      window.removeEventListener("profile-crm-access-denied", denied);
    };
  }, [accountId, refresh, apply, clear, access]);
  const blockedOrderRoute = !!user && !canViewCrmOrders && route.split("/")[0] === "crm-orders";
  useEffect(() => {
    if (user && route === "accounts" && canManageAccounts && usesTyai()) window.location.replace("/admin");
  }, [user, route, canManageAccounts]);
  useEffect(() => {
    if (blockedOrderRoute) window.location.replace("#services");
  }, [blockedOrderRoute]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => notice(""), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  const go = useCallback((path: string) => {
    if (location.hash !== "#" + path) {
      window.history.pushState(null, "", "#" + path);
      selectLocation();
    }
    if (menu) dismissMenu();
  }, [menu, dismissMenu, selectLocation]);
  const open = useCallback((title: string, node: React.ReactNode, wide = false, anchor?: HTMLButtonElement, onCancel?: () => void) => {
    dialogSource.current = anchor ?? document.activeElement;
    setView({ title, node, wide, anchor, onCancel });
    setMenu(false);
  }, []);
  const close = useCallback(() => setView(null), []);
  const site = useMemo(() => user && ({ w, user, canImportCrmOrders, refresh, write, open, close, notice, go }),
    [w, user, canImportCrmOrders, refresh, write, open, close, go]);
  async function logout() {
    try {
      if (usesTyai()) {
        await logoutTyai();
        return;
      }
      await request("auth/sign-out", "POST", {});
      clear();
      go("services");
      await access();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (checking && !user) return <div role="status" className="desk-loading">正在打开工作台</div>;
  if ((!user || !site) && usesTyai())
    return <Empty title={error || "正在前往 TYAI 登录"} action={<a className="btn" href={tyaiWorkspaceHref}>返回 TYAI 工作台</a>} />;
  if (!user || !site)
    return <Login canSetup={canSetup} refresh={access} accessError={error} />;
  const [page, id, child, selectedServiceId] = (blockedOrderRoute ? "services" : route).split("/"),
    monitorPage = route === "admin/sync" && managesAcademics(user),
    adminImports = monitorPage || (route === adminImportsRoute && user.role === "admin"),
    studentDetail = page === "student" || page === "service",
    legacyService = page === "service" ? w.services.find((s) => s.id === id) : undefined,
    section = studentDetail ? detailList : page,
    active = servicePages.includes(section) ? "services" : section;
  const displayName = user.name || user.username || "当前账号";
  const accountMeta = [profileRoleLabel(user), user.username !== displayName ? user.username : null].filter(Boolean).join(" · ");
  const inPortal = usesTyai();
  const openSidebarDialog = (trigger: HTMLButtonElement, title: string, node: React.ReactNode) => {
    sidebarDialogTrigger.current = trigger;
    open(title, node);
  };
  const navItem = (item: (typeof nav)[number]) => (
    <button key={item.key} type="button" className={item.key === active ? "active" : undefined}
      aria-current={item.key === active ? "page" : undefined} onClick={() => go(item.key)}>
      <item.icon size={18} aria-hidden="true" />{item.name}
      <small lang="en" aria-hidden="true">{item.en}</small>
    </button>
  );
  return (
    <SiteContext.Provider value={site}>
      <TailPaymentsProvider key={user.id} active={studentDetail || !!tailNotice ||
        (page === "services" && (filters.phase === "admitted" || filters.phase === "completed"))}>
      <div className="shell ty-profile">
        {menu && (
          <button
            className="side-cover"
            aria-label="关闭导航"
            tabIndex={-1}
            onClick={dismissMenu}
          />
        )}
        <aside id="workspace-navigation" className={"sidebar" + (menu ? " shown" : "")}>
          <div className="side-brand">
            <div>
              <img className="ty-logo" src={profilePath("/ui/brand.svg")} alt="途洋集团" />
            </div>
            <button
              ref={navClose}
              className="icon mobile"
              aria-label="关闭导航"
              onClick={dismissMenu}
            >
              <X size={18} />
            </button>
          </div>
          <div className="ty-module"><div><strong>S-Profile</strong><span>学生服务管理</span></div><img src={profilePath("/ui/module.webp")} alt="" /></div>
          <p className="ty-nav-label">业务导航</p>
          <nav aria-label="主导航">
            {businessNav.map(navItem)}
            <div className="ty-nav-group" role="group" aria-labelledby="profile-tools-title">
              <p id="profile-tools-title" className="ty-nav-label">管理与工具</p>
              {managementNav.filter((item) => item.key !== "accounts" || canManageAccounts).map(navItem)}
              {inPortal && (
                <button type="button" onClick={(e) => openSidebarDialog(e.currentTarget, "导出 Excel", <ExportDialog filters={filters} />)}>
                  <Download size={18} aria-hidden="true" />导出 Excel
                </button>
              )}
              {managesAcademics(user) && (
                <button type="button" className={adminImports ? "active" : undefined}
                  aria-current={adminImports ? "page" : undefined} onClick={() => go(user.role === "admin" ? adminImportsRoute : "admin/sync")}>
                  <FolderInput size={18} aria-hidden="true" />{user.role === "admin" ? "管理后台" : "同步监控"}<MonitorCount key={user.id}/>
                </button>
              )}
            </div>
          </nav>
          <section className="ty-account" aria-label="当前账号">
            <div className="ty-account__identity">
              <span className="ty-account__avatar" aria-hidden="true">{Array.from(displayName)[0]}</span>
              <span className="ty-account__copy">
                <strong className="ty-account__name" title={displayName}>{displayName}</strong>
                <span className="ty-account__meta" title={accountMeta}>{accountMeta}</span>
              </span>
            </div>
            <div className="ty-account__tools" role="group" aria-label="账号操作">
              {inPortal ? (
                <>
                  <a className="ty-account__action" href={tyaiWorkspaceHref} aria-label="返回 TYAI 工作台" title="返回 TYAI 工作台">
                    <span className="ty-account__icon" data-icon="home" aria-hidden="true" />工作台
                  </a>
                  <a className="ty-account__action" href="/account" aria-label="个人账号" title="个人账号">
                    <span className="ty-account__icon" data-icon="user" aria-hidden="true" />账号
                  </a>
                </>
              ) : (
                <button className="ty-account__action" type="button" onClick={(e) => openSidebarDialog(e.currentTarget, "修改自己的密码", <PasswordEditor />)}>
                  <span className="ty-account__icon" data-icon="key" aria-hidden="true" />修改密码
                </button>
              )}
              <button className="ty-account__action" type="button" data-action="logout" aria-label="退出登录" title="退出登录" onClick={logout}>
                <span className="ty-account__icon" data-icon="logout" aria-hidden="true" />退出
              </button>
            </div>
          </section>
        </aside>
        <div className="shell-body" inert={menu}>
          <header className="ty-profile-bar"><span><LayoutDashboard size={16} />集团工作台<ChevronRight size={13} />{createElement('tyai-module', null, 'S-Profile')}<ChevronRight size={13} /><b>{monitorPage ? "同步监控" : adminImports ? "管理后台" : page === "student" ? "学生详情" : nav.find(n => n.key === active)?.name || "工作台"}</b></span><Density key={user.id} account={user.id} canAdjust={user.role === "admin"} /><span><CalendarDays size={15} />{new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" })}</span></header>
          <main className="workspace-main">
            <button
              ref={navToggle}
              className="icon mobile nav-toggle"
              aria-label="打开导航"
              aria-controls="workspace-navigation"
              aria-expanded={menu}
              onClick={() => setMenu(true)}
            >
              <Menu size={20} />
            </button>
            <ErrorBox message={error} />
            {loaded && servicePages.includes(page) && (
              <div className="workspace-tools">
                {inPortal && <span className="service-desk-title">服务工作台</span>}
                <nav aria-label="服务类型" className="segmented">
                  {[["services","申请服务"],["teaching","授课服务"],["crm-orders","CRM 签约订单"]]
                    .filter(([p]) => p !== "crm-orders" || canViewCrmOrders).map(([p,label]) =>
                    <button key={p} className={p===page ? "selected" : ""} aria-current={p===page ? "page" : undefined} onClick={()=>go(p)}>{label}</button>)}
                </nav>
                {page === "services" && <MailEntry key={user.id} />}
                <GlobalStudentSearch />
              </div>
            )}
            {!loaded ? (
              <div role="status" className="desk-loading">正在读取服务资料</div>
            ) : page === "services" ? (
              <Workbench filters={filters} setFilters={next => {
                serviceListScrollRef.current = { top: 0, left: 0 };
                setRestoreServiceScroll(false);
                setFilters(next);
              }} scrollPositionRef={serviceListScrollRef} restoringScroll={restoreServiceScroll} />
            ) : page === "teaching" ? (
              <TeachingWorkbench />
            ) : page === "sgu-handoff" ? (
              <SguHandoff key={route} id={id} index={child} />
            ) : page === "crm-orders" ? (
              <CrmOrders key={id || "all"} no={id} />
            ) : page === "students" ? (
              <Students
                q={studentQuery} search={setStudentQuery}
                orderPeriod={studentOrderPeriod} setOrderPeriod={setStudentOrderPeriod}
                institution={studentInstitution} setInstitution={setStudentInstitution}
                page={studentListPage} setPage={setStudentListPage}
                sort={studentSort} setSort={setStudentSort}
              />
            ) : page === "service" && !legacyService ? (
              <Empty title="找不到这份服务" />
            ) : studentDetail ? (
              <StudentDetail
                key={legacyService?.studentId || id}
                id={legacyService?.studentId || id}
                serviceId={legacyService?.id || (child === "service" ? selectedServiceId : undefined)}
                legacy={page === "service"}
              />
            ) : page === "professors" ? (
              <Suspense fallback={<div role="status" className="desk-loading">正在读取教授库</div>}>
                <Professors key={user.id} />
              </Suspense>
            ) : page === "statistics" ? (
              <Suspense fallback={<div role="status" className="desk-loading">正在打开数据统计</div>}>
                <StatisticsPage route={route} />
              </Suspense>
            ) : page === "rewards" ? (
              <Suspense fallback={<div role="status" className="desk-loading">正在打开奖励结算</div>}>
                <RewardsPage />
              </Suspense>
            ) : adminImports ? (
              <Suspense fallback={<div role="status" className="desk-loading">正在打开管理后台</div>}>
                {monitorPage ? <SyncMonitor key={user.id + ":" + user.role} /> : <ImportPage />}
              </Suspense>
            ) : page === "catalogs" ? (
              <CatalogPage />
            ) : page === "accounts" ? (
              usesTyai() ? <Empty title={canManageAccounts ? "正在打开 TYAI 账号管理" : "账号管理仅向 TYAI 平台管理员开放"}
                action={<button className="btn" onClick={() => go("services")}>返回服务工作台</button>} /> : <Accounts />
            ) : (
              <Empty
                title="页面不存在"
                action={
                  <button className="btn" onClick={() => go("services")}>
                    返回工作台
                  </button>
                }
              />
            )}
          </main>
        </div>
      </div>
      {view && !blockedOrderRoute && <Dialog view={view} close={() => setView(null)} />}{" "}
      {!view && promptService && <PerformancePrompt key={promptService.id} s={promptService} dismiss={dismissPerformance} />}
      {!view && !promptService && tailNotice && <TailReminder item={tailNotice} dismiss={dismissTail} />}
      {toast && (
        <div role="status" className="toast">
          {toast}
        </div>
      )}
      </TailPaymentsProvider>
    </SiteContext.Provider>
  );
}
