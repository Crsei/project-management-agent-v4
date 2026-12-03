import { useState, type FormEvent, type ReactNode } from "react";
import { DovspaceBrandLink, DovspaceLoading, DovspaceMark, DovspaceWordmark } from "@pm/ui/radix/dovspace-brand";
import { Button } from "@pm/ui/radix/button";
import { Input } from "@pm/ui/radix/input";
import { useAgentText } from "../features/agent/src/i18n";
import { pmErrorMessage, usePmService } from "./pm-client";

export function PmAuthPageShell({ children, toolbar, split = true }: { children: ReactNode; toolbar?: ReactNode; split?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex min-h-14 items-center justify-between gap-4 border-b bg-surface px-5 py-2">
        <DovspaceBrandLink />
        {toolbar}
      </header>
      <main className={`mx-auto flex w-full flex-1 items-center justify-center p-6 ${split ? "max-w-5xl" : "max-w-xl"}`}>
        {split ? (
          <div className="grid w-full gap-10 md:grid-cols-[1fr_1fr]">
            <aside className="hidden flex-col justify-center gap-4 md:flex" aria-label="Agent">
              <div className="flex items-center gap-3 text-2xl font-semibold"><DovspaceMark size={28} decorative /><DovspaceWordmark height={24} /></div>
              <p className="max-w-sm text-sm leading-6 text-muted-foreground">Agent 执行、会话与运行证据独立于 PM 业务页面；PM 账号与工作区授权仍由同一服务端核对。</p>
            </aside>
            <div className="w-full">{children}</div>
          </div>
        ) : children}
      </main>
    </div>
  );
}

export function PmLoginPage({ titleAs = "h1" }: { titleAs?: "h1" | "h2" } = {}) {
  const t = useAgentText();
  const service = usePmService();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (service.actor) return null;
  const Title = titleAs;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await service.login(email, password);
      setPassword("");
    } catch (cause) {
      setError(pmErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  if (service.loading) return <DovspaceLoading message={t("正在核对 PM 会话…", "Checking the PM session…")} />;
  return (
    <section className="mx-auto flex w-full max-w-md flex-col gap-4" aria-labelledby="agent-pm-login-title">
      <Title id="agent-pm-login-title" className="text-xl font-semibold">{t("登录 PM 以继续", "Sign in to PM to continue")}</Title>
      <p className="text-sm text-muted-foreground">
        {t("Agent 应用使用同源 PM 会话；登录只建立 PM 身份，不把密码写入 Agent 数据或本地存储。", "Agent Web uses the same-origin PM session; signing in establishes PM identity only and never writes the password to Agent data or local storage.")}
      </p>
      <form className="flex flex-col gap-3" onSubmit={event => void submit(event)}>
        <label className="flex flex-col gap-1 text-sm" htmlFor="agent-pm-email">{t("邮箱", "Email")}
          <Input id="agent-pm-email" type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} disabled={busy} required />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="agent-pm-password">{t("密码", "Password")}
          <Input id="agent-pm-password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} disabled={busy} required />
        </label>
        <Button type="submit" disabled={busy || !email || !password}>{busy ? t("正在登录…", "Signing in…") : t("登录 PM", "Sign in to PM")}</Button>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {service.error && <p role="alert" className="text-sm text-destructive">{service.error.message}</p>}
      <a href="/pm" className="text-sm text-primary underline">{t("前往 PM 登录或选择工作区", "Open PM sign-in or workspace selection")}</a>
    </section>
  );
}
