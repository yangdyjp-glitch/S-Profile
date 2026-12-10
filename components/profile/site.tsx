"use client";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChartColumn,
  ChevronUp,
  ContactRound,
  Download,
  FolderInput,
  KeyRound,
  LayoutDashboard,
  LogOut,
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
import { profileRoleLabel } from "../../lib/profile/account-access.mjs";
import type { StudentSort } from "../../lib/profile/student-list";
import { logoutTyai, openTyaiLogin, usesTyai } from "../../lib/profile/portal";
import { mergeWorkspace, type WorkspaceUpdate } from "../../lib/profile/sync";
import { Accounts, CatalogPage } from "./admin";
import { StudentDetail } from "./detail";
import { TeachingWorkbench } from "./teaching";
import { CrmOrders } from "./crm-orders";
import { GlobalStudentSearch } from "./global-student-search";
import { TailPaymentsProvider, TailReminder, type TailNotice } from "./tail-payments";
import { PerformancePrompt } from "./performance";
import { PasswordEditor } from "./editors";
import { Login } from "./login";
import {
  Brand,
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
const ImportPage = lazy(() => import("./import-page"));
const RewardsPage = lazy(() => import("./rewards-page"));
const StatisticsPage = lazy(() => import("./statistics-page"));
const servicePages = ["services", "teaching", "crm-orders"];
const detailSources = [...servicePages, "students", "statistics", "rewards"];
type CrmAccess = "none" | "import" | "orders";
type SiteAccess = { user: Account | null; canSetup: boolean; canManageAccounts: boolean; canViewCrmOrders: boolean; canImportCrmOrders: boolean; workspace?: WorkspaceUpdate };
function crmAccessFor(a: SiteAccess): CrmAccess {
  if (!a.user || a.canImportCrmOrders !== true) return "none";
  return a.user.role === "admin" && a.canViewCrmOrders === true ? "orders" : "import";
}
const nav = [
  { key: "services", name: "服务工作台", en: "Services", icon: LayoutDashboard },
  { key: "students", name: "学生档案", en: "Students", icon: UsersRound },
  { key: "statistics", name: "数据统计", en: "Statistics", icon: ChartColumn },
  { key: "rewards", name: "奖励结算", en: "Rewards", icon: Wallet },
  { key: "catalogs", name: "业务名册", en: "Catalogs", icon: ContactRound },
  { key: "accounts", name: "账号管理", en: "Accounts", icon: ShieldCheck },
];
export default function Site() {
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
    [menu, setMenu] = useState(false),
    [profile, setProfile] = useState(false);
  const accountMenu = useRef<HTMLDivElement>(null);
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
  const dismissMenu = useCallback(() => {
    setMenu(false);
    setProfile(false);
    requestAnimationFrame(() => navToggle.current?.focus());
  }, []);
  useEffect(() => {
    if (!menu) return;
    navClose.current?.focus();
    const mobile = window.matchMedia("(max-width: 780px)");
    const resized = () => {
      if (!mobile.matches) setMenu(false);
    };
    mobile.addEventListener("change", resized);
    return () => mobile.removeEventListener("change", resized);
  }, [menu]);
  useEffect(() => {
    if (!menu && !profile) return;
    const outside = (e: PointerEvent) => {
      if (!accountMenu.current?.contains(e.target as Node)) setProfile(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (profile) {
        setProfile(false);
        accountMenu.current?.querySelector("button")?.focus();
      } else {
        dismissMenu();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu, profile, dismissMenu]);
  const cursor = useRef<number | null>(null);
  const session = useRef(0);
  const refreshing = useRef<Promise<void> | null>(null);
  const apply = useCallback((update: WorkspaceUpdate, base: number | null, generation: number) => {
    if (session.current !== generation) return;
    // A delayed focus request must not replace a newer edit or another user's workspace.
    const current = cursor.current;
    // A full response to the current cursor can also signal a restored database.
    const reset = update.full && current !== null && base === current && update.cursor < current;
    if (current !== null && update.cursor <= current && !reset) return;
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
  const write: WorkspaceWrite = useCallback(async (path, method, data, key = crypto.randomUUID()) => {
    const base = cursor.current, generation = session.current;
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
    setProfile(false);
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
    setProfile(false);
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
    setProfile(false);
  }, [menu, dismissMenu, selectLocation]);
  const open = useCallback((title: string, node: React.ReactNode, wide = false, anchor?: HTMLButtonElement, onCancel?: () => void) => {
    setView({ title, node, wide, anchor, onCancel });
    setProfile(false);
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
  if (checking && !user) return <Empty title="正在打开工作台" />;
  if ((!user || !site) && usesTyai())
    return <Empty title={error || "正在前往 TYAI 登录"} action={<a className="btn" href="/">返回 TYAI 工作台</a>} />;
  if (!user || !site)
    return <Login canSetup={canSetup} refresh={access} accessError={error} />;
  const [page, id, child, selectedServiceId] = (blockedOrderRoute ? "services" : route).split("/"),
    adminImports = route === adminImportsRoute && user.role === "admin",
    studentDetail = page === "student" || page === "service",
    legacyService = page === "service" ? w.services.find((s) => s.id === id) : undefined,
    section = studentDetail ? detailList : page,
    active = servicePages.includes(section) ? "services" : section;
  return (
    <SiteContext.Provider value={site}>
      <TailPaymentsProvider key={user.id} active={studentDetail || !!tailNotice ||
        (page === "services" && (filters.phase === "admitted" || filters.phase === "completed"))}>
      <div className="shell">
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
              <Brand />
              <div className="side-caption">学生服务管理</div>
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
          <nav aria-label="主导航">
            {nav
              .filter((n) => n.key !== "accounts" || canManageAccounts)
              .map((n) => (
                <button
                  key={n.key}
                  className={
                    (n.key === active ? "active " : "") +
                    (n.key === "catalogs" ? "divider" : "")
                  }
                  aria-current={n.key === active ? "page" : undefined}
                  onClick={() => go(n.key)}
                >
                  <n.icon size={18} />
                  {n.name}
                  <small lang="en" aria-hidden="true">{n.en}</small>
                </button>
              ))}
          </nav>
          <div className="account-menu" ref={accountMenu}>
            <button
              className="member"
              onClick={() => setProfile(!profile)}
              aria-expanded={profile}
            >
              <span className="avatar" aria-hidden="true">{Array.from(user.name)[0]}</span>
              <span className="member-info">
                <b>{user.name}</b>
                <small>{profileRoleLabel(user)} · {user.username}</small>
              </span>
              <ChevronUp size={16} />
            </button>
            {profile && (
              <div className="menu-pop">
                {usesTyai() && (
                  <>
                    <button onClick={() => window.location.assign("/")}>
                      <LayoutDashboard size={15} />
                      TYAI 工作台
                    </button>
                    <button onClick={() => open("导出 Excel", <ExportDialog filters={filters} />)}>
                      <Download size={15} />
                      导出 Excel
                    </button>
                  </>
                )}
                {user.role === "admin" && (
                  <button onClick={() => go(adminImportsRoute)}>
                    <FolderInput size={15} />
                    管理后台
                  </button>
                )}
                <button onClick={() => usesTyai() ? window.location.assign("/account") : open("修改自己的密码", <PasswordEditor />)}>
                  <KeyRound size={15} />
                  {usesTyai() ? "个人账号" : "修改密码"}
                </button>
                <button onClick={logout}>
                  <LogOut size={15} />
                  退出登录
                </button>
              </div>
            )}
          </div>
        </aside>
        <div className="shell-body" inert={menu}>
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
                <nav aria-label="服务类型" className="segmented">
                  {[["services","申请服务"],["teaching","授课服务"],["crm-orders","CRM 签约订单"]]
                    .filter(([p]) => p !== "crm-orders" || canViewCrmOrders).map(([p,label]) =>
                    <button key={p} className={p===page ? "selected" : ""} aria-current={p===page ? "page" : undefined} onClick={()=>go(p)}>{label}</button>)}
                </nav>
                <GlobalStudentSearch />
              </div>
            )}
            {!loaded ? (
              <Empty title="正在读取服务资料" />
            ) : page === "services" ? (
              <Workbench filters={filters} setFilters={next => {
                serviceListScrollRef.current = { top: 0, left: 0 };
                setRestoreServiceScroll(false);
                setFilters(next);
              }} scrollPositionRef={serviceListScrollRef} restoringScroll={restoreServiceScroll} />
            ) : page === "teaching" ? (
              <TeachingWorkbench />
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
            ) : page === "statistics" ? (
              <Suspense fallback={<Empty title="正在打开数据统计" />}>
                <StatisticsPage route={route} />
              </Suspense>
            ) : page === "rewards" ? (
              <Suspense fallback={<Empty title="正在打开奖励结算" />}>
                <RewardsPage />
              </Suspense>
            ) : adminImports ? (
              <Suspense fallback={<Empty title="正在打开管理后台" />}>
                <ImportPage />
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
