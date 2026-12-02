# AGENTS.md

Slate 是本机单人、开箱即用的人机协同看板（pnpm Monorepo：React 19 + Vite / Fastify + `node:sqlite` / 本地多 CLI Agent 接入）。
本文件是开发 **Slate 仓库本身** 的规则入口；运行时卡片协作规范见 `skills/slate-card/SKILL.md`。

## 环境与常用命令

- 包管理器与运行时：`pnpm@9.x`、`Node >=22.18 <23`（禁止使用 `npm` / `yarn`）。
- 启动本地全套服务：`pnpm start:local`（仅 API + Web：`pnpm dev`）
- 全量质量门禁（提交前必跑）：
  ```sh
  pnpm check   # 依次执行 lint (Biome) + typecheck + test
  pnpm build
  ```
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
- `apps/agent`（`@slate/agent`）：本地 CLI 驱动（`codex` / `claude-code` / `antigravity`）、事件循环与隔离工作区。
  - 仅通过各工具官方支持的 CLI 接口调用未修改二进制；**严禁**读取、提取或转发 OAuth Token 等本地凭据，不得将其包装为对外裸模型代理。
  - 禁止在代码中硬编码个人本机绝对路径（如 `/Users/...`）。
- `apps/web`（`@slate/web`）：React 19 + Vite 前端，同样仅绑定 `127.0.0.1`。

## 代码设计原则

- **局部性优先于过度 DRY**：相关逻辑就近内聚；容忍 2～3 处简单样板，不为此跨文件抽通用基类或高阶封装（如各 CLI 驱动保持独立自洽）。
- **显式优于隐式**：坚持显式路由、显式传参与显式登记，不引入隐式目录扫描、反射或黑盒魔法。
- **直白扁平优先于巧妙精炼**：优先早返回、平铺 `if/else` 与语义化中间变量；避免嵌套三元与晦涩链式一行流，保证人类几秒内可完成 Review。
- **极简可抛弃（YAGNI）**：不为假设的未来需求预留工厂/策略/空壳分层；单文件过长时按**独立业务职责**做扁平拆分，而非按抽象层级切碎。
- **契约与验证先行**：先以 `@slate/contracts` 强类型建模，再靠自动化测试守住行为边界。

## 执行护栏

### Always
- 遵循 `tsconfig.base.json` 严格模式（`strict`、`noUncheckedIndexedAccess`），避免无依据的 `any` 或静默吞错。
- 改动逻辑或边界行为时补充/更新对应单测；改动表结构或核心协同规则时同步更新 `docs/architecture.md`。
- 完成改动前运行 `pnpm check` 与 `pnpm build` 验证通过。

### Ask First
- 新增第三方依赖包。
- 破坏性修改 `@slate/contracts`、HTTP API 或数据库结构。
- 放宽 `127.0.0.1` 仅本机监听或单人安全模型。

### Never
- 修改 `.env`、`.local/`、`_previews/` 或已提交的历史 SQL 迁移文件（`001`–`003`）。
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
- 卡片运行时 Agent 协作说明：`skills/slate-card/SKILL.md`
- 定时自动优化进度与护栏：`docs/hourly-polish-log.md`
