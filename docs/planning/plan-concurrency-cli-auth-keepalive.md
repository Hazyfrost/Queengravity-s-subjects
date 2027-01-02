# 动态自适应并发、CLI 登录保活与主动掉线告警 — 深度诊断与实施方案

> 状态：已通过 Carbon High（`gemini-4-carbon-high`）评审（CONDITIONAL GO）并合入全部 8 项盲区修正与 4 项 P0 阻塞不变量，正式进入实施阶段。

---

## 一、已实锤的 17 项根因清单

### A. 并发准入、限流与冷却作用域（7 项）

1. **Demiurge 全局并发写死 `4 / 2` + 公平配额双重扣减 Bug**
   - 位置：`src/hub/execution/admissionTracker.ts:59-61,148-153`、`src/hub/index.ts:1586`、`src/hub/taskManager.ts:343-349`。
   - 根因：`DemiurgeAdmissionTracker` 硬编码 `maxConcurrent = 4, maxPerSession = 2`，`index.ts` 构造 `TaskManager` 时未传入动态上限。更严重的是 `freeSlots = max(0, maxConcurrent - totalActive)` 已扣减 `sessionActive`，再拿 `sessionActive >= ceil(freeSlots / activeSessions)` 判定，导致**单活跃会话跑到 50% 容量时即自触发 `503 HUB_SATURATED`**（即使有 7 家空闲供应商）。
2. **分组并发上限被强行截断在 `[1, 3]`**
   - 位置：`src/hub/providerGroups.ts:144-153,254`、`src/hub/providerGroupScheduler.ts:323`。
   - 根因：默认分组仅配 `maxConcurrencyPerProvider: 2`，且 schema 校验将上限强行 clamp 到 `1..3`（连 `4` 都设不进去），也未读取动态学习上限。
3. **已有并发记忆学习失真且是“只降不升”单向棘轮**
   - 位置：`src/hub/execution/apiExecutor.ts:486,537-567`、`src/hub/stateStore.ts:1091-1145`。
   - 根因：
     - 误将普通 **`5xx` 与超时**归类为并发错误并压低并发；
     - 统计活跃数时把 `queued` 任务也计入 `activeForProvider`，虚高并发观测值；
     - 无突发防抖窗口，同一波 4 个并发 429 会在毫秒级内把上限一路压到 `1`；
     - `recordProviderConcurrencySuccess()` 仅累加 `consecutiveSuccesses`，**永远不会将降下去的 `maxConcurrency` 恢复回来**；
     - `workbuddyExecutor.ts` 与 `qoderTraeExecutor.ts` 从未接入并发记忆上报。
4. **`AdaptiveRateLimiter` 独立写死上限且 Key 不一致导致漏报**
   - 位置：`src/hub/quota/rateLimit.ts:159,218-227,391`、`src/hub/execution/apiExecutor.ts:273`、`src/hub/observability/readinessAlerts.ts:237`。
   - 根因：`AdaptiveRateLimiter` 独立写死 `private readonly maxConcurrency = 4`（仅内存态）；`apiExecutor` 以 `${providerId}:${slot.id}` 写入，而 `readinessAlerts` 以 `providerId` 读取，静默 miss。
5. **`providerCooldownFor()` 前缀匹配连坐整家供应商**
   - 位置：`src/hub/orchestrator/adapters.ts:600-621,1002-1034`、`src/hub/orchestrator/workerPool.ts:75`。
   - 根因：`key === pid || key.startsWith(\`${pid}:\`)` 导致 2 个单模型冷却（如 `openrouter_free_2:<model>`）或单个 Key 槽冷却（`${pid}:key:${slotId}`）直接把整家 `openrouter_free_2`（其余 16 个健康 `:free` 模型）标为 `COOLDOWN_429`；另 `defaultMaxConcurrency` 默认为 `1` 且未按账号粒度查学习上限。
