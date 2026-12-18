# Agent 驱动接入规范

本文档面向希望为 Slate 接入新本地 CLI Agent（如 Gemini CLI、OpenCode、Cursor CLI、Amp 等）的贡献者，约定驱动抽象边界、安全红线、全链路触点与测试验收标准。

目前 Slate 内置了 4 个驱动样本可供直接对照参考：

- `apps/agent/src/drivers/pi-agent.ts`（推荐首选参考：结构最清晰，涵盖 `--mode json` 流式解析、stdin 投递、`--approve` 项目信任与免读凭据的模型列表探测）
- `apps/agent/src/drivers/codex.ts`（支持 `device_flow` 设备授权登录流的参考）
- `apps/agent/src/drivers/claude-code.ts`（支持 `streamPartial`、`addDirs` 与 JSON 鉴权输出解析的参考）
- `apps/agent/src/drivers/antigravity.ts`（命令行参数投递 Prompt 与落盘日志脱敏的参考）

---

## 一、设计原则与安全红线

1. **仅调用官方未修改 CLI**：严禁读取、提取、解析或转发本机 OAuth Token / Refresh Token 等私密凭据，不得将本地 CLI 包装为对外裸模型代理。登录态检查应优先调用 CLI 自带状态命令或只检查凭据文件存在性与 `mtime/size` 指纹。
2. **禁止硬编码本机路径**：探测可执行文件一律使用 `apps/agent/src/drivers/types.ts` 提供的 `findExecutable()`，允许通过 `<DRIVER>_BIN` 环境变量覆盖，并兼顾 macOS / Linux / Windows（`.cmd` / `.exe`）。
3. **保持各驱动独立自洽**：不抽继承基类、不引入隐式目录扫描或动态插件机制。各 CLI 在参数拼接、鉴权协议、流式 JSON 状态机与退出归因上的差异全部内聚在各自的 `apps/agent/src/drivers/<driver>.ts` 中；无业务分支的底层原语复用 `drivers/types.ts`。
4. **驱动 ID 命名约束**：必须为小写安全 slug，匹配 `/^[a-z0-9][a-z0-9_-]{0,63}$/`（如 `pi-agent`、`gemini-cli`、`opencode`）。该 ID 会直接用于 Git 分支名（`slate/<cardShort>/<driver>-<actorShort>`）、本机凭据文件名（`agent-<driver>-<agentId>.json`）以及 SQLite `015_relax_driver_check.sql` 的结构校验。
5. **数据库零迁移**：自 `015_relax_driver_check.sql` 起，`agents.driver` 与 `card_agent_runs.driver` 已放宽为上述 slug 结构约束，精确白名单单一收敛在 `@slate/contracts`，**新增驱动无需再写 SQL 迁移**。

---

## 二、`CliDriver` 接口与行为契约

每个驱动只需实现 `apps/agent/src/drivers/types.ts` 中定义的 6 个核心成员：

```ts
export interface CliDriver {
  readonly type: DriverType;
  readonly authMode: AuthMode; // 'device_flow' | 'local_session' | 'api_key' | 'none'
  binaryPath(): string | null;
  checkAuth(signal: AbortSignal, options?: { force?: boolean }): Promise<AuthCheckResult>;
  startDeviceLogin?(signal: AbortSignal, onOutput: (chunk: string) => void): Promise<{ code: number | null }>;
  parseDeviceOutput?(output: string): { verificationUri: string; userCode: string } | null;
  run(options: DriverRunOptions): Promise<DriverRunResult>;
}
```

### 实现要点

- **`binaryPath()`**：返回当前本机可用的可执行文件路径，未安装时返回 `null`（`detectInstalledDrivers()` 据此决定是否自动探测接入）。
- **`checkAuth(signal, options)`**：
  - 优先支持凭据文件 `mtime/size` 与环境变量存在性的指纹缓存（避免每 10 秒心跳重复起子进程），当 `options?.force` 为 `true` 时强制刷新；
  - 若执行期捕获到 401 / 令牌过期（`runtimeAuthFailure`），可在检测到凭据目录 `mtime` 更新后自动清零恢复。
