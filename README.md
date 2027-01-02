# Queengravity's Subjects

**v0.4.6** — Subject Harness, Native Subagent Pane, Fault Isolation & Multi-Account Hub for Antigravity Desktop

[English](#english) | [中文](#中文)

---

## English

`Queengravity's Subjects` adds a Subject Harness patch, floating HUD, and a local-first, zero-LLM subagent router to Antigravity Desktop. v0.4.5 centers on **pure local SQLite closed-loop memory**, **L1/L2 fault separation**, **real-billing-aware routing**, a **pre-dispatch context budget guard**, and **multi-account CLI isolation**.

### 1. Deployment / Installation

#### Requirements

- **Node.js `>=22.12.0`** (uses built-in `node:sqlite`, zero native C++ addons)
- **npm** (ships with Node.js)
- **Antigravity Desktop** on Windows / Linux / macOS

#### Step-by-step

```bash
# 1. Install dependencies and build
npm install && npm run build

# 2. Close Antigravity completely
#    (releases app.asar file locks on Windows/Linux)

# 3. Deploy: patches app.asar with a verified original backup,
#    and syncs the Hub plugin + global rules
npm run deploy

# 4. Reopen Antigravity
```

**Optional standalone plugin / rules sync:**

```bash
npm run hub:plugin:install   # install/apply Hub plugin & AGENTS.md rules
npm run hub:plugin:status    # inspect plugin sync status
npm run patch:check          # verify current patch (drift check)
npm run patch:restore        # restore from the verified original backup
```

**Windows & Linux notes**

- Windows `.cmd`/`.bat` shim quoting quirks are handled automatically.
- Profile isolation resolves `HOMEDRIVE`/`HOMEPATH` on Windows.
- Atomic writes are `EPERM`/`EBUSY`-safe (retry-safe on file locks).

### 2. Routing Architecture (v0.4.5)

**Pure Local SQLite Closed-Loop Memory** — `~/.gemini/antigravity/hub/router-memory.sqlite`

Records task type, peak context, expansion ratio, latency, tool errors, and zero-LLM objective quality scores. No network calls, no LLM judge.

**L1 vs L2 Fault Separation**

- **L1 transient faults** (`429` / `5xx` / timeout) only trigger a short backoff.
- **L2 capability failures** (`context_overflow`, `tool_schema`, `tool_loop`, `max_turns_exhausted`) update EMA capability profiles, extract `<=20`-char `避坑` (pitfall) rules, and trip persistent L2 circuits.

**Calibrated Memory-Priority Fusion & Real-Billing Tags**

- Economic scoring (`isFree`, `costScore`) is owned by the legacy router, backed by user-declared **real-billing tags** set in the HUD: `free_verified`, `paid_subscription`, `paid_payg`. These override catalog `is_free`, so no cost is double-counted.
- Memory contributes non-economic capability (`Q/R/H/L + explore`) with two-regime scaling: it preserves healthy user `providerPriority` drag order, while hard-demoting L2-OPEN (`-260`) and imminent-overflow (`-140`) nodes.

**Context Budget Guard & Compact Routing Card**

- Pre-dispatch **75% predicted-peak check** returns `422 PRECHECK_CONTEXT_OVERFLOW_RISK` with actionable `split_task` / `compress_first` advice.
- The PreInvocation hook injects a `<=200`-token `[Subject Harness 路由卡]` from the local cache in `<5ms`.

**Multi-Account CLI Isolation, `Agy Official` via `agy` CLI (Fixes Official Routing Downgrade Bug) & Adaptive Concurrency**

- **Fixes Official Routing Downgrade Bug via `agy` CLI**: Antigravity Desktop's native `invoke_subagent(Model="pro")` silently downgrades `pro` requests to `gemini-helium-tiered-xhigh` instead of Carbon High. `Agy Official` now executes read-only high-end advisory tickets directly via `agy --mode plan --no-server --model <resolvedModel>` (`AGY_SOLO=1`, tool-free) with fail-closed App/CLI account parity verification, reliably reaching `gemini-4-carbon-high` without triggering Desktop's downgrade bug. Direct code edits remain strictly forbidden; `Agy Official` stays disabled by default and unlocks only on explicit user authorization or loop deadlock.
- **Dynamic Adaptive Concurrency & Cooldown Isolation**: Replaces hardcoded `4/2` Demiurge limits with provider-scaled overhang-safe budgets (default `4` per cloud API provider, scaled by healthy isolated CLI profiles, up to `64`), SQLite v2 AIMD recovery (`inFlight >= 2` floor, 10s burst debounce, `preProbeCap` rollback), and single-model / generic `403` cooldown isolation.
- **CLI Auth Keepalive & Proactive Logout Alerting**: Isolated CLI profiles (`+ Login New Account` + custom naming for WorkBuddy / Qoder / Trae), `CliAuthKeepaliveService` with `credFingerprint` anti-flapping watermark & atomic-rename self-healing, plus proactive 4-surface logout alerts (unthrottled SSE `auth_alert`, HUD red banner, MCP health, and prompt-cache-safe `!AUTH:` routing card line).

### 3. New Global Rules (v0.4.5)

> `npm run hub:plugin:install` automatically installs
> `plugin/antigravity-subagent-hub/rules/AGENTS.md` to
> `~/.gemini/config/plugins/antigravity-subagent-hub/rules/AGENTS.md`.

- **Mode Gates** — `Solo > BOSS > Demiurge / Orchestrator > Auto`
  - **Solo**: direct work.
  - **BOSS**: Web Gemini leads; subagent bash is allowed **only** in BOSS.
  - **Demiurge / Orchestrator**: mandatory Hub MCP delegation; the main agent may run bash, while subagents stay on `acceptEdits`/`plan`.
  - **Auto**: light direct work; project-level work goes through the Hub.
- **Context Overflow Precheck (`422 PRECHECK_CONTEXT_OVERFLOW_RISK`)** — Never blind-retry the same payload; follow the returned `split_task` / `compress_first` advice, or route to a node with a higher safe input cap.
- **Routing Card, L2 Memory & Real-Billing Guard** — Honor `[Subject Harness 路由卡]` safe input caps (`输入<=Xk`) and `避坑` hints; distinguish L1 transient backoff from L2 capability demotion; respect user real-billing tags in the HUD.
- **`Agy Official` Escalation** — Disabled by default and excluded from `auto`/`free_first`; unlock only on genuine deadlock or explicit user authorization, via a read-only `EscalationBriefV1` (`<=3,000` tokens).

### Verification & License

```bash
npx tsc --noEmit
npx vitest run
npm run build
```

MIT License.

---

## 中文

`Queengravity's Subjects` 为 Antigravity Desktop 提供 Subject Harness 补丁、悬浮 HUD，以及本地优先、零 LLM 的子智能体路由。v0.4.5 聚焦：**纯本地 SQLite 闭环记忆**、**L1/L2 故障分离**、**真实计费感知路由**、**派发前上下文预算闸门**与**多账号 CLI 隔离**。

### 1. 部署方法

#### 环境要求

- **Node.js `>=22.12.0`**（使用内置 `node:sqlite`，零原生 C++ 附件）
- **npm**（随 Node.js 安装）
- **Antigravity Desktop**（Windows / Linux / macOS）

#### 分步部署

```bash
# 1. 安装依赖并构建
npm install && npm run build

# 2. 完全关闭 Antigravity
#    （释放 Windows/Linux 上 app.asar 文件锁）

# 3. 部署：以校验过的原始备份修补 app.asar，并同步 Hub 插件与全局规则
npm run deploy

# 4. 重新打开 Antigravity
```

**可选的独立插件 / 规则同步：**

```bash
npm run hub:plugin:install   # 安装/应用 Hub 插件与 AGENTS.md 规则
npm run hub:plugin:status    # 查看插件同步状态
npm run patch:check          # 校验当前补丁（漂移检查）
npm run patch:restore        # 从校验过的原始备份恢复
```

**Windows 与 Linux 说明**

- 自动处理 Windows `.cmd`/`.bat` shim 的引号问题。
- 配置文件隔离会解析 Windows 的 `HOMEDRIVE`/`HOMEPATH`。
- 原子写入对 `EPERM`/`EBUSY` 安全（文件锁冲突可安全重试）。

### 2. 简要路由方案（v0.4.5）

**纯本地 SQLite 闭环记忆** —— `~/.gemini/antigravity/hub/router-memory.sqlite`

记录任务类型、峰值上下文、膨胀倍率、时延、工具错误，以及零 LLM 的客观质量分。无网络调用，无 LLM 评委。

**L1 / L2 故障分离**

- **L1 瞬时故障**（`429` / `5xx` / 超时）仅触发短暂退避。
- **L2 能力故障**（`context_overflow`、`tool_schema`、`tool_loop`、`max_turns_exhausted`）会更新 EMA 能力画像、提取 `<=20` 字的避坑规则，并触发持久化 L2 熔断。

**记忆优先融合与真实计费标签**

- 经济评分（`isFree`、`costScore`）仍由旧路由器主导，依据用户在 HUD 中声明的**真实计费标签**：`free_verified` / `paid_subscription` / `paid_payg`，覆盖目录里的 `is_free`，因此不会重复计费。
- 记忆只贡献非经济的能力维度（`Q/R/H/L + explore`），采用双区缩放：保留用户健康的 `providerPriority` 拖拽顺序，同时硬性降权 L2-OPEN（`-260`）与即将溢出的节点（`-140`）。

**上下文预算闸门与精简路由卡**

- 派发前的 **75% 预测峰值检查**会返回 `422 PRECHECK_CONTEXT_OVERFLOW_RISK`，并给出可执行的 `split_task` / `compress_first` 建议。
- PreInvocation Hook 从本地缓存注入 `<=200` token 的 `[Subject Harness 路由卡]`，耗时 `<5ms`。

**多账号 CLI 隔离、通过 `agy` CLI 修复官方路由降级 Bug 与动态自适应并发**

- **通过 `agy` CLI 解决官方路由降级 Bug**：Antigravity Desktop 原生 `invoke_subagent(Model="pro")` 存在路由降级缺陷，会将 `pro` 槽位静默降级至 `gemini-helium-tiered-xhigh` 而非 Carbon High。`Agy Official` 现通过只读官方 `agy --mode plan --no-server --model <resolvedModel>`（`AGY_SOLO=1` 无工具顾问模式 + App/CLI 账号一致性强校验）直接执行高端顾问工单，绕过 Desktop 槽位降级问题，真实命中 `gemini-4-carbon-high`（依然严格禁止直接改代码，默认禁用，仅在用户口头授权或真实死循环时解锁）。
- **动态自适应并发与冷却隔离**：取消 Demiurge 写死的 `4/2` 并发上限，改为按可用供应商动态扩容（云端 API 默认每家 `4`、CLI 按健康隔离账号数、防悬垂空闲槽计算，全局上限 `64`），配合 SQLite v2 AIMD 恢复记忆（`inFlight >= 2` 门槛、10s 突发防抖、`preProbeCap` 回退）与单模型 / 通用 `403` 冷却隔离。
- **CLI 登录保活与主动掉线告警**：隔离 CLI 多开档案（WorkBuddy / Qoder / Trae）、`CliAuthKeepaliveService`（`credFingerprint` 水印防刷新令牌吊销抖动 + 原子重命名自愈），以及四端主动掉线告警（无节流 SSE `auth_alert`、HUD 红色横幅、MCP 健康视图与零时间戳 `!AUTH:` 路由卡）。

### 3. 新全局规则（v0.4.5）

> `npm run hub:plugin:install` 会自动把
> `plugin/antigravity-subagent-hub/rules/AGENTS.md` 安装到
> `~/.gemini/config/plugins/antigravity-subagent-hub/rules/AGENTS.md`。

- **模式闸门** —— `Solo > BOSS > Demiurge / Orchestrator > Auto`
  - **Solo**：直接动手。
  - **BOSS**：Web Gemini 主导；子智能体 bash 仅在 BOSS 模式下允许。
  - **Demiurge / Orchestrator**：强制走 Hub MCP 委派；主 Agent 可执行 bash，子智能体仅限 `acceptEdits`/`plan`。
  - **Auto**：轻量档直接动手；工程级任务走 Hub。
- **上下文溢出预检（`422 PRECHECK_CONTEXT_OVERFLOW_RISK`）** —— 禁止用同一 payload 盲目重试；按返回的 `split_task` / `compress_first` 建议处理，或改派到安全输入上限更高的节点。
- **路由卡、L2 记忆与真实计费保护** —— 遵守 `[Subject Harness 路由卡]` 的安全输入上限（`输入<=Xk`）与避坑提示；区分 L1 瞬时退避与 L2 能力降权；尊重用户在 HUD 标注的真实计费标签。
- **`Agy Official` 升级** —— 默认关闭且不进入 `auto`/`free_first`；仅在真正死锁或用户明确授权时，通过只读 `EscalationBriefV1`（`<=3,000` token）解锁。

### 验证与开源协议

```bash
npx tsc --noEmit
npx vitest run
npm run build
```

MIT License.