6. **`fallbackRouter.ts` 过宽判定 `403` 为全供应商故障**
   - 位置：`src/hub/fallbackRouter.ts:200-213`、`src/hub/execution/apiExecutor.ts:617`。
   - 根因：单个地区受限或 Pro 权限限制的模型返回 `403` 时会触发 `${providerId}:*` 全供应商通配符冷却。
7. **准入检查与 `admission.start()` 原子性待收口**
   - 位置：`src/hub/routes/dispatchRoutes.ts:240`。
   - 根因：需保证 `checkDemiurgeAdmission()` 与 `admission.start()` 之间零 `await` 间隙，防止并发竞态超发。

---

### B. CLI 登录频繁掉线、假性锁死与保活缺失（7 项）

8. **Qoder 异步 DPAPI 预热期误报 `invalid`**
   - 位置：`src/hub/providers/qoder.ts:700-760`。
   - 根因：异步解密尚未完成时 `desktop = undefined`，若 CLI `.auth/user` 不存在则落入 `anyQoderCredentialFileExists()` 直接返回 `status: 'invalid'` 而非 `unverified`，造成假掉线告警。
9. **Qoder 漏解析真实过期字段且桌面过期凭据遮蔽有效 CLI 凭据**
   - 位置：`src/hub/providers/qoder.ts:285,314,569-587,691-698,1266`、`src/hub/providers/accounts.ts:207-215`。
   - 根因：现场解密 `hub/profiles/qoder-cn/default/.auth/user` 证实凭据有效至 `2027-01-31`（`refresh_token` 至 `2027-12-27`），但 `parseQoderAccountRecord()` 漏读 `expire_time` / `refresh_token_expire_time`；`qoderCredentialStatus()` 在 access token 过期但 refresh token 有效时直接判 `expired`；`getAccessCredential()` 优先返回过期桌面凭据；两处过期解析函数重复；另需确保 `getQoderProfilePathOverrides()` 完全隔离宿主桌面 `auth.v1.dat`。
10. **Trae 隔离目录路径不一致 + 忽略 `refreshToken`**
    - 位置：`src/hub/providers/trae.ts:521-526,552` vs `src/hub/providers/accounts.ts:626,686,735`。
    - 根因：`accounts.ts` 读写 `globalStorage/storage.json` 与 `auth.json`，而 `trae.ts` 仅查 `path.join(profileId, 'storage.json')`，导致隔离账号常驻 `missing`；同时 `resolveTraeCredentialState()` 忽略未过期 `refreshToken`。
11. **签到调度 `default` 目录分裂、跨午夜死锁且连坐任务路由**
    - 位置：`src/hub/providers/providerCheckinScheduler.ts:242-247,358-373,417-426`、`src/hub/providerReadiness.ts:127-134`。
    - 根因：`accounts.ts:708-753` 对 `default` 账号运行隔离目录 `hub/profiles/<pid>/default`，但 `profileIdFor()` 对 `default` 返回 `undefined`（读宿主目录）；`due()` 先判 `auth_required` 再判跨日导致跨天永不重试；`getRecords()` 只吐激活账号隐藏非激活多开账号掉线；签到 HTTP 401/403 直接把 CLI 任务执行准入锁死为 `not_logged_in`。
12. **状态快照漏传 `profileId` 且用陈旧签到错误覆盖健康凭据**
    - 位置：`src/hub/providers/providerCheckinSnapshot.ts:24-45,68-74`、`src/hub/routes/routeContext.ts:413,879`。
    - 根因：调用 `getCredentialMtimeMs()` / `getCredentialStatus()` 未传 `profileId`；且当 `!mtimePresent || rec.authMtimeMs === mtime` 时用陈旧 `rec.status === 'auth_required'` 把有效的 `logged_in` 覆盖成 `expired`。
