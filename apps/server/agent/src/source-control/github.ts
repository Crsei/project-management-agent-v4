import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DurableError } from '../durable/errors.ts';

const execFileAsync = promisify(execFile);
const API = 'https://api.github.com';
const USER_AGENT = 'dovspace-agent-source-control';
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_PAGES = 10;

type JsonObject = Record<string, unknown>;

export class GitHubApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAt: number | null;
  constructor(status: number, code: string, message: string, retryAt: number | null = null) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.code = code;
    this.retryAt = retryAt;
  }
}

function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new GitHubApiError(502, 'github_invalid', 'GitHub 返回了无效的数据结构。');
  return value as JsonObject;
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function requiredString(value: unknown, label: string): string {
  const result = string(value);
  if (!result) throw new GitHubApiError(502, 'github_invalid', `GitHub 响应缺少 ${label}。`);
  return result;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Only server-held credentials are used; browser credentials are never forwarded. */
export async function githubToken(): Promise<string> {
  const configured = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (configured) return configured;
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'token', '--hostname', 'github.com'], {
      timeout: 10_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    });
    const token = stdout.trim();
    if (token) return token;
  } catch {
    // Auth helpers can print credential material; never forward stderr.
  }
  throw new DurableError(503, 'github_unauthenticated', 'GitHub 未认证：请在服务端配置 GH_TOKEN/GITHUB_TOKEN 或运行 gh auth login。');
}

export class GitHubClient {
  private cooldownUntil = 0;
  private identity: { token: string; login: string } | null = null;
  private tokenValue: string | null = null;

  private async token(): Promise<string> {
    if (this.tokenValue === null) this.tokenValue = await githubToken();
    return this.tokenValue;
  }

