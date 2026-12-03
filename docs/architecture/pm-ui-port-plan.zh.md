# PM 前端可移植化与 T3 Code 交付计划

日期：2026-11-24
状态：P0–P3 首批已执行（项目列表 + 仪表盘，2026-11-24）；成员目录/文档工作台/详情页按阻塞项未启动
目标：把 v4 的 PM 展示层整理成可被 T3 Code（`Dovspace-test`）复用的最小集合。源侧只做抽取、适配和交付，不改 PM 业务规则与宿主。
关联：目标仓任务见 `Dovspace-test` 的 `docs/internals/18_pm.md`；本文件只记录 v4 侧工作。

## 1. 范围

### 1.1 本计划负责

- 纯视图模型与受控视图契约。
- 目标需要的受控视图、共享 blocks 及其 CSS。
- 脱离 v4 服务端的 fixture/Storybook 渲染入口。
- 每个导出单元的 `PORT.md`、文件清单、源 commit 和已知缺口。

### 1.2 本计划不负责

- `apps/server/pm`、`packages/{application,domain,infrastructure,pm-core,contracts}`。
- `apps/web/src/features/pm/service` 与 `features/pm/markdown` 的宿主实现。
- 认证、成员、团队、邀请、PostgreSQL、outbox、文件 watcher。
- `/lab/pm` 的多版本与 fixture 页面；它们只作为视觉参考。
- 目标仓的路由、账号、SQLite/Effect 服务和 AGPL 许可证切换。

### 1.3 最终效果与移植方式

最终效果：目标仓 `/pm` 下保留 v4 的页面层级、区域划分、集合/详情结构、导航和主要交互；视觉先使用目标仓的 token 与基础件；数据、命令和权限由目标仓现有 RPC/SQLite 服务提供。v4 的 Fastify、PostgreSQL、认证和文件核心不进入目标。

| 层 | 方式 | 说明 |
| --- | --- | --- |
| 受控视图与纯模型 | 复制 + 适配 | 保留组件树、页面分区和交互；替换 i18n、UI 原语、blocks、router 回调和 CSS token |
| 宿主与数据 | 重写 | 目标仓 `PmHostAdapter` + `PmService`；不复制 React Query、REST、auth、命令恢复 |
| 文档/多用户/重页面 | 暂不复制 | 先定 SQLite/文件权威和多用户授权，再决定自研还是移植 |

“结构不变”的边界：页面层级、区域划分、列表/看板/详情结构、字段分组和操作入口不变；允许替换基础控件、CSS、文案 API、路由回调和缺失字段的空态。不要为了复用复制 v4 的页面壳、Query 缓存、命令恢复或账号流程。

移植不是一次性打包：每个页面包单独复制、单独适配、单独验收；目标仓保留上一版原生页面作为回退，直到新页面通过 fixture + 浏览器流程。

## 2. 事实与边界

| 事实 | 证据 | 结论 |
| --- | --- | --- |
| 展示层已与宿主解耦 | `apps/web/src/views/pm` 约 42k 行；`useQuery`、`fetch(`、`WebSocket`、`ProjectManagementClient` 搜索结果为零；仅 2 个文件 import `react-router` | 受控视图可作为移植主体 |
| 宿主层不可移植 | `apps/web/src/features/pm/service` 约 21k 行：79 处 `./pm-service`、21 处 `@tanstack/react-query`、87 处 `react-router` | 不进入导出集 |
| 服务端不可移植 | `apps/server/pm` 36 处 Fastify、45 处 `pg`；`pm-core` 使用 `node:fs`、watcher、CAS | 只作为行为规格 |
| 产品只用部分受控视图 | `/pm` 主要复用 dashboard、project collection、member directory；`/lab/pm` 保留多版本与 fixture | 只导出目标需要的单一 variant |
| 目标已有原生第一版 | `Dovspace-test` 的 `feat/pm`（`d9904a8d6d`）已有 `PmService` + SQLite/Effect CRUD | 不搬 v4 的 Fastify/PostgreSQL 宿主 |

## 3. 导出单元

粗略闭包包含 CSS/测试，实际复制时按 target 侧需要裁剪。

