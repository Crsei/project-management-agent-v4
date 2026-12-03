/**
 * PM identity and login adapter for Agent Web. The PM session cookie stays
 * HttpOnly and same-origin; this layer only reads `/api/v1/auth/*` responses.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Actor } from "@contracts";
import { pmApiUrl } from "./api-base";

export type { Actor };

export type PmService = {
  actor: Actor | null;
  actorEpoch: number;
  loading: boolean;
  error: Error | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const Context = createContext<PmService | null>(null);

async function pmJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(pmApiUrl(path), {
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const nested = body?.error as { message?: unknown; code?: unknown } | undefined;
    const message = typeof nested?.message === "string" ? nested.message : typeof body?.message === "string" ? body.message : `PM request failed (${response.status})`;
    throw Object.assign(new Error(message), { status: response.status, code: nested?.code });
  }
  return body as T;
}

export function PmServiceProvider({ children }: { children: ReactNode }) {
  const [actor, setActor] = useState<Actor | null>(null);
  const [actorEpoch, setActorEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const sequence = useRef(0);

  const applyActor = useCallback((next: Actor | null) => {
    setActor(previous => {
      if (previous?.id !== next?.id) setActorEpoch(epoch => epoch + 1);
      return next;
    });
  }, []);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const result = await pmJson<{ actor: Actor }>("/api/v1/auth/me");
      if (current === sequence.current) applyActor(result.actor);
    } catch (cause) {
      if (current !== sequence.current) return;
      const status = cause && typeof cause === "object" && "status" in cause && typeof cause.status === "number" ? cause.status : undefined;
      if (status === 401) applyActor(null);
      else setError(cause instanceof Error ? cause : new Error(String(cause)));
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [applyActor]);

  const login = useCallback(async (email: string, password: string) => {
    const result = await pmJson<{ actor: Actor }>("/api/v1/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
    applyActor(result.actor);
    setError(null);
  }, [applyActor]);

  const logout = useCallback(async () => {
    await pmJson<{ loggedOut: true }>("/api/v1/auth/logout", { method: "POST", body: "{}" });
    applyActor(null);
    setError(null);
  }, [applyActor]);

  useEffect(() => { void refresh(); }, [refresh]);

  return <Context.Provider value={{ actor, actorEpoch, loading, error, login, logout, refresh }}>{children}</Context.Provider>;
}

export function usePmService(): PmService {
  const context = useContext(Context);
  if (!context) throw new Error("PmServiceProvider is missing");
  return context;
}

export function pmErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