13. **WorkBuddy 粘性 `auth_expired` 死锁（含 `undefined === undefined`）**
    - 位置：`src/hub/workbuddyAuthService.ts:1496-1520`、`src/hub/workbuddyProfiles.ts:485-498`、`src/hub/taskManager.ts:507-519`、`src/hub/execution/workbuddyExecutor.ts:839-846`。
    - 根因：一旦单次失败写入 `auth_expired`，即使后续实时 ACP 探针实测 `connected_verified`，只要 `localAuthStamp` 未变或任一方为 `undefined`，仍被强行驳回回 `auth_expired`。
14. **单账号 `AUTH_REQUIRED` 毒化整家供应商 + 全套 CLI 零保活**
    - 位置：`src/hub/execution/qoderTraeExecutor.ts:302-323`。
    - 根因：单个隔离账号鉴权失败写 3600s 全供应商冷却，阻断同供应商其他健康账号，且成功执行后不清理陈旧 `auth_expired`；Qoder / Trae / WorkBuddy 均无空闲保活与过期前续期守护。

---

### C. 主动掉线告警缺失（3 项）

15. `src/hub/observability/readinessAlerts.ts:27` 缺少 `'auth'` 告警类别，且 `healthRoutes.ts:106`、`routeContext.ts:637` 未传入 `workbuddySources` / `providerCheckins`。
16. `src/hub/routes/healthRoutes.ts:363-417` 缺少绕过节流的上升沿 SSE `event: auth_alert`。
17. `src/hub/memory/routingCard.ts:18,147-164` 在 200-token 硬裁剪前未预留高优先级 `!AUTH:` 告警行。

---

## 二、目标架构与核心不变量

### 1. 统一自适应并发控制器（`src/hub/execution/concurrencyBudget.ts`）

- **唯一事实源**：实时维护精确 `inFlight` 计数（同步 acquire / `finally` release）、物理上限、AIMD 学习上限及全局并发快照。
- **物理上限与按可用供应商动态扩容（含 Carbon 悬垂防毒化修正）**：
  - 禁用 / DeepSeek 禁用 / Agy Official / 未登录 / 全模型或通配符冷却供应商：`effectiveCap = 0`；
  - 云端多槽 API 供应商：默认 **`4`**（可配 `1..16`；多 Key 槽按**健康未冷却 Key 数** `min(maxApiCapPerProvider, 4 * healthyUncooledKeys)` 扩展，绝不把冷却 Key 算入并发）；
  - CLI 隔离多开供应商（`workbuddy-*` / `qoder-*` / `trae-*`）：按**健康已登录隔离账号数**计（单 profile 锁严格 `1`，杜绝同目录并发引发 `PROFILE_BUSY` 与 JSONL 损坏；多开 N 账号贡献 N）；
  - 本地 GPU/VRAM 供应商（Ollama 等）：`1`；
  - **防悬垂空闲槽计算**：`providerFree(p) = isRoutable(p) ? Math.max(0, effectiveCap(p) - inFlight(p)) : 0`，`globalFree = Math.min(Math.max(0, 64 - totalInFlight), sum_p providerFree(p))`（防止单家供应商 AIMD 降权后的在途悬垂请求扣减其他空闲供应商配额）；
  - **全局并发**：`globalCap = routableCount === 0 ? 0 : Math.min(64, sum(effectiveCap(p)))`；当 `globalCap === 0`（等待 DPAPI 预热屏障 `<= 1500ms` 后仍为 0）时返回 `503 NO_ELIGIBLE_PROVIDER`（不误报 `HUB_SATURATED`）。
- **修复公平准入（消除 50% 自限流 + 短时有界等待队列）**：
  - 活跃会话数 `S` 严格只计 `inFlight(s) + queued(s) > 0` 的会话；
  - 单活跃会话可使用 100% `globalCap`；
  - 多活跃会话 `fairCap = Math.max(1, Math.ceil(G / S))`，且当 `globalFree >= 2`（或 `globalFree == 1` 且无欠配额会话排队）时允许工作守恒借用；
  - 微突发进入有界准入队列（快路径 `2–4s`，重路径 `10–15s`，深度 `2 * globalCap`，欠配额会话优先出队），仅队列超时/满队才返 `503 HUB_SATURATED`，避免误触发 `solo_fallback`。