| 单元 | 源入口 | 粗略闭包 | 处理 |
| --- | --- | --- | --- |
| 契约与模型 | `views/pm/controlled-contracts.ts`、`apps/web/src/lib/*-model.ts` | 契约 200+ 行；模型约 0.8k | 直接抽取 |
| 项目列表 | `views/pm/project-collection.tsx` | 22 files / 1.4k | 第一优先 |
| 仪表盘 | `views/pm/dashboard.tsx` | 43 / 6.7k | 第二优先 |
| 任务集合 | `components/blocks/work-items-views.tsx` | 20 / 2.7k | 目标需要日历/甘特/树/图时再导出 |
| 任务详情 | `views/pm/issue-detail.tsx` | 46 / 6.9k | 默认参考；目标可自研 |
| 项目详情 | `views/pm/project-detail.tsx` | 45 / 7.1k | 默认参考；目标可自研 |
| 成员目录 | `views/pm/member-directory.tsx` | 58 / 7.5k | 阻塞于目标多用户授权模型 |
| 文档工作台 | `features/pm/markdown/page.tsx` | 187 / 24.6k | 阻塞于 SQLite 行/文件权威决策 |
| 产品宿主 | `features/pm/service/pm-pages.tsx` | 271 / 35.7k | 不导出 |

## 4. 任务分解

### P0 基线与出处

- [x] 固定基线：记录 `git rev-parse HEAD`、分支和日期；本计划以 `4c48a57` 为基线。已记录 `4c48a57d8ba9936b6b2fd57aa0fef63041be5489`（`main`，2026-11-22），提取日期 2026-11-24。
- [x] 确认许可证与出处：v4 为 AGPL-3.0-only；目标仓将切换为 AGPL-3.0-only；每个导出单元附带 `SOURCE.md`。
- [x] 约定复制方式：目标仓内复制并记录出处；不添加 workspace 依赖、submodule 或跨仓 import。导出目录内仅相对导入与已声明 npm 依赖。
- [x] 冻结目标适配器契约：`ControlledIssueRecord`、`ProjectCollectionRecord`、`DashboardViewProps` 作为唯一 view contract。
- [x] 建立导出清单：文件路径、导出符号、目标路径、负责人。见 `apps/web/src/pm-views-port/MANIFEST.md`，由 `scripts/check-pm-port.mjs` 校验。

### P1 抽取纯模型

- [x] 将 `apps/web/src/lib/work-items-model.ts`、`schedule-view-model.ts`、`data-table-model.ts`、`filter-model.ts`、`grouped-items-model.ts`、`schedule-date-utils.ts` 收敛到 `pm-view-model/` 或等价目录。导出侧为 `apps/web/src/pm-views-port/lib/`，含 canvas/日程依赖闭包。
- [ ] 将 `views/pm/controlled-contracts.ts`、`people-controlled-contracts.ts`、`project-collection-contracts.ts` 作为契约层。`controlled-contracts.ts`、`project-collection-contracts.ts` 已导出；`people-controlled-contracts.ts` 随成员目录阻塞未导出。
- [x] 去掉 `@/` alias；改为包内相对导入或显式 exports。
- [x] 确保只依赖 TypeScript/React 类型与已声明的基础库，不 import 宿主模块。外部依赖仅 React、lucide、Radix、xyflow、cva、clsx、tailwind-merge。
- [x] 加只读编译检查和导出符号清单。`tsconfig.json` + `MANIFEST.md` + `scripts/check-pm-port.mjs`。

### P2 适配展示层

- [x] i18n：91 处 `useI18n()` 改为 `usePmCopy()` 或显式 `copy` prop；禁止 `@/lib/i18n-provider`。导出闭包内 25 处已替换；未导出页面保持原样。`lib/pm-messages.ts` 仅保留 157 个库文案 key（含 `runtimeStatus.*`、错误分类与 canvas/schedule 动态 key）。
- [x] UI 原语：26 个 `@/components/ui/*` 模块映射到目标 `components/ui` 或 `PmUiKit`；登记缺口（如 `segmented`）。导出闭包使用 18 个适配文件，指向 `radix/*`；`segmented` 未使用。
- [x] blocks：20 个 `@/components/blocks/*` 模块按闭包逐个移植；保留 CSS module，登记 token 映射。
- [x] 路由：移除 `issues-views.tsx` 与 `hour-calendar-fixture.tsx` 的 `react-router`；改由 props 注入 `navigate`/`back`。两者未进入导出集；导出集无 `react-router`。
- [x] fixture harness：只依赖静态 props，能脱离 v4 服务端渲染。`fixture/` 独立 Vite 入口，无 alias、代理或 Provider。
- [x] 视觉基线：浅/深色、宽屏/390px 截图，作为目标仓验收参考。见 `docs/architecture/assets/pm-ui-port/`。

### P3 页面包

- [x] 项目列表（22 files / 1.4k）：先导出，验证 i18n、UI、CSS、路由适配链路。`views/pm/project-collection*` + 3 个 surface + 4 个 CSS module。
- [x] 仪表盘（43 / 6.7k）：复用项目列表的数据与适配器。`views/pm/dashboard.tsx` + `controlled-presentation` + 4 个 variant CSS。
- [ ] 任务集合 + 日程模型（20 / 2.7k）：仅在目标决定增强日历/甘特/树/图时导出。目标未决定，未启动。
- [ ] 成员目录（58 / 7.5k）：阻塞于目标多用户授权模型，不启动。
- [ ] 任务/项目详情（46 / 6.9k、45 / 7.1k）：先判定目标自研还是移植；默认只作参考。契约保留，组件未导出。
- [ ] 文档工作台（187 / 24.6k）：阻塞于 SQLite 行/文件权威决策，不启动。

