# Git 与 Pull Request 接入执行计划（提案）

> 状态：阶段 1–3、PR 写操作与从 PR head 创建新 Chat worktree 已在当前工作树实现，等待构建/部署与真实 GitHub 验收。本文保留原始计划与边界，不把未验证能力写成已通过。
> 日期：2026-11-23。范围：Agent 会话级源码管理（Source Control）与 GitHub Pull Request；不是 PM 通用 GitHub 连接器。

## 1. 结论

当前项目已经有可复用的基础，不需要从零重做：

- Files/Git 已有只读状态与单文件 diff；
- Chat 已有会话级私有 worktree；
- 任务代码交付已有独立 worktree、验证、提交、推送、Draft PR、CI/评审快照；
- 自动化已有 GitHub PR watch 读取；
- PR 引用目前只保存用户提供的 URL，不读取远端元数据。

本计划建议分两层引入：

1. **会话级 Git 写操作**：stage/unstage、commit、push、create PR，严格绑定当前 Session 的服务端解析执行目录。
2. **全局 Pull Request 读取面**：列表、详情、diff、checks、commits、comments/reviews，先只读；评论、评审、合并作为后续独立阶段。

V1 只支持 GitHub.com，先不引入 GitLab/Forgejo/Azure DevOps 抽象。任务交付仍由原收据流程独占，通用 Git/PR 不得绕过交付的验证、提交、推送和 Draft PR 确认。

## 2. 当前 v4 基线

| 能力 | 当前实现 | 缺口 |
| --- | --- | --- |
| Git 状态 | `apps/server/agent/src/inspector/git.ts` 的 `GET /api/inspector/git`，返回 branch/upstream/ahead/behind/files | 无默认分支、无 per-file 行数、无 PR 徽标 |
| Git diff | `GET /api/inspector/git/diff`，单文件 staged/worktree patch | 无写操作 |
| Git 写入 | 无通用接口 | 不能 stage/commit/push |
| 会话 worktree | `apps/server/agent/src/chat-worktrees.ts` + `/api/chat/threads/:id/worktree` | 只能从本地 HEAD 创建；不能从 PR head 创建 |
| 任务交付 | `packages/application/src/task-code-delivery.ts`、`apps/server/agent/src/task-delivery/*` | 已覆盖交付型 commit/push/Draft PR；不是通用 Session Git |
| GitHub 读取 | `apps/server/agent/src/automation/github.ts` 的 PR watch | 只服务 watch，不是通用 PR 查询 |
| GitHub 认证 | `GH_TOKEN` / `GITHUB_TOKEN`，回退 `gh auth token` | 无统一能力探测与 UI |
| PR 展示 | `apps/web/.../git-panel.tsx` 只允许添加 URL 引用 | 无 PR 列表、详情、checks、diff、评审 |
| PR 持久化 | 无；URL 仅作为消息上下文 | 无 Session ↔ PR 关联记录 |

任务交付合同明确：验证、提交、推送、Draft PR 分别确认；CI、评审、PR 合并都不完成任务。新能力必须保持这些事实边界。

## 3. t3code 的实现拆解

### 3.1 服务端 Git 核心

t3code 的 Git 能力集中在 `apps/server/src/git/`：

- `GitManager.ts`：一个 Effect service，暴露 `status`、`localStatus`、`remoteStatus`、`runStackedAction`、`createWorktree`、`resolvePullRequest`、`preparePullRequestThread`、`branchPullRequest` 等。
- `vcs/GitVcsDriver.ts`：真正执行 Git 命令的底层驱动，包含 `statusDetails`、`commit`、`pushCurrentBranch`、`listRefs`、`switchRef`、`pullCurrentBranch`、`createWorktree` 等。
- `runStackedAction`：把 `commit` / `push` / `create_pr` / `commit_push` / `commit_push_pr` 组合成有阶段顺序的动作；逐阶段发出 `action_started`、`phase_started`、`hook_started`、`hook_output`、`hook_finished`、`action_finished`、`action_failed`。
- 提交阶段支持指定文件集合、显式提交信息或模型生成提交信息；commit hooks 有界流式输出。
- PR 阶段先生成标题/正文，再创建 PR，最后按 head/base 回查 PR；已有打开 PR 时返回 `opened_existing`。
- 状态分 local/remote 两级缓存；remote 查询包含上游 ahead/behind、分支 PR、默认分支差异。PR 查询按 cwd/branch 缓存，失败有单独 TTL，避免远端故障拖垮 Git 面板。
- PR checkout 不是简单 `gh pr checkout`：先确认主工作树没有已跟踪改动，再创建/复用 worktree，fetch PR head ref，处理 fork head、已存在分支和“同一分支已被主仓库占用”的拒绝路径。