- **`run(options)`**：
  1. **工作区与 `PATH` 注入**：通过 `baseEnv(options.binDir, extraEnvKeys)` 构造受控环境变量（仅白名单透传 CLI 所需环境变量，并将 `options.binDir` 置入 `PATH` 首位以注入卡片专用 `slate` CLI），通过 `spawnCli()` 启动子进程（兼容 Windows `.cmd`/`.bat` 与 POSIX 进程组）。
  2. **Prompt 投递**：优先通过 `stdin` 管道投递（`child.stdin.end(options.prompt)`），避免超长 Prompt 触发命令行长度上限；若 CLI 仅支持参数传参，落盘 `options.recordFile` 时必须对 Prompt 做脱敏摘要（参考 `antigravity.ts`）。
  3. **非交互权限与只读辅助目录**：按需响应 `options.skipPermissions`（卡片执行与项目助手会传入 `true`，用于跳过非交互审批/项目信任弹窗，例如 Pi 的 `--approve`、Claude Code 的 `--dangerously-skip-permissions`）与 `options.addDirs`（如 CLI 支持暴露额外只读目录）。
  4. **会话捕获与续跑退化**：收到会话 ID 时立即回调 `options.onSessionStarted(sid)`；若传入 `options.sessionId` 但续跑失败（如会话文件不存在/已清理），必须将 `result.resumeUnavailable = true`，以便 `AgentLoop` 自动降级为新会话重跑。
  5. **流式进度与步骤上报**：将流式文本、工具调用和阶段回复映射至 `onDelta`、`onActivity`、`onStep`（工具名优先复用 `classifyToolStep()` / `classifyCommandStep()`），并将纯解析函数 `export` 出来以便无子进程单测直测。
  6. **失败与鉴权识别**：注意部分 CLI 在 JSON 模式下即使发生模型/鉴权错误也可能以 `exitCode = 0` 退出，务必同时检查流式结束事件中的错误状态；仅在 `!result.aborted && (code !== 0 || !result.completed)` 时扫描 401 / 未登录错误（避免正常完成时回复正文提及 "401" 被误判为登录失效）。
  7. **中断清理与记录落盘**：监听 `options.signal` 调用 `killProcessTree(child)`；开始与结束时使用 `atomicJson(options.recordFile, ...)` 写入执行记录。

### 可直接复用的底层工具（`apps/agent/src/drivers/types.ts`）

| 工具函数 | 职责 |
| --- | --- |
| `findExecutable(candidates, pathNames)` | 跨平台查找可执行文件（自动过滤目录与不可执行文件，兼容 Windows `.exe/.cmd/.bat`） |
| `baseEnv(binDir, extraKeys)` | 构造最小安全子进程环境并前置注入 `slate` CLI `binDir` |
| `spawnCli(bin, args, options)` | 跨平台启动子进程（处理 Windows `.cmd` 转义与 POSIX `detached` 进程组） |
| `killProcessTree(child)` | 中止或超时时递归清理子进程树 |
| `stripAnsi(text)` | 剥离终端 ANSI 颜色转义序列 |
| `detectAuthFailure(text, label, hint)` | 通用 401 / Token 过期 / 未登录文本识别 |
| `classifyCommandStep` / `classifyToolStep` | 将命令行与常见工具调用归类为看板步骤轨迹（含 `slate <subcmd>` 识别） |

---

## 三、全链路接入清单

新增一个驱动通常只需修改以下 4–5 处（其余看板页面、事件循环、项目助手、`slate` CLI 与 SQLite 均已泛型化，无需改动）：

### 1. 共享契约（必改）
- 文件：`packages/contracts/src/shared.ts`
- 操作：在 `driverTypeSchema` 中添加新驱动 ID，并在 `driverLabels` 中补充展示名（TypeScript 会借此在全仓自动检查穷尽性）。

