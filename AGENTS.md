# AGENTS.md

Slate 是本机单人、开箱即用的人机协同看板（pnpm Monorepo：React 19 + Vite / Fastify + `node:sqlite` / 本地多 CLI Agent 接入）。
本文件是开发 **Slate 仓库本身** 的规则入口；运行时卡片协作规范见 `skills/slate-card/SKILL.md`。

## 环境与常用命令

- 包管理器与运行时：`pnpm@9.x`、`Node >=24.4`（开发与 CI 基线为 Node 26 LTS；禁止使用 `npm` / `yarn`）。
- 启动本地全套服务：`pnpm start:local`（仅 API + Web：`pnpm dev`）
- 质量门禁（提交前必跑）：
  ```sh
  pnpm check   # 依次执行 lint (Biome) + typecheck + test（各包并行）
  ```
- 按需构建（仅改动涉及 `apps/api` / `apps/web` / `packages/contracts` 打包边界时运行，纯改 `apps/agent`、测试或文档无需跑全量 `build`）：
  - API：`pnpm --filter @slate/api build`
  - Web：`pnpm --filter @slate/web build`
  - 全量：`pnpm build`
- 格式化与自动修复：`pnpm format`（基于根目录 `biome.json` 与 `.editorconfig`）
- 定向单测：
  - API：`pnpm --filter @slate/api test`
  - Agent & `slate` CLI：`pnpm --filter @slate/agent test`
  - 端到端（改动核心交互/路由时运行）：`pnpm test:e2e`

## Monorepo 分层与依赖边界

- `packages/contracts`（`@slate/contracts`）：纯 Zod Schema 与共享类型层。**严禁**依赖 `apps/*`；涉及前后端或 Agent 协议变更时先改此处。
- `apps/api`（`@slate/api`）：Fastify + `node:sqlite` 单体服务。
  - 默认仅绑定 `127.0.0.1`（单人本机安全边界）。
  - 数据库迁移只增不改：新增 `apps/api/src/db/00X_*.sql` 后，**必须同步登记到 `apps/api/src/db/migrate.ts` 的 `migrationNames`**。
- `apps/agent`（`@slate/agent`）：本地 CLI 驱动（`codex` / `claude-code` / `antigravity` / `pi-agent`）、事件循环与隔离工作区。
  - 仅通过各工具官方支持的 CLI 接口调用未修改二进制；**严禁**读取、提取或转发 OAuth Token 等本地凭据，不得将其包装为对外裸模型代理。
  - 禁止在代码中硬编码个人本机绝对路径（如 `/Users/...`）。
- `apps/web`（`@slate/web`）：React 19 + Vite 前端，同样仅绑定 `127.0.0.1`。

## 代码设计原则

- **局部性优先于过度 DRY**：相关逻辑就近内聚；容忍 2～3 处简单样板，不为此跨文件抽通用基类或高阶封装（如各 CLI 驱动保持独立自洽）。
- **显式优于隐式**：坚持显式路由、显式传参与显式登记，不引入隐式目录扫描、反射或黑盒魔法。
- **直白扁平优先于巧妙精炼**：优先早返回、平铺 `if/else` 与语义化中间变量；避免嵌套三元与晦涩链式一行流，保证人类几秒内可完成 Review。
- **极简可抛弃（YAGNI）**：不为假设的未来需求预留工厂/策略/空壳分层；单文件过长时按**独立业务职责**做扁平拆分，而非按抽象层级切碎。
- **单人本机复杂度预算（反过度防御）**：牢记本机单人低并发前提，拒绝为理论级极小概率事件编写复杂兜底（如 UUID 碰撞重试、手写 LRU 缓存 + 跨组件清理回调、本机 SQLite 小表微秒级查询微优化）。优先用框架原生能力替代手写状态机（如 React 切换实体用条件挂载或 `key` 重挂载自动重置状态，禁止手写一堆 `useEffect` 复位或 `seqRef` 竞态计数器）。
- **单一真相源**：业务路由与契约校验的唯一真相源在 `@slate/contracts` 与 `apps/api`；前端只做交互层最小必要校验与可读摘要，禁止镜像复制后端完整决策树。
- **契约与验证先行**：先以 `@slate/contracts` 强类型建模，再靠自动化测试守住行为边界。
- **Prompt 与工具反馈客观陈述，不预设步骤**：编写 Prompt、`skills/`、`slate` CLI 帮助与 API `hint` 时，清晰陈述当前的客观状态、上下文与边界约束，不替 Agent 预设僵硬的操作步骤或任务分流剧本，让模型基于现场事实自主决定下一步。