每个页面包的退出条件：`PORT.md` 完成、fixture 可渲染、只保留一个 variant、没有宿主 import。首批两个页面包保留产品自身的 variant 开关（`cover`/`browse`/`table`/`compact`、`dashboard1`–`dashboard4`），不复制 `/lab/pm` 多版本；fixture 覆盖默认 variant，其余 variant 已渲染核对。

### P4 交接

- [x] `PORT.md` 模板：源 commit、文件清单、导出 API、已改 import、已知缺口、fixture 命令、验收状态。
- [x] 交付物：一个可复制的目录或压缩包；目标仓不依赖本仓即可构建。目录 `apps/web/src/pm-views-port/`，含独立 `package.json`/`tsconfig.json`/fixture。
- [ ] 交接评审：目标仓按 `docs/internals/18_pm.md` 的 backlog 逐项接收。目标仓侧动作，本仓不代替。
- [x] 更新本文件的状态与基线。

### 实施记录（2026-11-24）

| 项 | 结果 |
| --- | --- |
| 导出目录 | `apps/web/src/pm-views-port/`（120 个非文档文件） |
| 契约/清单 | `PORT.md`、`SOURCE.md`、`MANIFEST.md` |
| 守卫 | `node scripts/check-pm-port.mjs`（根 `package.json` 是 OpenHands 审查过的 host build input，不为其改脚本入口） |
| 编译 | 导出目录独立 `tsc -p tsconfig.json` 通过；`apps/web` 全量 typecheck 通过；`/tmp` 隔离副本安装声明依赖后 typecheck + build 通过 |
| fixture | `pnpm exec vite --config fixture/vite.config.ts`（端口 4328）独立渲染；隔离副本同样构建并渲染 |
| 浏览器 | Chromium：8 个 variant、zh-CN/en、浅/深色、1365/390px，无控制台错误，390px 无横向溢出 |
| 视觉基线 | `docs/architecture/assets/pm-ui-port/*.png` |

## 5. 验收标准

- [x] 导出集在 `rg "useQuery|fetch\\(|WebSocket|ProjectManagementClient|@/features|@/providers|react-router"` 下为零。由 `scripts/check-pm-port.mjs` 持续校验。
- [x] 导出集能在只安装声明依赖的环境中通过 `tsc --noEmit` 或等价构建。已在 `/tmp` 隔离副本执行 `pnpm install`（仅 `package.json` 声明依赖）+ `tsc -p tsconfig.json` + `vite build`，均通过。
- [x] fixture 能在无服务端、无认证的情况下渲染全部导出页面。独立 Vite 入口渲染项目列表与仪表盘全部 variant。
- [x] 每个页面包提供结构清单（区域、列、字段分组、操作入口），并与 fixture 对照通过。见 `PORT.md`。
- [x] 文件清单与实际导出文件一致。`MANIFEST.md` 与目录双向比对。
- [x] 已知缺口（UI 原语、CSS token、字段缺失）全部登记，不静默降级。见 `PORT.md` “Known gaps”。

## 6. 风险与边界

- **UI primitive 不兼容**：v4 的 `@pm/ui` 是 Radix/原生风格，目标是 Base UI；需要 API 映射，不能只做路径替换。
- **i18n 语义**：v4 是 `t(zh, en)`，目标是 `gt-react`；业务字符串不能机翻，按页面逐条核对。
- **CSS/token 漂移**：v4 的 `theme.css` 与目标 token 不同；CSS module 随视图移植，但变量按目标主题映射。
- **variant 膨胀**：只导出目标需要的一套；不复制 `/lab/pm` 的多版本。
- **许可证与出处**：目标仓计划切为 AGPL-3.0-only；在切换完成前，复制文件保持隔离并带 `SOURCE.md`。
- **不要重构源业务**：`features/pm/service`、`pm-markdown`、`pm-core`、`apps/server/pm` 是行为规格；为移植而重构它们不会降低目标侧成本。

## 7. 交付顺序

1. P0 基线与出处。
2. P1 纯模型与契约。
3. P2 i18n/UI/blocks/router 适配。
4. P3 项目列表 → 仪表盘 → （可选）任务集合 → 其余页面。
5. P4 交接评审，目标仓按自己的 backlog 接入。

目标仓的任务、映射规则和验收不在本文件重复维护；以 `Dovspace-test` 的 `docs/internals/18_pm.md` 为准。