### 3.2 Pull Request provider 抽象

t3code 没有把 GitHub 写进 GitManager，而是分了三层：

- `packages/source-control-core/src/server/PullRequestProvider.ts`：provider 接口与能力声明。读能力包括 list/detail/diff/activity/checks/review threads/viewer permissions；写能力包括 comment、review、merge、ready/draft、close/reopen、update-branch、label、reviewer、stack 等。
- `packages/source-control-definitions/src/registry.ts`：按 remote URL / host / PR URL 识别 host；GitHub、GitLab、Forgejo、Bitbucket、Azure DevOps、GitCafe 各自一个 definition。
- `apps/server/src/pullRequest/PullRequestService.ts`：跨项目聚合。按项目 remote identity 找到 repository，合并多仓库列表，去重、排序、分页；详情/diff/activity 有进程内缓存；写操作前重新读取 viewer permissions 与 capabilities。
- `packages/source-control-github/src/server/GitHubPullRequestProvider.ts` / `GitHubPullRequestApi.ts`：GitHub GraphQL/REST 实现，包含分页、限流、revision、diff 分片、binary/omitted file、review threads 等。

关键设计：

- 能力由 provider 声明，UI 只展示 `capabilities`/`viewerPermissions` 允许的按钮；不因为“按钮存在”就假设 API 可写。
- GitHub 读取优先 GraphQL 批量取数，减少按 PR 的 round trip；大 diff 分片读取。
- 错误经过 `transportSafeSourceControlErrorValue` 一类清洗；不把上游响应原文、token、URL 凭据透传。
- 限流有 cooldown，失败不会推进游标，也不会把旧快照冒充最新结果。

### 3.3 传输与授权

t3code 用 WebSocket RPC：`packages/contracts/src/rpc.ts` 定义 `git.runStackedAction`、`pullRequests.*` 等方法；`apps/server/src/ws.ts` 注册 handler；`apps/server/src/auth/RpcAuthorization.ts` 给每个方法声明读/写 scope。客户端通过 `client-runtime` 的 query/atom 层调用，并复用同一连接。

v4 不应照搬 Effect RPC。现有 Agent 是 Hono HTTP + Zod + `workspaceClient`；新接口应沿用本仓库的 `strictObject` schema、`DurableError`、`bodyLimit`、`workspaceClient.json` 和 `AbortSignal.timeout`。

### 3.4 前端实现

t3code Web 的 PR 面分三块：

- **全局列表**：`/_chat/pull-requests` 路由，`PullRequestsPage.tsx`；按 involvement/state/project/host 过滤，支持搜索、排序、分页、批量 close、diff stat 懒加载；列表快照写入 localStorage，断线后仍可读旧内容。
- **详情**：`PullRequestDetailPanel.tsx`，`Summary` / `Timeline` / `Code` / `Guide` 标签；头部展示 checks、review decision、mergeability、base/head、增删行；`PullRequestCodeTab.tsx` 负责文件树、分页 patch、viewed 文件、行内评论和 review 草稿。
- **会话关联**：`ThreadPullRequestsPanel.tsx` 在会话详情中展示 linked PR、当前分支 PR、stack；支持手动 link/unlink、打开 PR、从 PR 开新会话/工作树。

Git 侧：

- `GitActionsControl.tsx` 负责 commit/push/create PR 的菜单、确认、默认分支提醒、进度 toast；
- `DiffPanel.tsx` 负责工作树/分支范围 diff、文件树、折叠、行统计；
- 状态来自 `state/vcs.ts` 与 `state/pullRequests.ts` 的查询层，动作后有本地覆盖与刷新。

### 3.5 安全与事实边界

- Git/PR 结果不代表任务完成；t3code 也没有把 PR merge 当业务完成。
- PR 写操作每次重新核对 host 返回的 viewer permissions；不能只信客户端按钮状态。
- 凭据只在服务端；Git transport 认证与 GitHub API 认证分开检查。
- 大输出、大 diff、大列表都有上限；读不完时明确 truncated，不伪装完整快照。
- 远端 HEAD 在读期间变化会拒绝混合快照（t3code 的 detail/checks 有 observedAt/head 一致性检查）。

