import { Component, Suspense, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, NavLink, Outlet, useBeforeUnload, useBlocker, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ChartNoAxesCombined, ChevronDown, ChevronRight, Columns3, Database, FolderOpen, HardDrive, History, Info, Keyboard, Loader2, MessageSquare, Moon, Palette, Plug, RefreshCw, Search, Server, Settings2, ShieldAlert, Stethoscope, Sun, X } from "lucide-react";
import { Button } from "@pm/ui/base/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@pm/ui/base/dialog";
import { useTheme } from "@agent/hooks/use-theme";
import { useChatAppearance } from "./browser-preferences";
import { CAPABILITY_SETTINGS_VISIBLE } from "./capability-settings-visibility";
import { useAgentText } from "../i18n";
import { agentText } from "../i18n-text.ts";
import { onboardingReturnTo } from "@/lib/onboarding-navigation";
import { safeRunBoardReturn } from "../pm/run-board-navigation";
import { SETTINGS_SEARCH_PAGES, searchSettings, settingsSearchPath, type SettingsSearchEntry } from "./settings-search";
import pmTheme from "@/views/dashboards-views.module.css";
import "../../styles/pm-chat.css";
import "./settings.css";

export type SettingsGuardState = "clean" | "dirty" | "busy";
export type SettingsScope = "service" | "browser" | "workspace" | "session";

type GuardContextValue = (id: symbol, state: SettingsGuardState) => void;
const SettingsGuardContext = createContext<GuardContextValue | null>(null);

/** Each caller owns one registration; independent forms cannot clear each other's drafts. */
export function useSettingsGuard() {
  const register = useContext(SettingsGuardContext);
  if (!register) throw new Error("useSettingsGuard requires SettingsLayout.");
  const [id] = useState(() => Symbol("settings-draft"));
  const mounted = useRef(true);
  const setGuard = useCallback((state: SettingsGuardState) => { if (mounted.current) register(id, state); }, [id, register]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      register(id, "clean");
    };
  }, [id, register]);
  return useMemo(() => ({ setGuard }), [setGuard]);
}

const scopeLabels: Record<SettingsScope, [string, string]> = {
  service: ["本机 Agent 服务", "Local Agent service"],
  browser: ["此浏览器", "This browser"],
  workspace: ["工作区 / 项目", "Workspace / project"],
  session: ["当前会话", "Current session"],
};

export function SettingsSection({ title, scope, children }: {
  title: string;
  scope?: SettingsScope;
  children: ReactNode;
}) {
  const headingId = useId();
  const t = useAgentText();
  return <section className="settings-section" aria-labelledby={headingId}>
    <div className="settings-section-heading">
      <h2 id={headingId}>{title}</h2>
      {scope && <span className="settings-scope-badge">{t(scopeLabels[scope][0], scopeLabels[scope][1])}</span>}
    </div>
    <div className="settings-section-body">{children}</div>
  </section>;
}

export function SettingsNotice({ kind, children, onRetry }: {
  kind: "loading" | "error" | "info" | "success";
  children: ReactNode;
  onRetry?: () => void;
}) {
  const t = useAgentText();
  const Icon = kind === "loading" ? Loader2 : kind === "error" ? ShieldAlert : Info;
  return <div className="settings-notice" data-kind={kind} role={kind === "error" ? "alert" : kind === "info" ? "note" : "status"}>
    <Icon aria-hidden="true" className={kind === "loading" ? "animate-spin" : undefined} />
    <div>{children}</div>
    {onRetry && <Button variant="outline" size="sm" onClick={onRetry}><RefreshCw aria-hidden="true" />{t("重试读取", "Retry read")}</Button>}
  </div>;
}

