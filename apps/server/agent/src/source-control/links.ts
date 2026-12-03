import {
  pullRequestRefSchema,
  threadPullRequestLinkSchema,
  type PullRequestRef,
  type ThreadPullRequestLink,
} from '@agent-workspace/contracts/source-control';
import { DurableError } from '../durable/errors.ts';
import { deleteRecord, listRecords, readRecord, writeRecord } from '../durable/store.ts';

/** Thread-to-PR links are user intent, never a permission grant. */
export const sourceControlLinksNamespace = 'source-control:links-v1';

const PULL_REQUEST_URL = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)$/u;
const THREAD_ID_MAX = 256;

export type ParsedPullRequestUrl = {
  owner: string;
  repo: string;
  number: number;
  url: string;
};

export type ThreadPullRequestLinkSource = 'manual' | 'created';

function invalidUrl(): DurableError {
  // Never echo the submitted URL: it can carry credentials, query data or fragments.
  return new DurableError(400, 'invalid_pull_request_url', '请提供 https://github.com/<owner>/<repo>/pull/<number> 形式的无凭据 PR 地址。');
}

/**
 * Strict GitHub pull-request URL identity: HTTPS only, exactly four path segments,
 * no credentials, query, fragment or trailing path content.
 */
export function parsePullRequestUrl(input: string): ParsedPullRequestUrl {
  if (typeof input !== 'string' || input.length === 0 || input.length > 2048) throw invalidUrl();
  if (input.includes('@') || input.includes('?') || input.includes('#')) throw invalidUrl();
  const match = PULL_REQUEST_URL.exec(input);
  if (!match) throw invalidUrl();
  const owner = match[1]!;
  const repo = match[2]!;
  const number = Number(match[3]!);
  if (repo === '.' || repo === '..' || !Number.isSafeInteger(number) || number <= 0) throw invalidUrl();
  return { owner, repo, number, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}

/** Case-insensitive repository identity keeps one durable row per thread and PR. */
export function threadPullRequestLinkKey(threadId: string, ref: Pick<PullRequestRef, 'owner' | 'repo' | 'number'>): string {
  return `${threadId}:${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}#${ref.number}`;
}

function requireThreadId(threadId: string): string {
  if (typeof threadId !== 'string' || threadId.length === 0 || threadId.length > THREAD_ID_MAX)
    throw new DurableError(400, 'invalid_thread_id', '请提供有效 Session。');
  return threadId;
}

function normalizedRef(input: { owner: string; repo: string; number: number }): PullRequestRef {
  const parsed = pullRequestRefSchema.safeParse(input);
  if (!parsed.success) throw new DurableError(400, 'invalid_pull_request_ref', 'PR 标识无效。');
  return parsed.data;
}

/** Newest link first; malformed durable rows are ignored rather than trusted. */
export function listThreadPullRequestLinks(threadId: string): ThreadPullRequestLink[] {
  const id = requireThreadId(threadId);
  const links: ThreadPullRequestLink[] = [];
  for (const record of listRecords<unknown>(sourceControlLinksNamespace)) {
    const parsed = threadPullRequestLinkSchema.safeParse(record);
    if (parsed.success && parsed.data.threadId === id) links.push(parsed.data);
  }
  return links.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

/** Idempotent manual link; the URL is the identity and the caller owns the thread. */
export function addThreadPullRequestLink(input: {
  threadId: string;
  url: string;
  source?: ThreadPullRequestLinkSource;
}): ThreadPullRequestLink[] {
  const threadId = requireThreadId(input.threadId);
  const parsedUrl = parsePullRequestUrl(input.url);
  const ref = normalizedRef({ owner: parsedUrl.owner, repo: parsedUrl.repo, number: parsedUrl.number });
  const key = threadPullRequestLinkKey(threadId, ref);
  const stored = readRecord<unknown>(sourceControlLinksNamespace, key);
  if (stored !== null) {
    const existing = threadPullRequestLinkSchema.safeParse(stored);
    if (!existing.success ||
      existing.data.threadId !== threadId ||
      existing.data.number !== ref.number ||
      existing.data.repository.owner.toLowerCase() !== ref.owner.toLowerCase() ||
      existing.data.repository.name.toLowerCase() !== ref.repo.toLowerCase()) {
      throw new DurableError(409, 'link_identity_conflict', '该 PR 链接记录与 Session 身份不一致；未覆盖既有记录。');
    }
    return listThreadPullRequestLinks(threadId);
  }
  const link: ThreadPullRequestLink = {
    threadId,
    repository: { owner: ref.owner, name: ref.repo },
    number: ref.number,
    url: parsedUrl.url,
    source: input.source ?? 'manual',
    createdAt: new Date().toISOString(),
  };
  writeRecord(sourceControlLinksNamespace, key, threadPullRequestLinkSchema.parse(link));
  return listThreadPullRequestLinks(threadId);
}

export function removeThreadPullRequestLink(
  threadId: string,
  ref: Pick<PullRequestRef, 'owner' | 'repo' | 'number'>,
): ThreadPullRequestLink[] {
  const id = requireThreadId(threadId);
  const normalized = normalizedRef({ owner: ref.owner, repo: ref.repo, number: ref.number });
  deleteRecord(sourceControlLinksNamespace, threadPullRequestLinkKey(id, normalized));
  return listThreadPullRequestLinks(id);
}