## 4. 目标设计

### 4.1 范围决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 产品范围 | Agent 会话源码管理，不是 PM GitHub 连接器 | PM 通用连接器仍未实现；Session 执行目录才是真实代码位置 |
| 首版 host | GitHub.com | 现有任务交付与自动化都只支持 GitHub；先闭合一条真实路径 |
| PR 数据 | 实时读取 + 短 TTL 内存缓存；只持久化 Session↔PR 关联与动作收据 | PR 状态属于远端，不做第二权威库 |
| Git 写操作 | stage/unstage、commit、push、create draft PR | 覆盖从改动到可评审的最小闭环 |
| PR 写操作 | V2 再评论/评审/合并 | 先降低误操作与权限风险 |
| 任务交付 | 原流程独占交付会话 | 通用 Git 写入不得绕过测试、提交、推送、Draft PR 收据 |
| 权限 | 沿用 Agent access + Session execution scope；不新增权限系统 | 与当前单操作者边界一致 |
| 完成语义 | PR/CI/评审都不完成任务 | 与现有合同一致 |

### 4.2 目标结构

```mermaid
flowchart LR
    UI[Git 面板 / PR 页面] -->|HTTP JSON| API[Agent Hono API]
    API --> AUTH[Agent access + Session scope]
    API --> SC[source-control 服务]
    SC --> GIT[git CLI]
    SC --> GH[GitHub 客户端]
    GH --> API2[GitHub REST/GraphQL]
    SC --> LINKS[(Session-PR 关联)]
    SC --> ACT[(动作收据)]
    SC --> GUARD[任务交付/协作写守卫]
    GIT --> WS[Agent Workspace / Chat worktree]
```

新目录建议：

```text
apps/server/agent/src/source-control/
  authority.ts        # 会话执行目录、写守卫、delivery/collaboration 冲突
  git.ts              # 有界、无交互 Git 执行器（共享给 inspector/task-delivery）
  status.ts           # 扩展状态：默认分支、aheadOfDefault、文件行数、repo identity
  actions.ts          # stage/unstage/commit/push/create-pr 编排
  receipts.ts         # 动作收据、CAS、unknown 核对
  github.ts           # GitHub 认证、限流、分页、PR 读/写
  pull-requests.ts    # PR 列表/详情/diff/activity 聚合与缓存
  links.ts            # Session ↔ PR 关联
  routes.ts           # /api/source-control/*
```

Contracts 放 `packages/agent-contracts/src/source-control.ts`，不把 GitHub DTO 塞进 `task-code-delivery.ts`。

### 4.3 API 草案