const pages = [
  { id: "general", title: ["通用", "General"], icon: Settings2, group: "偏好设置" },
  { id: "keybindings", title: ["快捷键", "Keybindings"], icon: Keyboard, group: "偏好设置" },
  { id: "providers", title: ["提供商", "Providers"], icon: Plug, group: "偏好设置" },
  { id: "mcp-servers", title: ["MCP", "MCP"], icon: Server, group: "自定义" },
  { id: "skills", title: ["Skills", "Skills"], icon: FolderOpen, group: "自定义" },
  { id: "usage", title: ["用量", "Usage"], icon: ChartNoAxesCombined, group: "偏好设置" },
  { id: "usage/config", title: ["用量与价格", "Usage"], icon: Database, group: "偏好设置" },
  { id: "appearance", title: ["外观", "Appearance"], icon: Palette, group: "偏好设置" },
  { id: "diagnostics", title: ["诊断", "Diagnostics"], icon: Stethoscope, group: "偏好设置" },
  { id: "storage", title: ["存储", "Storage"], icon: HardDrive, group: "偏好设置" },
  { id: "history", title: ["历史与归档", "History"], icon: History, group: "会话与上下文" },
] as const;
const groups = [
  ["偏好设置", "Preferences"],
  ["自定义", "Customize"],
  ["会话与上下文", "Sessions & context"],
] as const;
const navigationPages = pages.filter((item) => CAPABILITY_SETTINGS_VISIBLE || (item.id !== "mcp-servers" && item.id !== "skills"));
const navigationGroups = groups.filter((group) => navigationPages.some((item) => item.group === group[0] && !item.id.includes("/")));

function workspaceReturnTo(state: unknown, search: string): string {
  const candidate = state && typeof state === "object" && "settingsReturnTo" in state ? state.settingsReturnTo : undefined;
  if (typeof candidate === "string" && safeRunBoardReturn(candidate)) return candidate;
  if (typeof candidate === "string" && (candidate === "/agent/workspace" || candidate.startsWith("/agent/workspace?") || candidate.startsWith("/agent/workspace#"))) return candidate;
  const source = new URLSearchParams(search);
  const params = new URLSearchParams();
  for (const name of ["workspace", "project", "thread", "returnTo"]) {
    const value = source.get(name);
    if (value) params.set(name, value);
  }
  const query = params.toString();
  return `/agent/workspace${query ? `?${query}` : ""}`;
}

class SettingsContentBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <SettingsNotice kind="error">
      <p>{agentText("无法显示此设置页面。请重新加载。", "This settings page could not be displayed. Reload the page.")}</p>
      <Button variant="outline" size="sm" onClick={() => window.location.reload()}>{agentText("重新加载页面", "Reload page")}</Button>
    </SettingsNotice>;
    return this.props.children;
  }
}

export function SettingsNotFound() {
  const t = useAgentText();
  return <SettingsNotice kind="error"><p>{t("404 · 此设置页面不存在。", "404 · This settings page does not exist.")}</p><Link to="/agent/settings/general">{t("前往通用设置", "Go to general settings")}</Link></SettingsNotice>;
}

