# PM 前后端边界与后端 API 总览

> 状态：当前工作树的阅读入口，核对日期 2026-11-25。本文不替代生成合同；接口、schema 与客户端以 [`docs/contracts/openapi.yaml`](../contracts/openapi.yaml)、[`packages/contracts/src/openapi.ts`](../../packages/contracts/src/openapi.ts) 和 [`packages/contracts/src/client.ts`](../../packages/contracts/src/client.ts) 为准。路径与操作数量会随生成合同变化。

## 1. 结论

本项目在同一个 monorepo 中按**运行角色**区分前后端，不把前后端拆成两个仓库：

| 角色 | 目录 | 默认端口 | 职责 |
| --- | --- | ---: | --- |
| Web 前端 | `apps/web` | `4326`（开发） | 浏览器与 Electron 共用的 PM 工程；`/pm/*` 页面、Markdown 编辑器；只通过 HTTP API 读写 |
| Agent Web | `apps/agent-web` | `4327`（开发） | 独立 `/agent/*` 应用；Agent 对话、运行面板、设置、Usage 与 MCP 连接；经 Agent API 与 PM HTTP/MCP 合同读写 |
| PM API | `apps/server/pm` | `4194` | 认证、工作区/项目授权、应用命令与查询、Markdown 核心写入、附件、SSE |
| 同源网关 | `apps/server/gateway` | `3224` | `/api`、`/health`、`/openapi.json` 转 PM；`/agent/api/*` 转 Agent；`/pm/*` 与 `/agent/*` 分别提供两份 Web 产物 |
| Agent API | `apps/server/agent` | `4325` | Chat、Provider、原生执行、Agent/Team 与 Run；与 PM 数据面分离 |
| Worker | `apps/server/worker` | 无 HTTP | outbox、通知、邮件、受限 Webhook 与维护任务；不执行 Agent、不自动完成任务 |

分界线是 **HTTP 合同 + 同源会话**：

- 后端路由只做 HTTP 参数校验、认证和适配，业务规则属于 `packages/domain` / `packages/application` / `packages/pm-core`。
- 前端不直接访问 PostgreSQL、Markdown 核心目录或服务端私有文件。
- PM 的完成状态由后端授权动作与 Markdown 核心工作流决定，前端、Agent 回复、Run 成功或 CI 通过都不能自行决定任务完成。

## 2. 请求链路

```mermaid
flowchart LR
  B["浏览器 / Electron<br/>apps/web"] -->|"same-origin fetch<br/>pm_v4_session Cookie 或 Bearer"| G["同源网关 :3224<br/>apps/server/gateway"]
  AW["Agent Web<br/>apps/agent-web :4327"] -->|"same-origin fetch / WS"| G
  G -->|"/api /health /openapi.json"| PM["PM API :4194<br/>apps/server/pm"]
  G -->|"/agent/api/* → 去掉 /agent"| AG["Agent API :4325<br/>apps/server/agent"]
  G -->|"/pm/*"| WEB["apps/web/dist · Vite :4326"]
  G -->|"/agent/*"| AWEB["apps/agent-web/dist · Vite :4327"]
  PM --> APP["application / domain<br/>命令、查询、授权、不变量"]
  PM --> CORE["pm-core<br/>Markdown 权威"]
  PM --> PG[("PostgreSQL<br/>身份、授权、附加事实、收据、事件")]
  PM --> BLOB[("Local / 私有 S3<br/>附件字节")]
  WK["Worker"] --> PG
  WK --> CORE
```

网关的转发规则在 [`apps/server/gateway/src/index.ts`](../../apps/server/gateway/src/index.ts)：

- `/api`、`/api/...`、`/health`、`/health/...`、`/openapi.json` → PM API。
- `/agent/api`、`/agent/api/...` → Agent API，并去掉 `/agent` 前缀。
- `/mcp`、OAuth discovery/授权握手 → Agent API。
- `/api/v1/internal` 及 `/api/v1/internal/...` 明确返回 404，不暴露服务间私有路由。
- `/pm/*`：开发模式转 PM Vite（`4326`），生产模式提供 `apps/web/dist`；`/pm/agent/*` 308 到 `/agent/*`，`/pm/connect-agent` 308 到 `/agent/connect-agent`（兼容期一个版本）。
- `/agent/*`：开发模式转 Agent Vite（`4327`），生产模式提供 `apps/agent-web/dist`；独立构建缺失时回退 PM `dist` 以便回滚。`/agent/connect-agent` 等敏感页不允许被 frame。
- 其余无扩展名应用路径回退 PM `index.html`；缺失静态资源返回 404，不伪造成功 HTML。

## 3. 代码边界与调用链