  async request<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ value: T; next: boolean; status: number }> {
    if (!path.startsWith('/')) throw new GitHubApiError(400, 'github_path', 'GitHub API 路径必须相对于 api.github.com。');
    if (this.cooldownUntil > Date.now()) {
      throw new GitHubApiError(429, 'github_rate_limited', 'GitHub 请求处于限流等待期。', this.cooldownUntil);
    }
    const token = await this.token();
    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': USER_AGENT,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new GitHubApiError(503, 'github_unreachable', 'GitHub 网络读取失败；未推进任何本地状态。', Date.now() + 60_000);
    }
    const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
    const retryAfter = response.headers.get('retry-after');
    const retryAt = retryAfter
      ? /^\d+$/u.test(retryAfter) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter)
      : Number.NaN;
    const limited = response.status === 429 ||
      (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || retryAfter !== null));
    if (limited || response.headers.get('x-ratelimit-remaining') === '0') {
      this.cooldownUntil = Math.max(
        Date.now() + 60_000,
        Number.isFinite(reset) ? reset : 0,
        Number.isFinite(retryAt) ? retryAt : 0,
      );
    }
    if (response.status === 401) {
      this.identity = null;
      this.tokenValue = null;
      throw new GitHubApiError(401, 'github_unauthenticated', 'GitHub 拒绝了当前凭据；请重新认证。', this.cooldownUntil || null);
    }
    if (!response.ok) {
      throw new GitHubApiError(
        response.status,
        limited ? 'github_rate_limited' : 'github_request_failed',
        limited ? 'GitHub 已限流；请稍后刷新。' : `GitHub 请求失败（HTTP ${response.status}）；未保存不完整结果。`,
        Math.max(this.cooldownUntil, Date.now() + 30_000),
      );
    }
    let value: unknown;
    try {
      value = response.status === 204 ? null : await response.json();
    } catch {
      throw new GitHubApiError(502, 'github_invalid', 'GitHub 返回了无效 JSON。');
    }
    return { value: value as T, next: /rel="next"/u.test(response.headers.get('link') ?? ''), status: response.status };
  }

  async viewer(): Promise<string> {
    const token = await this.token();
    if (this.identity?.token === token) return this.identity.login;
    const { value } = await this.request('/user');
    const login = requiredString(object(value).login, '登录用户');
    this.identity = { token, login };
    return login;
  }

  /**
   * Bounded pagination for snapshot reads that may safely report truncation instead
   * of failing the whole observation.
   */
  async listPagesBounded<T = unknown>(path: string, field?: string, maxPages = MAX_PAGES): Promise<{ rows: T[]; truncated: boolean }> {
    const rows: T[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const separator = path.includes('?') ? '&' : '?';
      const { value, next } = await this.request(`${path}${separator}per_page=100&page=${page}`);
      const collection = field ? object(value)[field] : value;
      if (!Array.isArray(collection)) throw new GitHubApiError(502, 'github_invalid', 'GitHub 返回了无效列表。');
      rows.push(...collection as T[]);
      if (!next) return { rows, truncated: false };
    }
    return { rows, truncated: true };
  }

  async listPages<T = unknown>(path: string, field?: string, maxPages = MAX_PAGES): Promise<T[]> {
    const { rows, truncated } = await this.listPagesBounded<T>(path, field, maxPages);
    if (truncated) throw new GitHubApiError(502, 'github_incomplete', 'GitHub 列表超过安全读取上限；未保存不完整快照。');
    return rows;
  }

  async findOpenPullRequest(input: { owner: string; repo: string; head: string; base: string }): Promise<{ number: number; url: string } | null> {
    const query = new URLSearchParams({ state: 'open', head: `${input.owner}:${input.head}`, base: input.base, per_page: '100' });
    const { value } = await this.request(`/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls?${query.toString()}`);
    if (!Array.isArray(value)) throw new GitHubApiError(502, 'github_invalid', 'GitHub 返回了无效 PR 列表。');
    const matches = value.map(object).filter(pr =>
      numberValue(pr.number) !== null && string(object(pr.head).ref) === input.head && string(object(pr.base).ref) === input.base);
    if (matches.length > 1) throw new DurableError(409, 'pr_conflict', '无法唯一核对当前分支的打开 PR；请人工核对。');
    if (matches.length === 0) return null;
    const pr = matches[0]!;
    const number = numberValue(pr.number)!;
    const url = requiredString(pr.html_url, 'PR URL');
    return { number, url };
  }

  async createPullRequest(input: {
    owner: string; repo: string; head: string; base: string; title: string; body: string; draft: boolean;
  }): Promise<{ number: number; url: string }> {
    const { value } = await this.request(`/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`, {
      method: 'POST',
      body: { title: input.title, head: input.head, base: input.base, body: input.body, draft: input.draft },
    });
    const pr = object(value);
    const number = numberValue(pr.number);
    if (!number) throw new GitHubApiError(502, 'github_invalid', 'GitHub 未返回有效 PR 编号。');
    if (typeof pr.draft !== 'boolean') throw new GitHubApiError(502, 'github_invalid', 'GitHub 未返回 PR 草稿状态。');
    const url = requiredString(pr.html_url, 'PR URL');
    return { number, url };
  }

  async graphql<T = unknown>(query: string, variables: Record<string, unknown>): Promise<T> {
    const { value } = await this.request('/graphql', { method: 'POST', body: { query, variables } });
    const body = object(value);
    if (Array.isArray(body.errors) && body.errors.length > 0)
      throw new GitHubApiError(422, 'github_graphql_rejected', 'GitHub 拒绝了该 PR 写操作；请刷新后核对权限与状态。');
    return (body.data ?? null) as T;
  }

  async pullRequestHead(input: { owner: string; repo: string; number: number }): Promise<string | null> {
    const { value } = await this.request(`/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.number}`);
    const head = object(object(value).head);
    return string(head.sha) || null;
  }
}

export const githubClient = new GitHubClient();

export function githubFailure(error: unknown): DurableError {
  if (error instanceof DurableError) return error;
  if (error instanceof GitHubApiError) {
    const status = error.status === 401 ? 401 : error.status === 429 ? 429 : error.status === 404 ? 404 : 503;
    return new DurableError(status as 401 | 404 | 429 | 503, error.code, error.message);
  }
  return new DurableError(503, 'github_unavailable', 'GitHub 暂不可用；未保存不完整结果。');
}

export function objectValue(value: unknown): JsonObject {
  return object(value);
}

export function textValue(value: unknown): string {
  return string(value);
}