所有接口都在现有 Agent access guard 之后；错误使用 `{ error, code }`；body 上限 32 KiB；查询参数严格 allowlist。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/source-control/status?threadId=` | 扩展 Git 状态；含分支、upstream、ahead/behind、默认分支、repo identity、文件 staged/unstaged/行数 |
| `GET` | `/api/source-control/diff?threadId=&path=&staged=` | 复用/迁移现有 inspector diff |
| `GET` | `/api/source-control/capabilities?threadId=` | `git`、`gh`、GitHub 认证、当前目录是否仓库、是否 delivery-managed |
| `POST` | `/api/source-control/actions` | `{ actionId, threadId, action: "stage"|"unstage"|"commit"|"push"|"create-pr", ... }` |
| `GET` | `/api/source-control/actions/:id` | 核对动作结果；pending/completed/unknown |
| `GET` | `/api/source-control/pull-requests?workspaceId=&state=&involvement=&query=&cursor=` | 聚合列表 |
| `GET` | `/api/source-control/pull-requests/:owner/:repo/:number` | 详情 |
| `GET` | `/api/source-control/pull-requests/:owner/:repo/:number/diff` | 分页文件 patch |
| `GET` | `/api/source-control/pull-requests/:owner/:repo/:number/activity` | comments、reviews、commits |
| `GET` | `/api/source-control/threads/:threadId/pull-requests` | 当前 Session 关联的 PR |
| `POST` | `/api/source-control/threads/:threadId/pull-requests` | 手动关联 `{ url }`，服务端解析并核验 host/repo/number |
| `DELETE` | `/api/source-control/threads/:threadId/pull-requests/:number` | 解除关联，不删除远端 PR |

不提供“任意 URL 代理”接口。PR 引用必须解析成 `host + owner/repo + number`，并限制在已登记 Agent Workspace 的 origin 下。

### 4.4 动作收据与未知结果

Git/PR 副作用不能跨系统原子回滚，因此每个写动作都要有收据：

```text
source-control:actions-v1
{
  id, threadId, action, createdAt, state: "pending"|"completed"|"unknown",
  expected: { head?, fingerprint?, stagedPaths?, branch?, remote? },
  result?: { head?, commitSubject?, remoteHead?, prNumber?, prUrl? },
  receiptVersion
}
```

- 写前保存 pending，写后 CAS 更新 completed。
- 请求超时/断连后 UI 用原 `actionId` 查询，不自动重发。
- commit 核对：父提交、提交信息、暂存指纹、干净工作区；不能唯一匹配则 unknown。
- push 核对：远端分支 SHA 等于本地 HEAD；不覆盖不同提交，不使用强制推送。
- create-pr 核对：按 repo/head/base 回查；0 个视为未创建，1 个视为完成，多个或字段不符视为 unknown 并停止。
- `stage`/`unstage` 是本地幂等操作，可安全重试，但仍记录收据用于审计。

持久化 namespace 需在 `apps/server/agent/src/durable/persistence-schema.ts` 注册：

- `source-control:actions-v1`：owner `workspace`，deletion `evidence`，backup `retain`。
- `source-control:links-v1`：owner `workspace`，deletion `identity`；Session/Workspace 删除时清理或保留墓碑，按后续设计定稿。

不新增 SQL 迁移；现有 `records(namespace,key,value)` 足够。新增 namespace 必须通过 persistence preflight/inventory。

### 4.5 写操作边界

`POST /actions` 在执行前必须：

1. 用 `threadId` 解析当前 Session，禁止客户端传 cwd。
2. `resolveChatExecutionScope(..., "execute")` 复核目录、worktree、协作/自动化绑定。
3. 如果 Session 绑定 `task-code-delivery-v1` 或 `collaboration:runs:v1`，拒绝通用 Git 写，返回 `delivery_managed`/`collaboration_managed`，提示从原入口操作。
4. 校验仓库根、origin 为无凭据 `https://github.com/owner/repo[.git]` 或 `git@github.com:owner/repo.git`；首版拒绝 fork、Enterprise、SSH alias、本地远端。
5. 校验 Agent 生成/队列/终端是否仍在运行；提交/推送/PR 创建期间拒绝与运行中的 Agent 并发写。
6. 默认分支（main/master 等，以远端默认分支为准）上的 commit/push/PR 必须二次确认；推荐 UI 默认“创建 feature branch”。
7. 禁止 `--force`、`reset --hard`、`clean`、`checkout --`、`branch -D`、`remote set-url` 等破坏性命令进入本服务的动作白名单。

Inspector 仍保持只读；写接口只存在于 `source-control`。现有 `inspector/git.ts` 的 `readStatus`/`readDiff` 可迁移到 `source-control/status.ts`，由 inspector 复用，避免两套 Git 解析。

### 4.6 GitHub 客户端

现有 `automation/github.ts` 已有 token 优先级、限流、分页和错误清洗；`task-delivery/github.ts` 已有 PR 查找/创建/feedback。建议：

1. 抽出低层 `githubRequest`、分页、cooldown、viewer identity。
2. `automation` 与 `source-control` 共用低层客户端；任务交付暂时保留自己的严格 PR 身份核验，后续再迁移。
3. 首版用 REST：
   - `/user`
   - `/repos/{owner}/{repo}/pulls?state=open&sort=updated&direction=desc`
   - `/repos/{owner}/{repo}/pulls/{number}`
   - `/pulls/{number}/files`
   - `/pulls/{number}/reviews`
   - `/issues/{number}/comments`
   - `/pulls/{number}/comments`
   - `/commits/{sha}/check-runs`
   - `/commits/{sha}/statuses`
4. 分页硬上限（例如 10 页 × 100）与总字节上限；超限返回 truncated，不保存半截快照。
5. 读取期间 HEAD 改变：丢弃并提示刷新，不合并跨 HEAD 的 checks/reviews。

查看权限/合并能力：V1 只读，不需要提交写权限；V2 的评论/评审/合并必须每次实时读取 `viewer permissions`/`capabilities`，不能只信页面加载时的值。

## 5. 分阶段执行计划

### 阶段 0：范围与合同确认