| 层 | 主要文件 | 职责 | 禁止 |
| --- | --- | --- | --- |
| Web 页面 | `apps/web/src/routes.tsx`、`apps/web/src/features/pm/` | `/pm/*` 路由、表单、查询缓存、命令日志、未知结果核对 | 不自建授权、不本地决定完成、不直连数据库 |
| PM 路由 | `apps/server/pm/src/app.ts`、`src/routes/*.ts` | HTTP 校验、认证主体、调用应用服务、响应映射 | 不在路由内复制业务规则或直接写 Markdown |
| 应用层 | `packages/application` | 命令/查询编排、幂等、权限检查、跨聚合协调、outbox | 不导入 HTTP 或前端 |
| 领域层 | `packages/domain` | 状态机、依赖、不变量、完成规则 | 不依赖 ORM、HTTP、UI |
| Markdown 核心 | `packages/pm-core`、`packages/pm-markdown`、`packages/pm-schema` | 核心实体、正文、正式关系、revision、迁移 | 不创建第二个 watcher 或第二份权威 |
| 持久化 | `packages/infrastructure` | PostgreSQL schema/migration、认证加密、BlobStore | 不承载业务完成规则 |
| 共享合同 | `packages/contracts` | OpenAPI、运行时 schema、生成客户端、命令 payload 类型 | 不手改生成物；变更需走生成器 |

前端调用链：

1. [`apps/web/src/features/pm/service/pm-service.tsx`](../../apps/web/src/features/pm/service/pm-service.tsx) 创建 `ProjectManagementClient`，`baseUrl` 为当前 origin，认证方式为 `cookie` + `credentials: "same-origin"`。
2. 普通 PM 请求走 `ProjectManagementClient`；Markdown 核心另有 [`apps/web/src/features/pm/markdown/api.ts`](../../apps/web/src/features/pm/markdown/api.ts) 的 `createCoreClient`，请求 `/api/v1/workspaces/{workspaceId}/core/*`。
3. 少量专用模块直接 `fetch` 同一 `/api` 前缀，但仍使用同源 Cookie，并保留原命令/摘要核对语义。
4. 写入不自动重试；结果未知时按原 `commandId` 或原操作键查询收据，不生成新键。

## 4. 认证、错误与幂等

### 4.1 认证

- 浏览器会话使用 `pm_v4_session` Cookie：`HttpOnly`、`SameSite=Strict`、`Path=/`，默认 30 天；剩余不足 23 天时随 `GET /api/v1/auth/me` 续期。
- API 也接受 `Authorization: Bearer <token>`；存在 Authorization 时优先于 Cookie。
- 服务间还存在专用 Bearer，例如 `pm-mcp-service-v1.*` 与 `pm-automation-v1.*`；它们不是浏览器登录凭据。
- 服务端校验请求 Origin；跨站写请求拒绝；不启用跨域浏览器 CORS。
- `/health/live` 只证明进程响应；`/health/ready` 检查数据库、存储、核心、Worker 心跳和失败隔离。`/api/v1/capabilities` 声明配置能力，不代表 Provider、邮件或外部接收器已验收。

### 4.2 错误响应

路由和 `DomainError` 的公开错误形状：

```json
{
  "error": {
    "code": "permission_denied",
    "message": "Capability domain.read is required",
    "details": {}
  },
  "requestId": "request-id"
}
```

- 401：未认证或会话失效。
- 403：Origin、能力或项目范围不允许。
- 404：对象不可见或不存在；服务端不区分“无权”和“不存在”以避免泄露。
- 409：版本冲突、命令 ID 冲突、未知/未决操作。
- 503：后端未初始化、核心/存储不可用，或写入结果未知需要核对。

### 4.3 命令幂等与未知结果

通用业务写入统一提交到：

```http
POST /api/v1/workspaces/{workspaceId}/commands
Content-Type: application/json
```

```json
{
  "commandId": "11111111-1111-4111-8111-111111111111",
  "commandType": "CreateWorkItem",
  "projectId": "PRJ-001",
  "payload": {
    "title": "示例任务",
    "description": "正文",
    "acceptanceCriteria": []
  }
}
```

- `commandId` 是幂等键；同一 ID 表示同一请求。
- 成功或已受理返回 `CommandReceipt`；HTTP 状态不单独代表业务成功。
- 丢响应时使用 `GET .../commands/{commandId}` 查询原收据；需要恢复原操作时使用 `POST .../commands/{commandId}/recover`。
- 不允许因为超时、页面刷新或网络错误换一个新 `commandId` 重发。
- `expectedVersions` 用于显式并发控制；版本不匹配返回冲突，不自动合并。
- 核心对象创建还使用 `Idempotency-Key` 与 `core/creation-attempts/{key}` 恢复记录。

## 5. 接口总览

当前工作树生成的 OpenAPI 为 **174 个 path、187 个操作**。一个 path 可能同时有 GET/POST/PUT/PATCH/DELETE，因此操作数大于 path 数。