- **并发错误精细分类 + 防抖 AIMD + 恢复探测**：
  - **触发降权（硬前提：`inFlightAtAcquire >= 2`）**：非配额/非日限的 `429`、显式并发超限、上游过载 `503/529`；单并发 `inFlight == 1` 的 RPM 429 只走 `Retry-After` 时间冷却，**绝不压低 AIMD 上限**；
  - **绝不降权**：`401/402/403/404`、普通 `5xx`、单发超时（`inFlight <= 1`）、**Hub 本地准入/锁队列超时**（防止负反馈死亡螺旋）、上下文溢出、工具 Schema/逻辑错误、用户中止。CLI `PROFILE_BUSY` 仅记锁竞争计数并故障转移，不扣减多开物理槽。
  - **AIMD 状态机**（`steady <-> backed_off <-> probing`）：
    - `debounceWindowMs = 10_000` 折叠同波 429；
    - 乘性降级 `nextCap = Math.max(1, Math.floor(Math.min(currentCap, peakInFlightInWindow) * beta))`（`beta = 0.5` 或 `0.75`）；
    - **acquire 阶段打标** `wasSaturated = (inFlightAfterAcquire >= currentCap)` 避免完成态漏计饱和成功；
    - 冷却到期且满载连续成功达标（`saturatedSuccesses >= 3` 或超过 `60m` 无错空闲衰减）后记录 `preProbeCap = currentCap` 并进入 `probing`（`preProbeCap + 1` 金丝雀探测）；满载通过 3 次即晋升，探测失败立刻回退至 **`preProbeCap`**（绝不回跳到降权前旧值，也不二次乘性惩罚）并指数拉长探测间隔（`60s -> 30m`）。
- **SQLite v2 持久化 + 同步镜像**：
  - `src/hub/memory/sqliteAdapter.ts` 升级 `CURRENT_SCHEMA_VERSION = 2`，新增 `provider_concurrency_memory`（含 `config_fingerprint`、`pre_probe_cap`、`updated_at`）与 `concurrency_error_events`（定期裁剪保留 7 天 / 每 scope 500 条）；
  - 同步镜像至 `HubState.providerConcurrencyCaps`（兼容无 `node:sqlite` 环境），启动时迁移旧“只降不升”记录并置 `next_probe_at = now + 60_000`。
- **五闸门统一与冷却隔离（带类型前缀 Key + `min` 解封）**：
  - 统一接入 `DemiurgeAdmissionTracker`、`AdaptiveRateLimiter`（补 `getProviderRollup`）、`ProviderGroupManager`（clamp 放宽 `[1, 16]` 默认 `4`）、`WorkerPool` / `adapters.ts`、`fallbackRouter.ts`（通用单模型 `403` 不再触发 `${pid}:*`）；
  - 冷却 Key 支持显式类型前缀（`prov:${pid}`、`acct:${pid}:${acctId}`、`model:${pid}:${modelId}`，兼容模型名含冒号如 `deepseek/deepseek-r1:free`）；
  - `providerCooldownFor()` 严禁对空数组调用 `.every()`（必须 `length > 0`），且全模型/全账号冷却时解封时间取 **`min(expiresAt)`**（最早恢复成员）而非 `max`。

### 2. CLI 登录根治与低开销保活（`src/hub/providers/cliAuthKeepalive.ts`）