### 2. 驱动实现与显式注册（必改）
- 新增文件：`apps/agent/src/drivers/<driver>.ts`
  - 实现并导出 `create<Name>Driver(): CliDriver` 及纯参数/流式/鉴权解析函数。
- 修改文件：`apps/agent/src/drivers/index.ts`
  - 在 `DRIVER_SPECS: Record<DriverType, DriverSpec>` 中显式登记：
    - `create`：驱动工厂函数
    - `cliCommand`：本机命令名（用于未探测提示）
    - `skillDir`：该 CLI 识别的项目技能目录（如 `.agents/skills/slate-card`、`.claude/skills/slate-card`、`.pi/skills/slate-card`）
    - `guideFile`：隔离工作区中生成的引导文件名（如 `AGENTS.md`、`CLAUDE.md`）
  - 登记完成后，`detectInstalledDrivers()`、`apps/agent/src/workspace.ts`（技能写入与 `.git/info/exclude` 自动防污染）和 `apps/agent/src/multi.ts` 会自动生效，无需再手动改这些文件。
- 按需修改：`apps/agent/src/drivers/types.ts`
  - 若新 CLI 的内置工具名或鉴权报错文案超出通用词表，在 `classifyToolStep()` 或 `detectAuthFailure()` 补充映射。

### 3. API 领域规则（仅特殊鉴权模式需改）
- 文件：`apps/api/src/domain/agents.ts`
- 操作：新驱动默认使用 `local_session`（心跳上报也会同步真实 `authMode`）。**仅当**新驱动支持 `device_flow` 设备授权登录流时，需要更新 `defaultAuthModeForDriver()` 与 `validateVerificationUri()` 的官方验证 URL 白名单。

### 4. 前端品牌图标与配套文案（必改）
- 文件：`apps/web/src/BrandMarks.tsx`
  - 在 `DriverGlyph` 中补充新驱动的 16×16 SVG 或本地图标资源（若引入第三方图标，需同步记录至 `apps/web/public/third-party-notices.txt`）。
- 配套文案更新：
  - `apps/web/src/i18n/zh-CN.ts` 与 `apps/web/src/i18n/en.ts`（`agent.redetectNone`、`agent.emptyDesc`）
  - `cli/bin/slate.mjs` 与 `scripts/dev-up.mjs`（`--drivers` 示例与启动 Banner）
  - `README.md`、`README.en.md`、`docs/architecture.md`（支持的 Agent 列表）

---

## 四、测试与提交验收

1. **新增驱动独立单测**：新建 `apps/agent/test/<driver>-driver.test.ts`（不要无限追加到 `drivers.test.ts`），至少覆盖：
   - `DRIVER_SPECS` 注册与参数构造（含环境变量与 `--session` / 权限跳过参数）；
   - 登录状态输出解析与鉴权失效识别；
   - 流式 JSON 事件解析（会话 ID、增量文本、工具步骤、错误终态）；
   - 使用轻量 Mock CLI 脚本端到端验证 `run()`：正常完成、正常完成时正文含 `401` 不误报鉴权失败、异常/401 捕获并联动 `checkAuth()`、`resumeUnavailable` 标记。
2. **工作区与契约单测**：
   - 在 `packages/contracts/test/contracts.test.mjs` 增加新驱动合法性断言；
   - 若新驱动使用了新的 `skillDir` 或 `guideFile`，在 `apps/agent/test/workspace.test.ts` 补充技能落盘与 `.git/info/exclude` 断言。
3. **本机实测与全量门禁**：
   ```sh
   pnpm check   # Biome lint + 全工作区 typecheck + 全部单测
   pnpm build   # 全量构建
   ```
   本地启动看板后，可使用 `slate --drivers <driver>`（或仓库内 `pnpm --filter @slate/agent start -- --driver <driver>`）验证真实 CLI 探测、登录态展示、单卡执行与会话续跑。
4. **提交 PR**：遵循英文 Conventional Commits（如 `feat(agent): add <driver> cli driver`），并在 PR 说明中附上本机真实 CLI 版本与测试截图或输出摘要。
