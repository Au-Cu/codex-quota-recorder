# Codex 限额重置前剩余额度记录器

## v1.0.0 自动化

GitHub 首版从 v1.0.0 开始编号，包含原本地版 v1.3.0 的记录、高清托盘、自动续跑和额度激活功能。自动化仍需真实额度重置验证。安装包不含本机历史、旧版备份和可选个人插件。

Windows 使用 Node 24、桌面版 Codex CLI 和本机 ChatGPT 订阅。运行 npm ci 后，在项目根目录执行

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-autostart.ps1 -EnableAutomation

新安装省略开关为模拟模式。已有安装保留设置。Ctrl+Shift+Q 优先，冲突时尝试 Ctrl+Alt+Q 和 Ctrl+Alt+U。右键可独立开关、暂停，或进入 [管理页](http://127.0.0.1:47831/automation.html) 调整顺序、选择、排除、时段、通知与指令。立即检查仍遵循所有门槛。设置和最近 120 条事件保存在数据目录 automation.json，勿在指令中填写秘密。暂停不会终止已经提交的工作。

每轮采样调用本机 CLI 独立读取账户和额度。只读 state_5、thread_history_1、queue_1 和 goals_1 索引。首次连接仅建立基线，切换到新账户默认关闭。仅处理作者匹配、最新 turn 明确失败且错误为 usageLimitExceeded 的本地任务。Goal 还须处于 usageLimited。无作者、仅 Goal 标志、索引不兼容、队列非空、运行中、用量不明或有额外余额时保守等待。旧版采样历史仍是本机共享记录。队列额度是发现时读数。

默认只提交最新任务，其余同批排除。顺序模式一次一条。队列提交后观察原会话的新 turn，无法证明由哪一方发起。投递意图先落盘，结果未知不重发。检查接口错误退避 30 至 480 秒。窗口连续三次零用量、重置时间随时钟移动且接近完整长度才尝试临时只读请求。使用 CLI 默认模型和 low 推理，至少间隔 5 小时。计时固定后记录，未确认时不立即重试。实际计时由服务端决定。

本机回滚运行以下命令。脚本复制备份到同级新目录并切换两个计划任务，继续使用现有历史。可加 -CheckOnly 检查备份。其他机器需用 -Backup 指定可信 v1.2.1 目录。

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/rollback.ps1

详见 THIRD-PARTY.md。旧版仅采样的要求见下文。

本机持续记录 Codex 限额，并在额度重置时永久保存“重置前最后一次观测到的剩余百分比”。

例如 7 天窗口从剩余 `50%` 回到 `100%`，`resets.jsonl` 会保留：

- 重置前剩余 `50%`；
- 重置后剩余 `100%`；
- 重置前最后采样时间；
- 原计划与新计划重置时间；
- 预定时间重置，或提前、人工或后台重置；
- 连续采样，或跨记录器离线区间；
- 是否可能在离线时段跨过多次重置。

项目不会仅凭额度变化声称某次重置一定由 Tibo 操作。`early_or_manual` 只能说明重置早于原计划，无法证明具体操作者。

## 最快捷的日常用法

安装后不需要向 Codex 发问，也不需要打开网页：

1. Windows 登录后，后台记录器和原生托盘会自动启动。
2. 查看任务栏通知区域中的彩色额度图标：
   - 绿色：最低剩余额度至少 `50%`；
   - 黄色：最低剩余额度为 `20%–49%`；
   - 红色：最低剩余额度低于 `20%`；
   - 灰色：后台离线或当前只能显示最后已知值。
3. 鼠标悬停即可看到最低剩余额度、窗口和更新时间。
4. 单击图标，或按全局快捷键，打开原生额度卡片。
5. 发生新重置时，Windows 会通知“重置前 → 重置后”的额度。

卡片左下角和右键菜单会显示本机实际采用的快捷键。

额度卡片完全是 Windows 原生窗口，不会打开浏览器。它显示：

- 当前所有限额窗口；
- 当前最低剩余额度；
- 各窗口计划重置时间；
- 最近一次重置前与重置后额度；
- 连续采样或跨离线区间说明；
- “立即采样”和“复制摘要”按钮。

托盘右键菜单还可以打开最近 10 次重置的原生历史窗口。退出托盘只会关闭显示组件，后台记录器仍继续工作。

### 高清与显示缩放

托盘进程在创建任何窗口前启用 Windows Per-Monitor DPI v2：

- 卡片和历史窗口按照所在显示器的实际 DPI 原生布局，不再由 Windows 把 96 DPI 位图放大；
- 125%、150%、175%、200% 等缩放比例下，文字和分隔线保持清晰；
- 动态托盘图标会从 32×32 自动提高到对应物理像素，例如 200% 缩放使用 64×64；
- 高清预览 PNG 保存实际像素尺寸和 DPI 元数据，不用低分辨率截图二次拉伸。

## Windows 安装或升级

要求：Node.js 18.18 或更高版本，本机 Codex 已使用 ChatGPT 账户登录。

在项目目录运行：

```powershell
npm install
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-autostart.ps1
```

脚本会注册并立即启动两个登录任务：

- `Codex Quota Recorder`：独立采样并保存历史；
- `Codex Quota Tray`：显示任务栏图标、原生卡片和重置通知。

手动重启托盘：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-tray.ps1
```

手动打开卡片：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-tray.ps1 -OpenCard
```

若托盘已运行，直接按卡片中显示的全局快捷键。

只停止托盘、保留后台记录：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop-tray.ps1
```

停止后台记录器时，程序会先强制保存一份 `shutdown` 最终样本：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop.ps1
```

取消两个登录任务但保留全部历史：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall-autostart.ps1
```

## 为什么退出 Codex 后仍能记录

记录器不是 Codex Desktop 的子进程，而是 Windows 任务计划程序启动的独立后台进程：

- 用户登录时自动启动；
- 意外退出后每分钟重启；
- 使用电池时继续运行；
- 同一时间只允许一个记录器实例；
- Codex 退出后仍按配置周期采样。

Codex 正常退出时，个人插件的 `SessionEnd` Hook 还会额外请求一份 `session_end` 样本。Hook 是附加保障，不是唯一数据来源。

只要 Windows 用户会话仍在运行，Codex 关闭期间发生的预定重置或统一后台重置，通常会在一个采样周期内被捕捉。

## 记录器自身离线时发生重置

`state.json` 持久保存停机前每个窗口的最后状态。恢复后的第一份样本会与该状态比较：

- 若额度回升或窗口滚动，仍生成重置事件；
- `beforeRemainingPercent` 保存停机前最后已知剩余额度；
- 事件标记 `observationMode: "gap_recovery"`；
- `observedAcrossGap: true`；
- 若可能跨过多个完整窗口，标记 `possibleMultipleResets: true`。

卡片和通知会明确写“离线前最后已知值”，不会把它伪装成重置瞬间的精确读数。电脑关机期间无法恢复精确重置时刻，也无法还原多个中间窗口的每次读数。

## 可选的 Codex 对话内插件

个人插件 `codex-quota-history` 仍可在新的 Codex 任务中使用：

```text
查看 Codex 当前额度和最近一次重置前剩余额度
```

或：

```text
$codex-quota-history:quota-history
```

托盘适合无需发问的日常查看；插件适合在对话中让 Codex 分析历史或解释重置记录。Codex 原生状态栏目前不接受自定义额度字段，因此托盘不直接嵌入 Codex 窗口。

## 完整仪表盘（可选）

仅在需要完整趋势图、全部历史或 CSV 导出时使用：

```text
http://127.0.0.1:47831
```

日常看额度不需要打开它。

## 数据位置

Windows：

```text
%LOCALAPPDATA%\CodexQuotaRecorder
```

主要文件：

- `state.json`：每个窗口的最后样本；
- `samples.jsonl`：变化样本、心跳样本和退出最终样本；
- `resets.jsonl`：重置事件与重置前最后剩余额度；
- `tray-state.json`：托盘已通知的最后重置 ID、实际快捷键与 DPI 诊断，不含账户凭据；
- `quota-recorder.pid`：后台记录器进程号；
- `quota-tray.pid`：托盘进程号；
- `service.json`：本机服务位置描述；
- `hook-events.jsonl`：插件生命周期 Hook 结果。

记录器不会读取或保存 OAuth token/API key。额度由本机官方 Codex app-server 的 `account/rateLimits/read` 返回；回退数据来自 `~/.codex/sessions` 中最近的 `token_count.rate_limits` 快照。

## 配置

把 `config.example.json` 复制为 `config.json`：

```json
{
  "port": 47831,
  "pollIntervalSeconds": 60,
  "minUsageDropPercent": 5,
  "freshResetMaxUsedPercent": 1,
  "scheduledToleranceSeconds": 180,
  "offlineGapFactor": 2.5,
  "sampleHeartbeatMinutes": 10,
  "historyLimit": 500
}
```

可用环境变量：

- `CODEX_QUOTA_DATA_DIR`：自定义记录目录；
- `CODEX_QUOTA_PORT`：自定义本地端口；
- `CODEX_QUOTA_CODEX_BIN`：指定 `codex.exe` 或 `codex.js`。

## 验证

```powershell
npm run test:all
npm run smoke
```

只验证托盘格式与离线措辞：

```powershell
npm run test:tray
```

使用真实本机数据渲染卡片预览，但不启动常驻托盘或发送通知：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -STA `
  -File .\tray\quota-tray.ps1 `
  -NoNotifications `
  -RenderPreviewPath .\tray-preview.png
```

演示 `50% → 100%` 检测：

```powershell
npm run demo
```

演示数据写入项目内 `.demo-data`，不会读取真实账户。

## 官方接口依据

- [Codex app-server 协议](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#protocol)
- [`account/rateLimits/read` 字段](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#7-rate-limits-chatgpt)
- [Codex 插件打包](https://developers.openai.com/plugins/build/plugins)
- [Codex 生命周期 Hooks](https://developers.openai.com/codex/hooks)

## License

MIT