- 写本提案的 ADR/决策记录，明确“Agent 源码管理，不是 PM 连接器”。
- 确认 V1 只做 GitHub.com、只做 stage/commit/push/create draft PR + PR 只读。
- 确认任务交付/协作会话的写排斥规则。
- 更新 `docs/guides/agent-chat.md` 的当前能力段落时，必须标注“未实现”，不能提前写成交付说明。

验收：文档评审通过；没有代码或服务变化。

### 阶段 1：服务端 Git 核心与契约

改动：

- `packages/agent-contracts/src/source-control.ts`：新增 Zod schema 与类型。
- `packages/agent-contracts/src/inspector.ts`：仅在需要时扩展状态字段；保持旧字段兼容。
- `apps/server/agent/src/source-control/git.ts`：抽取安全 Git 执行器：
  - `execFile`、无 shell、`GIT_TERMINAL_PROMPT=0`、超时、maxBuffer；
  - 清除 `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE` 等外部注入；
  - 路径校验走 `resolveInsideRoot`；拒绝绝对路径、`..`、符号链接逃逸；
  - 对写命令使用 `--literal-pathspecs`；
  - 不把 stderr/原始 output 持久化或直接回传。
- `apps/server/agent/src/source-control/status.ts`：扩展 status：
  - `hasUpstream`、`aheadOfDefaultCount`、`defaultBranch`；
  - `files[].insertions/deletions`（可用 `git diff --numstat` 分 staged/worktree 读取）；
  - `repository: {host, owner, name}`；
  - 保持现有 `GitStatusResponse` 兼容。
- `apps/server/agent/src/source-control/actions.ts`：
  - `stage`/`unstage`：限定路径集合，重算状态；
  - `commit`：要求 `expectedHead` + `expectedStagedFingerprint`，校验 Git 身份，`git commit -m`，不使用编辑器；
  - `push`：只允许 fast-forward/create，校验远端不存在或等于本地父；设置 upstream 仅当没有 upstream；
  - `create-pr`：要求已推送、head=remoteHead、base 显式、draft 默认。
- `apps/server/agent/src/source-control/receipts.ts`：pending/completed/unknown + CAS + reconcile。
- `apps/server/agent/src/source-control/authority.ts`：Session scope + delivery/collaboration guard + running generation guard。
- `apps/server/agent/src/source-control/routes.ts` 并在 `app.ts` 挂载。
- `apps/server/agent/src/durable/persistence-schema.ts` 注册两个 namespace。
- `apps/server/agent/src/inspector/git.ts` 改为委托新 status/diff，避免双实现。

测试：

- 临时 Git 仓库：初始化、提交、分支、bare remote、stage/unstage、commit race、push create/拒绝、默认分支确认。
- 路径安全：`../`、绝对路径、symlink、`.git` 内部路径。
- 收据：超时/断连后 `GET /actions/:id`；重复 `actionId` 幂等；unknown 不自动重试。
- 授权：无 Agent access、跨站、delivery-managed、运行中 generation。
- 状态兼容：旧 inspector 字段仍能解析。

验收：在临时仓库和本地 bare remote 上完成 stage → commit → push；无 force；错误不泄露 token；`pnpm typecheck:agent` 与相关 node 测试通过。

### 阶段 2：Git 面板写操作

改动：

- `apps/web/src/features/agent/src/workspace/inspector/git-panel.tsx`：
  - 顶部显示分支、upstream、ahead/behind、默认分支提示、PR 徽标；
  - 文件区分 `Staged` / `Changes`，支持单文件 stage/unstage 和全部操作；
  - commit 输入框 + 提交按钮；显示“提交后工作区将干净”的预览；
  - push 按钮；无 upstream 时说明会创建远端分支；
  - Create PR 对话框：base branch、title、body、draft 默认勾选；
  - 动作进行中禁用重复点击；失败/unknown 显示“重新核对”，不显示“重试”；
  - delivery-managed Session 显示只读提示和原任务交付入口。
- 新增 `git-panel-actions.ts` 纯逻辑：按钮可用条件、默认分支确认、PR 前置条件；配套 node 测试。
- 新增 CSS module 或复用 `inspector.css`；不引入第二套设计系统。

验证：

- 临时仓库 + 本地 bare remote：浏览器实际操作 stage/commit/push。
- 用 fake GitHub server 验证 create PR 请求与幂等。
- 在 `3224` 实际页面观察窄屏/宽屏、错误态、运行中禁用态。