| 模块 | 操作数 | 代表接口 |
| --- | ---: | --- |
| 健康、能力与契约 | 4 | `/health/live`、`/health/ready`、`/api/v1/capabilities`、`/openapi.json` |
| 实例、认证与账号 | 29 | `/api/v1/setup`、`/auth/login`、`/auth/logout`、`/auth/register`、`/auth/me`、密码恢复、恢复邮箱、邀请、工作区创建 |
| 工作区、成员与团队 | 9 | `GET/POST /api/v1/workspaces`、`/identity`、`/organization`、`/members`、`/teams/directory`、`/teams/workload` |
| 人员与成员生命周期 | 9 | `/people/candidates`、`/people/projects/{projectId}`、`/people/members/{userId}/{impact,handovers}`、交接继续/核对 |
| 仪表盘与项目聚合 | 8 | `/dashboard/{personal,time,sprints,portfolio,planning}`、`/projects/{directory,extras}`、`/projects/{projectId}/audit` |
| 评论、通知与提及 | 5 | 任务评论与历史、`/notification-inbox`、任务/项目 `mention-candidates` |
| 实体、命令、附件与事件 | 9 | `/commands`、`/commands/{commandId}`、`/entities`、`/artifact-versions/{id}/content`、`/changes`、`/events` |
| Markdown 核心（OpenAPI 已建模） | 3 | `/core/graph`、`/core/creation-attempts/{key}`、`/core/creation-attempts/{key}/recover`；源码另有完整 `/core/*`，见第 7 节 |
| 本地项目 | 11 | `/local-projects/{settings,directories,probe,preview,initializations}`、`/local-projects/projects/{projectId}/{location,migrate,relocate}` |
| 文档来源 | 7 | `/document-sources`、`/configuration`、`/directories`、`/{sourceId}/files|content|operations` |
| 变更历史 | 5 | `/change-history/{query,compare,acknowledge,attention}`、`/change-history/{changeId}` |
| 自动化 | 63 | `/automations/{rules,runs,definitions,executions,git-sync,transfer,integrations,event-endpoints,pm}`、`/automation-webhooks/{endpointId}` |
| Agent 上下文、工具与文件区 | 10 | `/agent-contexts`、`/agent-contexts/authorize`、`/agent-tools`、`/agent-tools/{call,result,core-files}`、工作区/项目 Agent 文件区域 |
| 产品路线图与任务简报 | 6 | `/projects/{projectId}/product-roadmap`、`/inspect`、`/design/{versionId}`、任务 `brief`/`knowledge` |
| 工作流转换 | 2 | `/workflow-task-transitions`、`/workflow-task-transitions/reconcile` |
| IM | 4 | `/im`、`/im/link-codes`、`/im/bindings/{bindingId}`、`/revoke` |
| Webhook | 3 | `/webhooks`、`/webhooks/{endpointId}/deliveries`、`/webhook-deliveries/{deliveryId}` |