## 测试分层与组织

- **单元测试按业务域分文件**：按独立业务域组织（如 `cards.test.ts`、`assistant.test.ts`、`loop-concurrency.test.ts`）；单文件超过 ~800 行应按域拆分，禁止无限追加到单一总文件。
- **E2E 只守核心协作主链路**：`tests/e2e/slate.spec.ts` 仅覆盖跨层端到端主流程（建卡 → 唤醒 Agent → SSE 同步 → 决策/评论 → 验收/止停），禁止用完整浏览器 E2E 测试单组件微交互（如 `Escape` 清搜索、连点锁、失败保草稿）。
- **拒绝低价值镜像测试**：禁止编写测前后端常量相等或纯透传包装函数的冗余单测。
- **测试轻量原则**：能直测纯函数就不起 `AgentLoop` / 服务等重型集成架子；多分支优先表格驱动，单次新增测试原则上不超过新增生产代码的 1.5 倍。
- **复用测试工厂**：`CardDetail` / `Project` / `CliDriver` 等大对象优先复用共享工厂函数，只传当前断言关心的字段，不反复手抄全字段样板。

## 执行护栏

### Always
- 遵循 `tsconfig.base.json` 严格模式（`strict`、`noUncheckedIndexedAccess`），避免无依据的 `any` 或静默吞错。
- 收益成本比自检：若为了兜底低频边缘场景需引入 >40 行状态管理、防重入或跨组件胶水代码，优先改用更简单的原生方案，否则放弃不做。
- 改动逻辑或边界行为时按测试分层补充/更新对应单测；改动表结构或核心协同规则时同步更新 `docs/architecture.md`。
- 完成改动前运行 `pnpm check` 验证通过；仅当改动涉及 `apps/api`、`apps/web` 或 `packages/contracts` 打包边界时按需运行对应包的 `build`（跨包协议变更或发版前跑全量 `pnpm build`）。

### Ask First
- 新增第三方依赖包。
- 破坏性修改 `@slate/contracts`、HTTP API 或数据库结构。
- 放宽 `127.0.0.1` 仅本机监听或单人安全模型。

### Never
- 修改 `.env`、`.local/`、`_previews/` 或已提交的历史 SQL 迁移文件（`001`–`009`）。
- 未经明确要求执行 `git push` 或修改非当前任务相关文件。

## Git Commit 规范

使用 **英文 Conventional Commits**：

```text
<type>(<scope>): <concise imperative summary>
```

- `type`：`feat` | `fix` | `refactor` | `perf` | `test` | `docs` | `chore` | `build` | `ci`
- `scope`（推荐）：`api` | `web` | `agent` | `contracts` | `cli` | `e2e` | `docs`
- 示例：
  - `fix(api): strictly parse includeArchived boolean query param`
  - `feat(web): support Escape key to close create card modal`
  - `refactor(agent): remove hardcoded fallback path in codex driver`

## 延伸文档（按需阅读）

- 架构、表结构与协同规则：`docs/architecture.md`
- 新增 Agent 驱动接入规范：`docs/agent-driver-guide.md`
- 卡片运行时 Agent 协作说明：`skills/slate-card/SKILL.md`
- 定时自动优化进度与护栏：`docs/hourly-polish-log.md`