验收：用户可以在 Git 面板完成一次真实提交和推送；PR 创建在未认证时明确禁用并说明原因。

### 阶段 3：PR 只读面与 Session 关联

后端：

- `source-control/github.ts`：GitHub 认证/限流/分页；`GET viewer`。
- `source-control/pull-requests.ts`：
  - 从已登记、未归档 Agent Workspace 读取 origin，去重成 repository 集合；上限（如 20 个仓库）；
  - 列表按 repo 并发读取，合并后按 updatedAt 排序；支持 `state`、`involvement`、`query`、`workspaceId`；
  - 详情 + files + reviews + comments + checks + commits；
  - 进程内 TTL 缓存（列表 30–60s，详情 15–30s）；失败保留上次成功快照并标记 `observedAt`/stale；
  - 不持久化 PR 快照。
- `source-control/links.ts`：Session ↔ PR 关联；手动 link 必须由 URL 解析出 host/repo/number，服务端核验。
- 路由与 contracts 按第 4.3 节补齐。

前端：

- 新路由 `/agent/pull-requests`（`apps/web/src/features/agent/src/app.tsx`），左侧列表 + 右侧详情；窄屏覆盖式详情。
- 列表：state/involvement/workspace 筛选、搜索、刷新、错误/未认证/限流状态。
- 详情：Overview（描述、作者、base/head、checks、reviewers、labels、mergeability）、Conversation（comments/reviews）、Files（文件列表 + 选中文件 patch）、Commits。
- `ThreadDetailsPanel` 增加“关联 Pull Request”区：当前分支 PR、手动链接的 PR、解除链接、打开详情。
- 导航：`chat-surface.tsx` 增加 Pull requests 入口，沿用现有 `pm-agent-navigation-link`。
- 不把 PR 状态写进任务或 Session 完成状态；只显示远端事实。

测试：

- PR JSON 解析、分页、重复行去重、排序、筛选、错误映射。
- 读取期间 head 变化拒绝混合快照。
- 未认证、404、rate limit、超大 diff、binary file。
- link URL 校验：非 GitHub、错 repo、错 number、凭据 URL 拒绝。

验收：在 `3224` 打开 PR 列表和详情，能看到真实 checks/diff/comments；断网/未认证/限流都有明确状态；Session 关联可往返。

### 阶段 4：PR 写操作与从 PR 创建工作树

这一阶段独立评审，不与 V1 合并交付。

- PR 评论、回复 review thread、approve/request changes；
- merge（merge/squash/rebase）必须显式选择方法、二次确认、禁止自动合并；
- close/reopen、ready/draft、request reviewers、labels 按 provider capabilities 逐步开放；
- 每次写前实时读取 viewer permissions；写后重新读取详情；
- 从 PR 创建工作树：新增服务端动作，fetch `refs/pull/<n>/head`，在私有 worktree 中 checkout；复用现有 `chat-worktrees` 的身份核验、目录 0700、clean 检查与结束语义；
- 不允许在主工作树直接 checkout PR；主工作树有改动时拒绝；
- PR 合并/关闭不自动结束 Session、不删除分支、不完成任务。

验收：真实 GitHub 测试仓库上完成一次评论/评审/合并；失败与 unknown 有收据；不出现自动重试或自动合并。

### 阶段 5：文档、来源记录与部署

- 更新 `docs/guides/agent-chat.md` 的 Files/Git/PR 使用说明与限制。
- 更新 `docs/architecture/context.md` 的能力边界（如需要）。
- 如果移植/改写了 t3code 代码，按 [上游源码维护](../guides/upstream-source-maintenance.md) 记录来源 commit、路径和适配理由；不要把 `vendor/t3code` 当运行时依赖，也不手改快照。
- 若只按行为重写，不新增 vendor 文件，则在实现文件头注明“行为参考 t3code `<commit>/<path>`，未复制源码”。
- 更新 `docs/architecture/repository-map.md`（仅当新增顶层/包目录）。
- 构建与部署：
  - `pnpm typecheck:agent`
  - `pnpm test:agent`（或受影响文件 + gateway）
  - `pnpm check:web`
  - `pnpm build:agent`
  - 相关 Agent tests
  - 重建 Web/Agent 产物，按现有服务脚本重启受影响进程；不无故重启 PM/数据库
  - 在 `3224` 实测 Git/PR 页面与 Agent API