- **唯一目录解析器与最优凭据排序**：在 `src/hub/providers/accounts.ts` 导出 `resolveAuthoritativeProfileDir(hubDir, providerId, accountId)`，统一执行、签到、快照、保活 4 条链路；隔离 `getQoderProfilePathOverrides()` 桌面路径；Trae/Qoder 扫描所有候选文件并按 `valid_access > valid_refresh > unverified > expired`（同级取最新 `expire_time` / `mtime`）选优，严禁命中首个旧文件即短路。
- **`credFingerprint` 水印防吊销抖动**：计算 `credFingerprint = sha256(canonicalCredFiles)`；一旦实测确认 `(accountKey, credFingerprint)` 为 `relogin_required`（如服务端已吊销 rotating refresh token），静态 `refresh_token_expire_time > now` 禁止再将其抬回 `logged_in`，直至文件指纹变更或重登成功。
- **Provider 修复**：
  - Qoder：合并过期解析函数（统一归一化秒/毫秒/ISO 并预留 `-60s` 时钟偏移），支持 `expire_time` / `refresh_token_expire_time`；access 过期但 refresh 有效且未被指纹水印吊销时保持可刷新 `logged_in`；DPAPI 异步预热返回 `unverified`；跳过过期桌面凭据回退有效 CLI 凭据。
  - WorkBuddy：改用单调递增序列号 `seq` 替代墙上时钟比较——仅当 `probeStartSeq > lastFailSeq` 且 ACP 调用期间 `lastFailSeq` 未前进、且 ACP 返回已认证账号身份时无条件恢复 `auth_expired`；强化 `localAuthStamp`（绝不写原 token）。
  - Check-in 解耦与账号隔离：签到 HTTP 401/403 仅标 `warn` 并触发一次防抖复核，**永不直接覆盖有效本地凭据或锁死任务路由**；修复 `due()` 跨日顺序；`qoderTraeExecutor` 将 `AUTH_REQUIRED` 冷却限定在 `accountKey`，成功执行自动清理陈旧 `auth_expired`。
- **三层安全保活（严禁臆造厂商未公开 HTTP 刷新接口）**：
  - Tier 0：本地真值与恢复逻辑修复；
  - Tier 1：`CliAuthKeepaliveService`（30m unref 定时器 + ±20% jitter + `SingleFlightMap` + 非阻塞 `profileLock.tryAcquire` 忙时跳过零抢占 + `windowsHide: true` + `<=10s` 进程树超时强杀；`access_token > 2h` 且指纹近期已验时跳过子进程；进入 `relogin_required` 后停止子进程探活，但保留廉价 `fs.stat()` 检查以兼容 Linux 原子 `rename` 换 inode 导致的 `fs.watch` 失效）；
  - Tier 2：预留可选 `CredentialAdapter.refreshAccessCredential?` 官方刷新钩子，全程持有 `profileLock.tryAcquire()` 覆盖 `[读哈希 -> 刷新 -> 0o600 临时文件 -> fsync -> Windows EPERM/EBUSY 重试原子 rename]`（DPAPI 加密字段在未校验序列化一致性前禁用 Tier 2）。

### 3. CLI 掉线主动强告警（零误报 + 四端直达 + Prompt Cache 友好）

- **状态机与零误报门槛**：`unknown -> unverified_local -> healthy_verified -> expiring_soon -> refreshing -> (healthy_verified | transient_degraded | relogin_required) | missing`。网络/DNS/超时/429/5xx/`PROFILE_BUSY`/DPAPI 预热期/已禁用供应商绝不报红。
- **四端联动**：
  1. **SSE**：`healthRoutes.ts` 新增绕过 250ms 节流的 `event: auth_alert`，按 `(accountKey, state, credFingerprint)` 边沿去重，并在 `ready` 首帧同步当前活跃告警；
  2. **HUD**：胶囊常驻红点 + `Auth N`、概览顶部不可折叠红条（附一键 Re-login + `POST /_hub/providers/cli/reverify` 立即复核）、卡片区分 `Expired` / `Check-in Warn` / `Transient` / `Refreshing`、按 `(accountKey, epoch)` 去重 Toast；
  3. **MCP**：`get_worker_capabilities` 输出 `authAlerts`，`hub_inspect_health` 输出 `authHealth` + `concurrencyHealth`；
  4. **路由卡**：`routingCard.ts` 在 200-token 裁剪前预留顶部 1 行 `!AUTH: <provider>(<account>)`（仅已启用供应商、确定性排序、**零时间戳/耗时字段**防破坏 Prompt Cache、硬限 `<= 25 tokens`），确保主 Agent 第一时间报错要求登录。