全量路径与 operationId 见[附录 A](#10-附录-aopenapi-全量路径)。

## 6. 通用命令接口

`POST /api/v1/workspaces/{workspaceId}/commands` 是通用业务写入口。生成客户端的 `CommandPayloadMap` 当前包含 **117 个命令类型**，payload 由应用命令注册表校验。

| 类别 | 代表命令 |
| --- | --- |
| 项目、任务、里程碑 | `CreateProject`、`UpdateProject`、`CreateWorkItem`、`UpdateWorkItemContent`、`StartWorkItem`、`CompleteWorkItem`、`CreateMilestone`、`AchieveMilestone` |
| 规划与 Sprint | `CreateSprint`、`StartSprint`、`CompleteSprint`、`SetTaskSprint`、`AddDependency`、`SetProjectDependencies` |
| 成员与协作 | `CreateMemberInvitation`、`SetMemberRole`、`RevokeWorkspaceMember`、`PrepareMemberHandover`、`LeaveWorkspace` |
| 评论、个人记录与关注 | `CreateTaskComment`、`UpdateTaskComment`、`CreatePrivateNote`、`WatchTask`、`SetProjectFavorite` |
| 意图与决策 | `ProposeIntent`、`AcceptIntent`、`RejectIntent`、`RecordDecision` |
| 交付与审核 | `StageUpload`、`RegisterArtifact`、`AddArtifactVersion`、`SubmitWorkItemResult`、`RecordReview` |
| 时间、预算与健康 | `StartTimer`、`StopTimer`、`RecordManualWorklog`、`RecordProjectSpend`、`SetProjectBudget`、`SetProjectHealth` |
| Webhook | `CreateWebhookEndpoint`、`SetWebhookEndpointState`、`ReconcileWebhookDelivery` |

命令类型完整 payload 以 [`packages/contracts/src/client.ts`](../../packages/contracts/src/client.ts) 的 `CommandPayloadMap` 和 [`packages/application/src/registry.ts`](../../packages/application/src/registry.ts) 为准。

## 7. Markdown 核心接口

Markdown 核心前缀为 `/api/v1/workspaces/{workspaceId}/core`。源码实际注册 **25 个路由**，OpenAPI 只显式建模其中 3 个；稳定调用方式见 [`apps/server/pm/src/routes/core-routes.ts`](../../apps/server/pm/src/routes/core-routes.ts) 与 [`docs/guides/project-management.md`](../guides/project-management.md)。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/core/health` | 核心工作区健康 |
| GET | `/core/protocol` | 读取 Markdown 协议 |
| GET | `/core/config` | 读取工作区配置 |
| PUT | `/core/config` | 保存配置（管理员） |
| GET | `/core/workspace` | 读取按项目范围过滤的快照 |
| GET | `/core/items` | 查询核心条目 |
| POST | `/core/items` | 创建核心条目（兼容入口） |
| POST | `/core/query` | 执行已保存视图/查询 |
| POST | `/core/graph` | 查询关系图 |
| GET | `/core/files/{id}` | 读取文件原文与 revision |
| PUT | `/core/files/{id}` | 保存原文（revision + Idempotency-Key） |
| GET | `/core/context/{id}` | 读取对象上下文 |
| POST | `/core/entities` | 创建核心实体（`Idempotency-Key`） |
| PATCH | `/core/entities/{id}` | 修改属性（revision） |
| POST | `/core/entities/{id}/archive` | 归档 |
| POST | `/core/entities/{id}/restore` | 恢复 |
| DELETE | `/core/entities/{id}` | 删除（须满足引用/生命周期保护） |
| PUT | `/core/views/{id}` | 保存视图（管理员） |
| GET | `/core/migrations` | 迁移列表（管理员） |
| POST | `/core/migrations/preview` | 迁移预览（管理员） |
| POST | `/core/migrations/{id}/apply` | 应用迁移（管理员） |
| POST | `/core/migrations/{id}/restore` | 恢复迁移（管理员） |
| GET | `/core/creation-attempts/{key}` | 查询原创建结果 |
| POST | `/core/creation-attempts/{key}/recover` | 恢复原创建的缺失审计 |
| GET | `/core/events` | 核心 SSE 事件流 |

> 核心能力映射：读取 `domain.read`；创建/更新 `planning.edit`；归档/恢复/删除 `planning.lifecycle`；配置、迁移、视图定义要求工作区管理员。项目范围按 `memberships.project_ids` 过滤。

核心写入规则：

- 核心对象使用 `PRJ-001`、`TASK-102` 等稳定 ID，不使用 PM UUID。
- 正文与属性写入必须提供当前 `revision`；冲突时保留草稿并显式比较，不自动合并。
- 创建使用 `Idempotency-Key`；结果未知先查 `creation-attempts/{key}`，不换键重建。
- 删除/归档受引用、生命周期和项目目录状态保护；核心删除后 PM 侧历史审核/证据保留快照，不级联删除。
- 核心事件通过 `/core/events` SSE 推送；受限成员只收到范围内事件。

## 8. Agent 与内部接口

以下路由由 PM 服务注册，但没有写入当前 OpenAPI，不应被当作公开稳定合同：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/agent-capabilities` | 读取 Agent 可用的 PM 能力 |
| GET | `/api/v1/workspaces/{workspaceId}/agent-issues` | Agent 侧任务/Issue 搜索 |
| POST | `/api/v1/workspaces/{workspaceId}/agent-references/resolve` | 解析 Agent 引用的 PM 对象 |
| POST | `/api/v1/workspaces/{workspaceId}/agent-tools/preview` | 预览工具调用影响 |
| POST | `/api/v1/workspaces/{workspaceId}/agent-tools/approval-authority` | 解析工具审批授权 |
| POST | `/api/v1/internal/agent-tools/reconcile` | 服务间核对原 Agent 工具操作状态；网关不暴露 |

`POST /api/v1/internal/agent-tools/reconcile` 定义在 [`packages/infrastructure/src/pm-tool-service-auth.ts`](../../packages/infrastructure/src/pm-tool-service-auth.ts) 的 `PM_TOOL_RECONCILE_PATH`，使用 pm-tool service bearer，不是浏览器 API。

## 9. 哪些路径不属于 PM

- `/agent/api/*`：Agent API，去掉 `/agent` 后转发到 `4325`；Chat、Provider、Session、Run、MCP/Skills 等由 Agent 后端处理。
- `/mcp`、`/.well-known/oauth-*`、`/oauth/mcp/*`：Agent 的 MCP/OAuth 入口。
- `/health/live` 与 `/health/ready` 是 PM API 的健康接口；它们不证明 Agent、Worker、Provider、邮件或 Webhook 接收器可用。
- `/api/v1/capabilities` 中 `execution.enabled` 始终为 `false`；PM 不执行 Agent，也不因 Agent Run 成功而完成任务。

## 10. 附录 A：OpenAPI 全量路径

以下列表由 `docs/contracts/openapi.yaml` 生成，按模块分组；共 187 个操作。

### 健康、能力与契约（4 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/capabilities` | `getCapabilities` |
| GET | `/health/live` | `getLiveness` |
| GET | `/health/ready` | `getReadiness` |
| GET | `/openapi.json` | `getOpenApi` |

### 实例、认证与账号（29 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| POST | `/api/v1/auth/login` | `login` |
| POST | `/api/v1/auth/logout` | `logout` |
| GET | `/api/v1/auth/me` | `getMe` |
| GET | `/api/v1/auth/onboarding` | `getOnboarding` |
| PATCH | `/api/v1/auth/onboarding` | `updateOnboarding` |
| POST | `/api/v1/auth/password-recovery/actions/lookup` | `lookupPasswordResetAction` |
| POST | `/api/v1/auth/password-recovery/actions/recover` | `recoverPasswordResetAction` |
| POST | `/api/v1/auth/password-recovery/complete` | `completePasswordRecovery` |
| POST | `/api/v1/auth/password-recovery/inspect` | `inspectPasswordRecovery` |
| POST | `/api/v1/auth/password-recovery/requests` | `requestPasswordRecovery` |
| POST | `/api/v1/auth/password-recovery/requests/lookup` | `lookupRecoveryRequest` |
| POST | `/api/v1/auth/password-recovery/requests/recover` | `recoverRecoveryRequest` |
| POST | `/api/v1/auth/register` | `register` |
| GET | `/api/v1/auth/security` | `getAccountSecurity` |
| GET | `/api/v1/auth/security/actions/{actionId}` | `getAccountSecurityAction` |
| POST | `/api/v1/auth/security/actions/{actionId}/recover` | `recoverAccountSecurityAction` |
| POST | `/api/v1/auth/security/password` | `changeOwnPassword` |
| POST | `/api/v1/auth/security/recovery-email` | `beginRecoveryEmail` |
| POST | `/api/v1/auth/security/recovery-email/cancel` | `cancelRecoveryEmail` |
| POST | `/api/v1/auth/security/recovery-email/confirm` | `confirmRecoveryEmail` |
| POST | `/api/v1/auth/security/recovery-email/unbind` | `unbindRecoveryEmail` |
| POST | `/api/v1/auth/security/sessions/revoke` | `revokeOwnSessions` |
| POST | `/api/v1/invitations/accept` | `acceptMemberInvitation` |
| POST | `/api/v1/invitations/inspect` | `inspectMemberInvitation` |
| POST | `/api/v1/invitations/receipt` | `getMemberInvitationAcceptance` |
| POST | `/api/v1/setup` | `setup` |
| GET | `/api/v1/setup/status` | `setupStatus` |
| GET | `/api/v1/workspace-creations/{key}` | `getWorkspaceCreation` |
| POST | `/api/v1/workspace-creations/{key}/recover` | `recoverWorkspaceCreation` |

### 工作区、成员与团队（9 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces` | `listWorkspaces` |
| POST | `/api/v1/workspaces` | `createWorkspace` |
| GET | `/api/v1/workspaces/{workspaceId}/identity` | `getWorkspaceIdentity` |
| GET | `/api/v1/workspaces/{workspaceId}/members` | `listMembers` |
| GET | `/api/v1/workspaces/{workspaceId}/members/directory` | `getMemberDirectory` |
| GET | `/api/v1/workspaces/{workspaceId}/members/invitations` | `listMemberInvitations` |
| GET | `/api/v1/workspaces/{workspaceId}/organization` | `getWorkspaceOrganization` |
| GET | `/api/v1/workspaces/{workspaceId}/teams/directory` | `getTeamDirectory` |
| GET | `/api/v1/workspaces/{workspaceId}/teams/workload` | `getTeamWorkload` |

### 人员与成员生命周期（9 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/people/account` | `lookupPeopleAccount` |
| GET | `/api/v1/workspaces/{workspaceId}/people/candidates` | `listPeopleCandidates` |
| GET | `/api/v1/workspaces/{workspaceId}/people/handovers/{operationId}` | `getMemberHandover` |
| POST | `/api/v1/workspaces/{workspaceId}/people/handovers/{operationId}/continue` | `continueMemberHandover` |
| POST | `/api/v1/workspaces/{workspaceId}/people/handovers/{operationId}/reconcile` | `reconcileMemberHandover` |
| GET | `/api/v1/workspaces/{workspaceId}/people/members/{userId}/departure-receipts/{commandId}` | `getSelfDepartureReceipt` |
| GET | `/api/v1/workspaces/{workspaceId}/people/members/{userId}/handovers` | `listMemberHandovers` |
| GET | `/api/v1/workspaces/{workspaceId}/people/members/{userId}/impact` | `getMemberDepartureImpact` |
| GET | `/api/v1/workspaces/{workspaceId}/people/projects/{projectId}` | `readProjectPeople` |

### 仪表盘与项目聚合（8 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/dashboard/personal` | `getPersonalDashboard` |
| GET | `/api/v1/workspaces/{workspaceId}/dashboard/planning` | `getPlanningDashboard` |
| GET | `/api/v1/workspaces/{workspaceId}/dashboard/portfolio` | `getPortfolioDashboard` |
| GET | `/api/v1/workspaces/{workspaceId}/dashboard/sprints` | `getSprintsDashboard` |
| GET | `/api/v1/workspaces/{workspaceId}/dashboard/time` | `getTimeDashboard` |
| GET | `/api/v1/workspaces/{workspaceId}/projects/directory` | `getProjectDirectory` |
| GET | `/api/v1/workspaces/{workspaceId}/projects/extras` | `getProjectExtras` |
| GET | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/audit` | `getProjectAudit` |

### 评论、通知与提及（5 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/notification-inbox` | `getNotificationInbox` |
| GET | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/mention-candidates` | `getProjectMentionCandidates` |
| GET | `/api/v1/workspaces/{workspaceId}/tasks/{taskId}/comments` | `getTaskComments` |
| GET | `/api/v1/workspaces/{workspaceId}/tasks/{taskId}/comments/{commentId}/history` | `getTaskCommentHistory` |
| GET | `/api/v1/workspaces/{workspaceId}/tasks/{taskId}/mention-candidates` | `getTaskMentionCandidates` |

### 实体、命令、附件与事件（9 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/artifact-versions/{id}/content` | `downloadArtifactVersion` |
| GET | `/api/v1/workspaces/{workspaceId}/artifact-versions/{id}/copy-origin` | `getArtifactCopyOrigin` |
| GET | `/api/v1/workspaces/{workspaceId}/changes` | `getChanges` |
| POST | `/api/v1/workspaces/{workspaceId}/commands` | `executeCommand` |
| GET | `/api/v1/workspaces/{workspaceId}/commands/{commandId}` | `getCommandReceipt` |
| POST | `/api/v1/workspaces/{workspaceId}/commands/{commandId}/recover` | `recoverCommand` |
| GET | `/api/v1/workspaces/{workspaceId}/entities` | `listEntities` |
| GET | `/api/v1/workspaces/{workspaceId}/entities/{id}` | `getEntity` |
| GET | `/api/v1/workspaces/{workspaceId}/events` | `subscribeEvents` |

### Markdown 核心（OpenAPI 已建模部分，3 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/core/creation-attempts/{key}` | `getCoreCreationAttempt` |
| POST | `/api/v1/workspaces/{workspaceId}/core/creation-attempts/{key}/recover` | `recoverCoreCreationAttempt` |
| POST | `/api/v1/workspaces/{workspaceId}/core/graph` | `queryCoreGraph` |

### 本地项目（11 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/local-projects/directories` | `listLocalProjectDirectories` |
| POST | `/api/v1/workspaces/{workspaceId}/local-projects/initializations` | `initializeLocalProject` |
| GET | `/api/v1/workspaces/{workspaceId}/local-projects/initializations/{key}` | `getLocalProjectInitialization` |
| POST | `/api/v1/workspaces/{workspaceId}/local-projects/initializations/{key}/recover` | `recoverLocalProjectInitialization` |
| POST | `/api/v1/workspaces/{workspaceId}/local-projects/preview` | `previewLocalProject` |
| POST | `/api/v1/workspaces/{workspaceId}/local-projects/probe` | `probeLocalProjectPath` |
| GET | `/api/v1/workspaces/{workspaceId}/local-projects/projects/{projectId}/location` | `getLocalProjectLocation` |
| POST | `/api/v1/workspaces/{workspaceId}/local-projects/projects/{projectId}/migrate` | `migrateLocalProject` |
| POST | `/api/v1/workspaces/{workspaceId}/local-projects/projects/{projectId}/relocate` | `relocateLocalProject` |
| GET | `/api/v1/workspaces/{workspaceId}/local-projects/settings` | `getLocalProjectSettings` |
| PUT | `/api/v1/workspaces/{workspaceId}/local-projects/settings` | `saveLocalProjectSettings` |

### 文档来源（7 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/document-sources` | `listDocumentSources` |
| PUT | `/api/v1/workspaces/{workspaceId}/document-sources/configuration` | `configureDocumentSources` |
| GET | `/api/v1/workspaces/{workspaceId}/document-sources/directories` | `listDocumentSourceDirectories` |
| GET | `/api/v1/workspaces/{workspaceId}/document-sources/{sourceId}/content` | `readDocumentSourceContent` |
| GET | `/api/v1/workspaces/{workspaceId}/document-sources/{sourceId}/files` | `listDocumentSourceFiles` |
| POST | `/api/v1/workspaces/{workspaceId}/document-sources/{sourceId}/operations` | `mutateDocumentSource` |
| GET | `/api/v1/workspaces/{workspaceId}/document-sources/{sourceId}/operations/{operationId}` | `queryDocumentSourceMutation` |

### 变更历史（5 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| POST | `/api/v1/workspaces/{workspaceId}/change-history/acknowledge` | `acknowledgeChangeHistory` |
| POST | `/api/v1/workspaces/{workspaceId}/change-history/attention` | `readTaskAttention` |
| POST | `/api/v1/workspaces/{workspaceId}/change-history/compare` | `compareChangeHistory` |
| POST | `/api/v1/workspaces/{workspaceId}/change-history/query` | `queryChangeHistory` |
| GET | `/api/v1/workspaces/{workspaceId}/change-history/{changeId}` | `readChangeHistoryDetail` |

### 自动化（63 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| POST | `/api/v1/automation-webhooks/{endpointId}` | `receiveAutomationWebhook` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/capabilities` | `getAutomationCapabilities` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/definitions` | `listAutomationStudioDefinitions` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/definitions` | `createAutomationStudioDefinition` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/definitions/validate` | `validateAutomationStudioConfig` |
| DELETE | `/api/v1/workspaces/{workspaceId}/automations/definitions/{id}` | `deleteAutomationStudioDefinition` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/definitions/{id}` | `getAutomationStudioDefinition` |
| PUT | `/api/v1/workspaces/{workspaceId}/automations/definitions/{id}` | `updateAutomationStudioDefinition` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/definitions/{id}/run` | `runAutomationStudioDefinition` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/definitions/{id}/status` | `setAutomationStudioDefinitionStatus` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/definitions/{id}/test` | `testAutomationStudioDefinition` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/event-endpoints` | `listAutomationEventEndpoints` |
| PUT | `/api/v1/workspaces/{workspaceId}/automations/event-endpoints/{id}` | `saveAutomationEventEndpoint` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/event-endpoints/{id}/events` | `listAutomationWebhookReceipts` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/event-endpoints/{id}/revoke` | `revokeAutomationEventEndpoint` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/executions` | `listAutomationStudioExecutions` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/executions/{id}` | `getAutomationStudioExecution` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/executions/{id}/cancel` | `cancelAutomationStudioExecution` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/executions/{id}/logs` | `getAutomationStudioExecutionLogs` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/executions/{id}/query` | `queryAutomationStudioExecution` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/git-sync` | `getAutomationGitSync` |
| PUT | `/api/v1/workspaces/{workspaceId}/automations/git-sync` | `saveAutomationGitSync` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/git-sync/check` | `checkAutomationGitSync` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/git-sync/receipts/{requestId}` | `getAutomationGitReceipt` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/git-sync/reconcile` | `reconcileAutomationGitSync` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/git-sync/sync` | `runAutomationGitSync` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/integration-receipts/{id}` | `getAutomationIntegrationReceipt` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/integrations` | `listAutomationIntegrations` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/integrations/definitions` | `listAutomationManagedMcpDefinitions` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/integrations/operations/{id}` | `getAutomationIntegrationOperation` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/integrations/runtime` | `executeAutomationScopedIntegration` |
| PUT | `/api/v1/workspaces/{workspaceId}/automations/integrations/{id}` | `saveAutomationIntegration` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/integrations/{id}/revoke` | `revokeAutomationIntegration` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/integrations/{id}/verify` | `verifyAutomationIntegration` |
| PATCH | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/candidates/{candidateId}` | `editPmAutomationCandidate` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/candidates/{candidateId}/apply` | `applyPmAutomationCandidate` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/candidates/{candidateId}/ignore` | `ignorePmAutomationCandidate` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/candidates/{candidateId}/preview` | `previewPmAutomationCandidate` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/result` | `getPmAutomationResult` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/result` | `publishPmAutomationResult` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/snapshot` | `getPmAutomationSnapshot` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/pm/executions/{executionId}/snapshot` | `capturePmAutomationSnapshot` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/pm/receipts/{requestId}` | `getPmAutomationReceipt` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/pm/signals` | `receivePmAutomationSignal` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/pm/visits` | `recordPmAutomationVisit` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/receipts/{requestId}` | `getAutomationReceipt` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/rules` | `listAutomationRules` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/rules` | `createAutomationRule` |
| DELETE | `/api/v1/workspaces/{workspaceId}/automations/rules/{id}` | `deleteAutomationRule` |
| PUT | `/api/v1/workspaces/{workspaceId}/automations/rules/{id}` | `updateAutomationRule` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/rules/{id}/run` | `runAutomationRule` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/rules/{id}/status` | `setAutomationRuleStatus` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/runs` | `listAutomationRuns` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/runs/{id}` | `getAutomationRun` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/studio-capabilities` | `getAutomationStudioCapabilities` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/studio-receipts/{requestId}` | `getAutomationStudioReceipt` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/test` | `testAutomationReport` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/transfer/bundles` | `uploadAutomationScriptBundle` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/transfer/bundles/receipts/{requestId}` | `getAutomationScriptBundleReceipt` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/transfer/definitions/{id}` | `exportAutomationDefinition` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/transfer/imports` | `importAutomationDefinition` |
| GET | `/api/v1/workspaces/{workspaceId}/automations/transfer/imports/{requestId}` | `getAutomationImportReceipt` |
| POST | `/api/v1/workspaces/{workspaceId}/automations/transfer/preview` | `previewAutomationImport` |

### Agent 上下文、工具与文件区（10 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/agent-contexts` | `getAgentContexts` |
| POST | `/api/v1/agent-contexts/authorize` | `authorizeAgentContext` |
| PUT | `/api/v1/workspaces/{workspaceId}/agent-file-area` | `saveWorkspaceAgentFileArea` |
| GET | `/api/v1/workspaces/{workspaceId}/agent-storage-settings` | `getAgentStorageSettings` |
| PUT | `/api/v1/workspaces/{workspaceId}/agent-storage-settings` | `saveAgentStorageSettings` |
| GET | `/api/v1/workspaces/{workspaceId}/agent-tools` | `listPmAgentTools` |
| POST | `/api/v1/workspaces/{workspaceId}/agent-tools/call` | `callPmAgentTool` |
| GET | `/api/v1/workspaces/{workspaceId}/agent-tools/core-files` | `listPmAgentCoreFiles` |
| POST | `/api/v1/workspaces/{workspaceId}/agent-tools/result` | `reconcilePmAgentTool` |
| PUT | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/agent-file-area` | `saveProjectAgentFileArea` |

### 产品路线图与任务简报（6 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/product-roadmap` | `readProductRoadmap` |
| POST | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/product-roadmap` | `changeProductRoadmap` |
| GET | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/product-roadmap/design/{versionId}` | `readProductDesign` |
| POST | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/product-roadmap/inspect` | `inspectProductRoadmapOperation` |
| GET | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/brief` | `taskBrief` |
| GET | `/api/v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/knowledge` | `searchTaskKnowledge` |

### 工作流转换（2 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| POST | `/api/v1/workspaces/{workspaceId}/workflow-task-transitions` | `applyWorkflowTaskTransition` |
| POST | `/api/v1/workspaces/{workspaceId}/workflow-task-transitions/reconcile` | `reconcileWorkflowTaskTransition` |

### IM（4 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/im` | `getImSettings` |
| PATCH | `/api/v1/workspaces/{workspaceId}/im/bindings/{bindingId}` | `setImBindingNotify` |
| POST | `/api/v1/workspaces/{workspaceId}/im/bindings/{bindingId}/revoke` | `revokeImBinding` |
| POST | `/api/v1/workspaces/{workspaceId}/im/link-codes` | `createImLinkCode` |

### Webhook（3 个操作）

| 方法 | 路径 | operationId |
| --- | --- | --- |
| GET | `/api/v1/workspaces/{workspaceId}/webhook-deliveries/{deliveryId}` | `getWebhookDelivery` |
| GET | `/api/v1/workspaces/{workspaceId}/webhooks` | `getWebhooks` |
| GET | `/api/v1/workspaces/{workspaceId}/webhooks/{endpointId}/deliveries` | `getWebhookDeliveries` |

## 11. 核对与维护

查看运行中 PM 服务的合同：

```bash
# 1. 完整路径
curl -s http://127.0.0.1:4194/openapi.json | jq -r '.paths | keys[]'

# 2. path 与 operation 数量
curl -s http://127.0.0.1:4194/openapi.json \
  | jq '{paths: (.paths | length), operations: ([.paths[] | to_entries[] | select(.key | IN("get","post","put","patch","delete"))] | length)}'

# 3. 工作树合同检查
pnpm contracts:check

# 4. 公共文档链接检查
pnpm check:docs
```

修改接口时：

1. 先改路由和 `packages/contracts/src/openapi.ts` 中的合同定义。
2. 不要手改 `docs/contracts/openapi.yaml` 或生成客户端；运行生成器重新生成。
3. 更新受影响的前端调用方和测试。
4. 运行 `pnpm contracts:check`、受影响的类型检查/测试；文档变更运行 `pnpm check:docs`。
5. 若公共入口 `3224` 需要体现新接口，先构建并重启对应服务，再核对实际 `/openapi.json`；不要把临时端口成功当成已部署。

### 已知不一致

- OpenAPI 不是 PM 服务的全量路由清单：`/core/*` 源码有 25 个路由，OpenAPI 只建模 3 个；另有 5 个 Agent 面向路由和 1 个 `/api/v1/internal/*` 服务间路由未写入公开合同。
- 2026-11-25 核对：工作树生成合同为 174 paths / 187 operations；当时运行中的 `4194` 返回 173 / 186，缺少 `GET /api/v1/workspaces/{workspaceId}/projects/{projectId}/product-roadmap/design/{versionId}`。这类差异通常表示运行实例尚未按当前工作树重建，不能把旧进程结果当成源码合同。
- OpenAPI 与源码的数量均为生成/登记结果；以 `pnpm contracts:check` 和实际 `/openapi.json` 的核对结果为准，不在本文固定宣传历史数量。