- 真实 GitHub 认证、真实仓库推送、真实 PR 评审单独验收；CI 通过不能替代。

## 6. 验证矩阵

| 层 | 用例 | 通过标准 |
| --- | --- | --- |
| Git 单元 | status 解析、numstat、默认分支、detached HEAD | 与真实 `git status --porcelain=v2` 对照 |
| Git 写 | stage/unstage/commit/push | 临时仓库与 bare remote 上可重复；不 force |
| 并发 | Agent 运行中、终端打开、连续 actionId | 明确拒绝/幂等，不产生双提交 |
| 未知结果 | HTTP 超时/进程被杀后查询 | 返回 pending/unknown，不自动重放 |
| 授权 | 无 access、跨站、delivery-managed、collaboration-managed | 401/403/409，且不执行 Git |
| 路径 | `..`、绝对路径、symlink、`.git` | 400/409，不读取/写入越界 |
| 凭据 | Git 错误、GitHub 401/403 | 响应与日志不含 token/URL 凭据 |
| PR 读 | 列表/详情/分页/checks/reviews/diff | 真实 API 或 fake server 一致；truncated 明确 |
| PR 一致性 | 读期间 head 变化 | 拒绝混合快照 |
| PR 写 | 评论/评审/合并（V2） | 权限、确认、写后回读；不自动重试 |
| UI | 宽/窄屏、禁用态、错误态、未认证 | 在 3224 实际观察 |
| 文档 | 链接、锚点、能力边界 | `node scripts/check-docs.mjs` 通过 |

## 7. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 误提交/误推到默认分支 | 默认分支检测 + 二次确认；推荐 feature branch；禁止 force |
| commit hooks 执行仓库代码、输出泄密 | 明确这是受信本机执行；超时/截断/清洗；不持久化原始输出；可选“跳过 hooks” |
| GitHub 限流或网络故障 | 进程内 cooldown + 上次快照 + observedAt；不显示为最新/通过 |
| PR 读取期间 HEAD 改变 | 快照绑定 head SHA；不一致拒绝 |
| 通用 Git 绕过任务交付收据 | delivery/collaboration guard；写接口拒绝 managed Session |
| Chat worktree 与主仓库并发写 | 运行中 generation/terminal 检查；worktree 身份校验；不做自动 rebase/merge |
| 两套 GitHub 客户端漂移 | 抽共享低层客户端；任务交付保留严格身份核验并逐步迁移 |
| PR 详情过大 | 分页 + 字节上限 + truncated；binary/omitted 明确 |
| 无 GitHub 认证 | capabilities 明确禁用；提示 `GH_TOKEN`/`gh auth login`；不伪造 |
| 会话/持久化设计未收口 | 只新增有界 namespace；不声称统一设计完成 |

## 8. 待定决策与建议默认值

| 决策 | 建议默认 |
| --- | --- |
| V1 是否允许在默认分支直接 commit/push | 允许但二次确认；默认提供“创建 feature branch” |
| commit hooks | 运行，但超时/截断/清洗；提供显式跳过 |
| PR 创建默认 Draft | 是 |
| PR 列表范围 | 当前选中的 Agent Workspace；可切换“全部已登记 Workspace”，上限 20 个仓库 |
| PR 自动刷新 | 页面可见时 30–60s；后台不轮询 |
| AI 生成提交信息/PR 正文 | V2 可选，用户点击才调用现有 Provider；失败不阻塞手写 |
| GitHub Enterprise / fork | V2 单独设计；V1 明确拒绝 |
| PR 写操作 | V2；先评论/评审，再合并；不做 auto-merge |
| 关联记录删除 | Session 删除时保留墓碑还是清理，需在实现前定稿；默认不级联删除远端 PR |

## 9. 完成定义

只有以下全部满足，才能对外说“Git 与 PR 已接入”：

- 会话级 Git 面板可真实 stage/commit/push，且有收据与未知结果核对；
- 能创建 Draft PR，并能从 Session 打开 PR 详情；
- PR 列表/详情/checks/diff 读取真实远端数据，未认证/限流/过期都有明确状态；
- 任务交付会话的通用 Git 写被拒绝，原交付流程不受影响；
- 没有自动合并、自动部署、自动完成任务；
- `3224` 实际页面验证通过；真实 GitHub 账号验收单独记录；
- 文档明确当前范围、未支持项与会话/持久化提醒。
