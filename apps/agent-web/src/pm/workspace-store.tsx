import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { I18nProvider } from "@pm/ui/lib/i18n-provider";

export type AgentLocale = "zh-CN" | "en";
export type AgentTheme = "light" | "dark" | "system";
export type AgentMotion = "system" | "reduce";
export type AgentSidebarDensity = "comfortable" | "compact";
export type AgentPreferenceStorage = "available" | "unavailable" | "recovered";

type WorkspaceState = {
  locale: AgentLocale;
  theme: AgentTheme;
  motion: AgentMotion;
  sidebarDensity: AgentSidebarDensity;
  preferenceStorage: AgentPreferenceStorage;
  productWorkspaceId: string | null;
  setLocale: (locale: AgentLocale) => void;
  setTheme: (theme: AgentTheme) => void;
  setPreferences: (patch: Partial<Pick<WorkspaceState, "locale" | "theme" | "motion" | "sidebarDensity">>) => void;
  selectProduct: (workspaceId: string | null) => void;
};

const STORAGE_KEY = "pm.display-preferences.v1";
const listeners = new Set<() => void>();
const allowedLocales: readonly AgentLocale[] = ["zh-CN", "en"];
const allowedThemes: readonly AgentTheme[] = ["light", "dark", "system"];
const allowedMotions: readonly AgentMotion[] = ["system", "reduce"];
const allowedDensities: readonly AgentSidebarDensity[] = ["comfortable", "compact"];

function readStored(): Record<string, unknown> {
  if (typeof window === "undefined") return {};
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function loadStored(): { values: Record<string, unknown>; storage: AgentPreferenceStorage } {
  if (typeof window === "undefined") return { values: {}, storage: "unavailable" };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { values: {}, storage: "available" };
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) return { values: value as Record<string, unknown>, storage: "available" };
    return { values: {}, storage: "recovered" };
  } catch {
    return { values: {}, storage: "unavailable" };
  }
}

const initial = loadStored();
const stored = initial.values;
let state: WorkspaceState = {
  locale: allowedLocales.includes(stored.locale as AgentLocale) ? stored.locale as AgentLocale : "zh-CN",
  theme: allowedThemes.includes(stored.theme as AgentTheme) ? stored.theme as AgentTheme : "system",
  motion: allowedMotions.includes(stored.motion as AgentMotion) ? stored.motion as AgentMotion : "system",
  sidebarDensity: allowedDensities.includes(stored.sidebarDensity as AgentSidebarDensity) ? stored.sidebarDensity as AgentSidebarDensity : "comfortable",
  preferenceStorage: initial.storage,
  productWorkspaceId: typeof stored.productWorkspaceId === "string" ? stored.productWorkspaceId : null,
  setLocale: locale => patch({ locale }),
  setTheme: theme => patch({ theme }),
  setPreferences: next => patch(next),
  selectProduct: workspaceId => patch({ productWorkspaceId: workspaceId }),
};

function persist() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...readStored(), locale: state.locale, theme: state.theme, motion: state.motion,
      sidebarDensity: state.sidebarDensity, productWorkspaceId: state.productWorkspaceId,
    }));
  } catch {
    // Preferences remain in memory when the browser blocks storage.
  }
}

function patch(next: Partial<Pick<WorkspaceState, "locale" | "theme" | "motion" | "sidebarDensity" | "productWorkspaceId">>) {
  state = { ...state, ...next };
  persist();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useWorkspaceStore<T>(selector: (state: WorkspaceState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

export function AgentPreferences({ children }: { children: ReactNode }) {
  const locale = useWorkspaceStore(state => state.locale);
  const theme = useWorkspaceStore(state => state.theme);
  const motion = useWorkspaceStore(state => state.motion);
  const sidebarDensity = useWorkspaceStore(state => state.sidebarDensity);
  const setLocale = useWorkspaceStore(state => state.setLocale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useEffect(() => {
    const root = document.documentElement;
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      const resolved = theme === "system" ? dark.matches ? "dark" : "light" : theme;
      root.classList.toggle("dark", resolved === "dark");
      root.style.colorScheme = resolved;
      root.dataset.pmMotion = motion === "reduce" || reduce.matches ? "reduce" : "full";
      root.dataset.pmSidebarDensity = sidebarDensity;
    };
    apply();
    dark.addEventListener("change", apply);
    reduce.addEventListener("change", apply);
    return () => { dark.removeEventListener("change", apply); reduce.removeEventListener("change", apply); };
  }, [theme, motion, sidebarDensity]);
  return <I18nProvider locale={locale} onLocaleChange={setLocale}>{children}</I18nProvider>;
}