export function SettingsLayout() {
  useChatAppearance();
  const t = useAgentText();
  const { theme, toggle } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [guards] = useState(() => new Map<symbol, SettingsGuardState>());
  const activeGuard = useRef<SettingsGuardState>("clean");
  const [guardState, setGuardState] = useState<SettingsGuardState>("clean");
  const heading = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const navigationId = useId();
  const mobileNavigationTrigger = useRef<HTMLButtonElement>(null);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeResult, setActiveResult] = useState(0);
  const searchResultsId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const searchResults = useRef<HTMLDivElement>(null);
  const page = pages.find((item) => location.pathname.replace(/\/+$/, "") === `/agent/settings/${item.id}`);
  const returnTo = workspaceReturnTo(location.state, location.search);
  const trimmedQuery = searchQuery.trim();
  const searching = trimmedQuery.length > 0;
  const searchMatches = useMemo(() => searchSettings(searchQuery), [searchQuery]);
  const matches = useMemo(() => CAPABILITY_SETTINGS_VISIBLE
    ? searchMatches
    : searchMatches.filter((entry) => entry.page !== "mcp-servers" && entry.page !== "skills"), [searchMatches]);
  const searchTarget = useMemo(() => {
    const state = location.state;
    if (!state || typeof state !== "object" || !("settingsSearchTarget" in state)) return undefined;
    const target = state.settingsSearchTarget;
    if (!target || typeof target !== "object" || !("key" in target)) return undefined;
    return typeof target.key === "string" && target.key ? target.key : undefined;
  }, [location.state]);
  const returningToBoard = safeRunBoardReturn(returnTo) !== null;
  const setupReturnTo = onboardingReturnTo(location.search);
  const navigationState = useMemo(() => ({ settingsReturnTo: returnTo }), [returnTo]);
  const resultIndex = matches.length ? Math.min(activeResult, matches.length - 1) : -1;
  const openSearchResult = useCallback((entry: SettingsSearchEntry) => {
    const currentState = location.state && typeof location.state === "object" && !Array.isArray(location.state)
      ? location.state
      : {};
    setMobileNavigationOpen(false);
    setSearchQuery("");
    setActiveResult(0);
    navigate({ pathname: settingsSearchPath(entry.page), search: location.search }, {
      state: {
        ...currentState,
        settingsReturnTo: returnTo,
        settingsSearchTarget: entry.anchor ? { key: entry.anchor, nonce: Date.now() } : undefined,
      },
    });
  }, [location.search, location.state, navigate, returnTo]);
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (matches.length) setActiveResult((index) => (Math.min(index, matches.length - 1) + 1) % matches.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length) setActiveResult((index) => (Math.min(index, matches.length - 1) - 1 + matches.length) % matches.length);
      return;
    }
    if (event.key === "Enter") {
      if (resultIndex < 0) return;
      event.preventDefault();
      openSearchResult(matches[resultIndex]);
      return;
    }
    if (event.key === "Escape" && searchQuery) {
      event.preventDefault();
      event.stopPropagation();
      setSearchQuery("");
      setActiveResult(0);
    }
  };
  useEffect(() => { setActiveResult(0); }, [searchQuery]);
  useEffect(() => {
    const focusSearch = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const find = event.key.toLowerCase() === "f" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!find && !slash) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'))) return;
      event.preventDefault();
      searchInput.current?.focus();
      searchInput.current?.select();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);
  useEffect(() => {
    if (!searching) return;
    searchResults.current?.querySelector<HTMLElement>(`[data-search-index="${resultIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [resultIndex, searching]);
  useEffect(() => {
    if (!searchTarget) return;
    const host = main.current;
    if (!host) return;
    const reducedMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let attempts = 0;
    let highlighted: HTMLElement | undefined;
    let clearHighlight = 0;
    const reachTarget = () => {
      const element = host.querySelector<HTMLElement>(`[data-setting-key=${JSON.stringify(searchTarget)}]`);
      if (!element) {
        if (++attempts < 300) frame = requestAnimationFrame(reachTarget);
        return;
      }
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
      element.classList.add("settings-search-target");
      highlighted = element;
      clearHighlight = window.setTimeout(() => element.classList.remove("settings-search-target"), 2400);
    };
    frame = requestAnimationFrame(reachTarget);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(clearHighlight);
      highlighted?.classList.remove("settings-search-target");
    };
  }, [location.key, searchTarget]);
  const registerGuard = useCallback<GuardContextValue>((id, state) => {
    if (state === "clean") guards.delete(id);
    else guards.set(id, state);
    let next: SettingsGuardState = "clean";
    for (const value of guards.values()) {
      if (value === "busy") { next = "busy"; break; }
      next = "dirty";
    }
    if (activeGuard.current !== next) {
      activeGuard.current = next;
      setGuardState(next);
    }
  }, [guards]);
  const shouldBlock = useCallback(({ currentLocation, nextLocation }: {
    currentLocation: { pathname: string; search: string; hash: string };
    nextLocation: { pathname: string; search: string; hash: string };
  }) => activeGuard.current !== "clean" && (
    currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search || currentLocation.hash !== nextLocation.hash
  ), []);
  const blocker = useBlocker(shouldBlock);
  useBeforeUnload(useCallback((event: BeforeUnloadEvent) => {
    if (activeGuard.current === "clean") return;
    event.preventDefault();
    event.returnValue = "";
  }, []), { capture: true });

  const pageTitle = page ? t(page.title[0], page.title[1]) : t("页面不存在", "Page not found");
  const fullBleed = page?.id === "usage";
  const extensionPage = page?.id === "mcp-servers" || page?.id === "skills";


  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [location.pathname]);
  useEffect(() => {
    const previousTitle = document.title;
    document.title = `${pageTitle} · ${t("Agent 设置", "Agent settings")}`;
    heading.current?.focus({ preventScroll: true });
    if (window.matchMedia("(max-width: 767px)").matches) {
      navigation.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    return () => { document.title = previousTitle; };
  }, [location.pathname, pageTitle, t]);

  return <SettingsGuardContext.Provider value={registerGuard}>
    <div className={`settings-shell ${pmTheme.page}`} data-extensions-page={extensionPage || undefined}>
      <a className="settings-skip-link" href="#settings-content">{t("跳至设置内容", "Skip to settings")}</a>
      <aside className="settings-sidebar" aria-label={t("Agent 设置", "Agent settings")} onKeyDown={event => { if (event.key === "Escape" && mobileNavigationOpen) { event.preventDefault(); event.stopPropagation(); setMobileNavigationOpen(false); mobileNavigationTrigger.current?.focus(); } }}>
        <div className="settings-titlebar desktop-titlebar desktop-titlebar-traffic-lights">
          <Link to={returnTo} className="settings-product">{returningToBoard ? <Columns3 aria-hidden="true" /> : <MessageSquare aria-hidden="true" />}<span>{returningToBoard ? t("运行面板", "Run board") : "Agent Chat"}</span></Link>
        </div>
        <p className="settings-nav-caption">{t("设置", "Settings")}</p>
        <div className="settings-search" role="search">
          <Search aria-hidden="true" />
          <input ref={searchInput} type="search" value={searchQuery} aria-label={t("搜索设置", "Search settings")} placeholder={t("搜索设置…", "Search settings…")} aria-controls={searchResultsId} aria-expanded={searching} aria-autocomplete="list" aria-activedescendant={resultIndex >= 0 ? `${searchResultsId}-option-${resultIndex}` : undefined} autoComplete="off" spellCheck={false} onChange={(event) => setSearchQuery(event.target.value)} onKeyDown={onSearchKeyDown} />
          {searchQuery && <button type="button" className="settings-search-clear" aria-label={t("清除搜索", "Clear search")} onClick={() => { setSearchQuery(""); setActiveResult(0); searchInput.current?.focus(); }}><X aria-hidden="true" /></button>}
        </div>
        {searching && <div id={searchResultsId} ref={searchResults} className="settings-search-results" role="listbox" aria-label={t("设置搜索结果", "Settings search results")}>
          {matches.length ? <>
            {matches.map((entry, index) => <button key={entry.id} id={`${searchResultsId}-option-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === resultIndex} data-search-index={index} className="settings-search-result" onMouseMove={() => { if (index !== resultIndex) setActiveResult(index); }} onClick={() => openSearchResult(entry)}>
              <span className="settings-search-result-title">{t(entry.title[0], entry.title[1])}</span>
              <span className="settings-search-result-page">{t(SETTINGS_SEARCH_PAGES[entry.page][0], SETTINGS_SEARCH_PAGES[entry.page][1])}</span>
            </button>)}
            <p className="settings-search-hint">{t("↑↓ 选择 · Enter 打开 · Esc 清除", "↑↓ to select · Enter to open · Esc to clear")}</p>
          </> : <p className="settings-search-empty" role="status">{t(`没有匹配“${trimmedQuery}”的设置。`, `No settings match "${trimmedQuery}".`)}</p>}
        </div>}
        {!searching && <button ref={mobileNavigationTrigger} type="button" className="settings-mobile-navigation-toggle" aria-expanded={mobileNavigationOpen} aria-controls={navigationId} onClick={() => setMobileNavigationOpen(open => !open)}><span>{t("设置页面", "Settings pages")}</span><strong>{pageTitle}</strong><ChevronDown aria-hidden="true" /></button>}
        {!searching && <nav id={navigationId} ref={navigation} className="settings-navigation" data-mobile-open={mobileNavigationOpen || undefined} aria-label={t("设置页面", "Settings pages")}>
          {navigationGroups.map((group) => <div className="settings-nav-group" key={group[0]}>
            <p>{t(group[0], group[1])}</p>
            {navigationPages.filter((item) => item.group === group[0] && !item.id.includes("/")).map((item) => <NavLink key={item.id} end={item.id !== "usage"} to={{ pathname: `/agent/settings/${item.id}`, search: location.search }} state={navigationState} onClick={() => setMobileNavigationOpen(false)}>
              <item.icon aria-hidden="true" /><span>{t(item.title[0], item.title[1])}</span>
            </NavLink>)}
          </div>)}
        </nav>}
        <div className="settings-sidebar-footer">
          {setupReturnTo && <Link to={setupReturnTo}><ArrowLeft aria-hidden="true" /><span>{t("返回首次使用引导", "Back to getting started")}</span></Link>}
          <Link to={returnTo}><ArrowLeft aria-hidden="true" /><span>{returningToBoard ? t("返回运行面板", "Back to run board") : t("返回对话", "Back to chat")}</span></Link>
          <Button size="icon-sm" variant="ghost" onClick={toggle} aria-label={theme === "dark" ? t("切换浅色主题", "Switch to light theme") : t("切换深色主题", "Switch to dark theme")}>{theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}</Button>
        </div>
      </aside>
      <main ref={main} className="settings-main" id="settings-content" tabIndex={-1}>
        {fullBleed ? <SettingsContentBoundary key={location.pathname}>
          <Suspense key={location.pathname} fallback={<p role="status" className="p-8">{t("正在加载用量…", "Loading usage…")}</p>}><Outlet /></Suspense>
        </SettingsContentBoundary> : <>
          <header className="settings-breadcrumb desktop-titlebar desktop-titlebar-reserve-controls"><span>{t("设置", "Settings")}</span><ChevronRight aria-hidden="true" /><span ref={heading} tabIndex={-1} className="settings-breadcrumb-current">{extensionPage ? t("自定义", "Customize") : pageTitle}</span>
            <span className="settings-draft-status" role="status">{guardState === "busy" ? t("操作进行中", "Working") : guardState === "dirty" ? t("有未保存的修改", "Unsaved changes") : ""}</span>
          </header>
          <div className="settings-content">
            {!extensionPage && <header className="settings-page-heading"><h1>{pageTitle}</h1></header>}
            <SettingsContentBoundary key={location.pathname}>
              <Suspense key={location.pathname} fallback={<SettingsNotice kind="loading">{t("正在加载设置页面…", "Loading settings…")}</SettingsNotice>}><Outlet /></Suspense>
            </SettingsContentBoundary>
          </div>
        </>}
      </main>
    </div>
    <Dialog open={blocker.state === "blocked"} onOpenChange={(open) => { if (!open && blocker.state === "blocked") blocker.reset(); }}>
      <DialogContent showCloseButton={false} className="settings-leave-dialog">
        <DialogHeader>
          <DialogTitle>{guardState === "busy" ? t("请等待当前操作完成", "Wait for the current operation") : guardState === "dirty" ? t("放弃未保存的修改？", "Discard unsaved changes?") : t("继续离开设置？", "Leave settings?")}</DialogTitle>
          <DialogDescription>{guardState === "busy" ? t("当前操作尚未完成，请等待结果后再离开。离开页面不会自动取消服务端操作。", "The current operation is still running. Wait for the result before leaving; leaving does not cancel server work.") : guardState === "dirty" ? t("此页面有未保存的设置。离开将放弃这些修改；留在此页可继续编辑或保存。", "This page has unsaved settings. Leaving discards them; stay to keep editing or save.") : t("当前操作已结束，可以继续前往刚才选择的页面。", "The operation finished. Continue to the selected page.")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" autoFocus onClick={() => { if (blocker.state === "blocked") blocker.reset(); }}>{t("留在此页", "Stay on this page")}</Button>
          {guardState !== "busy" && <Button onClick={() => { if (blocker.state === "blocked" && activeGuard.current !== "busy") blocker.proceed(); }}>{guardState === "dirty" ? t("放弃修改并离开", "Discard and leave") : t("继续离开", "Leave")}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </SettingsGuardContext.Provider>;
}