---

## 三、分阶段实施路线图与验收矩阵

### P0 — 止血、去假死与首轮主动告警
- `src/hub/providers/accounts.ts`、`qoder.ts`、`trae.ts`、`providerCheckinScheduler.ts`、`providerCheckinSnapshot.ts`、`src/hub/providerReadiness.ts`
- `src/hub/workbuddyAuthService.ts`、`src/hub/taskManager.ts`
- `src/hub/orchestrator/adapters.ts`、`src/hub/fallbackRouter.ts`
- `src/hub/execution/admissionTracker.ts`、`src/hub/providerGroups.ts`、`src/hub/providerGroupScheduler.ts`
- `src/hub/observability/readinessAlerts.ts`、`src/hub/routes/{healthRoutes,routeContext,orchestratorRoutes}.ts`、`scripts/hub-mcp-server.mjs`、`src/hub/memory/routingCard.ts`

### P1 — `ConcurrencyBudgetManager` + SQLite v2 AIMD + Tier 1 保活 + HUD 红条
- 新增 `src/hub/execution/concurrencyBudget.ts`、`src/hub/providers/cliAuthKeepalive.ts`
- 更新 `src/hub/memory/{sqliteAdapter,faultTaxonomy}.ts`、`src/hub/stateStore.ts`、`src/hub/quota/rateLimit.ts`、`src/hub/execution/{apiExecutor,qoderTraeExecutor,workbuddyExecutor}.ts`、`src/hub/index.ts`
- 更新 `src/hud/{capsuleView,overviewPanel,providerCards,resilienceBadge,sourceDock}.ts`

### P2 — Tier 2 原子刷新接口、可观测仪表盘与混沌回归测试
- 可选 `CredentialAdapter.refreshAccessCredential?`（CAS + `0o600` 原子落盘 + logout 守卫）
- `hub_inspect_health` 完整 `concurrencyHealth` / `authHealth` 视图 + 多会话突发 429 / 时钟漂移 / 登出竞态回归测试

### 必过 Vitest 确定性时钟验收矩阵
1. **准入公式**：单会话占满 100% `G`（无 50% 自限流）；双会话公平分配且空闲可借用；7 API + 2 CLI + 1 Ollama → `globalCap = 31`；`G = 0` → `NO_ELIGIBLE_PROVIDER`。
2. **冷却隔离**：单模型冷却与单 Key 冷却不连坐同供应商其他模型/Key；通用单模型 `403` 不写 `${pid}:*`。
3. **AIMD 记忆**：10s 内 4 个并发 429 仅触发 1 次降权；`5xx`/401/402/404/单发超时不降权；满载 3 次金丝雀成功晋升，探测失败回退 `prevSteadyCap`；重启后 SQLite v2 持久化与旧记录自动恢复。
4. **CLI 鉴权修复**：`qoder-cn` 读 `hub/profiles/qoder-cn/default` 并识别 `expire_time` / `refresh_token_expire_time`；DPAPI 预热期返回 `unverified`；Trae 识别 `globalStorage/storage.json`；WorkBuddy `probeStartedAt > failedAt` 时恢复 `auth_expired`；签到 401 不阻断任务路由；单账号 `AUTH_REQUIRED` 不阻断同供应商其他账号。
5. **保活与告警**：忙锁跳过零抢占；登出标记更新或 CAS 不匹配时放弃写盘；瞬时错误零误报；确认掉线后 SSE / HUD / MCP / 路由卡四端联动并在重登后立即清零。
