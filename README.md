# Codex Quota Recorder

**上次额度刷新前，我还剩多少？** 在 Windows 上按 `Ctrl + Shift + Q`，就能看到 Codex 当前余量、下次重置时间，以及上次重置前后的剩余百分比。

[下载 Windows 版 ZIP](https://github.com/Au-Cu/codex-quota-recorder/releases/download/v1.0.0/codex-quota-recorder-github-v1.0.0.zip) · [查看发布说明](https://github.com/Au-Cu/codex-quota-recorder/releases/latest) · [反馈问题](https://github.com/Au-Cu/codex-quota-recorder/issues)

假设睡前你还剩 50% 的周额度，凌晨额度刷新，早上又用掉了 8%。打开卡片就能分清这三个数字。

| 卡片里的信息 | 示例 | 含义 |
| --- | --- | --- |
| 当前剩余 | 92% | 最近一次采样时还能用多少 |
| 最近一次重置 | **50% → 100%** | 重置前最后一次读数，以及重置后首次读数 |
| 计划重置 | 周五 02:00 | 当前窗口预计刷新的本地时间 |

记录器默认每 60 秒检查一次。关闭 Codex 后，只要 Windows 仍保持登录、电脑唤醒且联网，后台就能继续记录。你也可以选择让它在额度恢复后尝试续跑任务，或在空闲时激活新窗口。

## 安装

准备好 Windows、[Node.js 24](https://nodejs.org/) 和已用 ChatGPT 订阅账户登录的 Codex。安装脚本需要能找到 `codex.exe`。

1. [下载 ZIP](https://github.com/Au-Cu/codex-quota-recorder/releases/download/v1.0.0/codex-quota-recorder-github-v1.0.0.zip) 并解压到打算长期保留的位置。登录自启动会用到这个目录。
2. 进入能看到 `package.json` 和 `scripts` 的文件夹，在资源管理器地址栏输入 `powershell`，按回车。
3. 依次执行以下命令。第一条应显示 `v24` 开头的版本号，第二条应显示 Codex 的程序路径。如果找不到程序，请先检查安装和 PATH。

```powershell
node --version
Get-Command codex.exe
npm.cmd ci
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-autostart.ps1
```

**首次安装建议先用上面的默认模式。** 额度记录和重置通知会正常工作，自动化只模拟检查，不会代你发消息。已经启用过自动化的用户重新安装时会保留设置。

安装后按 `Ctrl + Shift + Q`。看到卡片显示「记录器在线」和最近更新时间，就可以关闭 PowerShell。第一次重置前显示「尚未检测到」是正常的。

## 日常查看

| 想做什么 | 怎么操作 |
| --- | --- |
| 快速看余量 | 鼠标悬停在任务栏右下角的彩色数字图标上。图标可能收在 ∧ 里 |
| 展开或收起卡片 | 单击图标，或按 `Ctrl + Shift + Q`。按 `Esc` 收起 |
| 回看最近 10 次重置 | 右键图标，选择「最近 10 次重置」 |
| 立即更新或复制摘要 | 点击卡片底部的「立即采样」或「复制摘要」 |
| 查看趋势、导出 CSV | 打开[本机仪表盘](http://127.0.0.1:47831/) |

卡片的大数字取所有窗口中最低的剩余比例。绿色表示至少 50%，黄色表示 20% 到不足 50%，红色表示低于 20%。灰色表示实时数据不可用，请看最后更新时间。

快捷键被占用时，程序会依次尝试 `Ctrl + Alt + Q`、`Ctrl + Alt + U`。右键菜单会显示实际可用的组合。

## 可选自动化

**开启后，程序可能在你离开电脑时向 Codex 发消息，消耗订阅额度，并让原任务继续操作项目文件。** 建议先检查待恢复任务和授权范围。两项功能均为实验性功能，已用模拟数据测试，仍待真实额度重置验证。

在安装目录运行以下命令进入正式执行模式。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-autostart.ps1 -EnableAutomation
```

随后打开[本机自动化设置](http://127.0.0.1:47831/automation.html)，确认显示「自动模式」，勾选需要的功能并保存。已有的开关设置会保留。只在模拟模式里勾选开关不会实际发送消息。

| 功能 | 什么时候执行 |
| --- | --- |
| 自动续跑 | 确认原任务因额度耗尽失败，且 5 小时和周额度都恢复可用后，尝试在原会话继续。默认仅处理最近一次中断 |
| 自动激活额度 | 没有需要续跑的任务、没有检测到运行中的任务，并连续三次观察到空窗口的重置时间随时钟后移时，尝试发送一次简短的临时请求 |

续跑优先。首次连接仅建立基线，不会批量唤醒旧任务。你可以指定项目、选择会话、调整队列顺序、修改继续指令、限制执行时段或关闭某类通知。

**临时停用**可右键托盘选择「暂停全部自动化」。这会阻止后续自动投递，已经开始的任务需要在 Codex 中停止。退出托盘只隐藏界面，后台仍会运行。

## 常见问题

### 睡眠或关机期间发生重置，记录还可信吗？

重新联网后，程序会比较停机前后的读数。「跨离线区间」表示前值是停机前最后已知余量。期间在其他设备上的消耗、确切重置时间和多次中间重置可能无法还原。「疑似提前重置」也无法说明是谁触发了重置。

### 额度已经恢复，为什么没有续跑？

先在托盘右键打开「查看执行记录」。检查是否处于模拟模式、暂停时段，或另一个窗口仍然耗尽。账户归属不明、存在额外付费余额、已有任务运行或本机索引不兼容时，程序会保守等待。

普通任务需要明确的额度耗尽错误，Goal 还需处于额度受限状态。手动停止、暂停、归档和普通网络错误不会触发续跑。「已提交」只代表已尝试投递，请打开原会话核实进度。结果不明时不会自动重发。

### 数据保存在哪里？

在资源管理器地址栏输入 `%LOCALAPPDATA%\CodexQuotaRecorder`。其中 `resets.jsonl` 保存重置记录，`samples.jsonl` 保存采样历史，`automation.json` 保存队列、设置和最近执行记录。备份时可复制整个目录。

自动化会只读检查本机 Codex 索引。记录可能包含项目路径、会话标识和自定义指令，请勿把整个数据目录发到公开 Issue，也不要在指令里填写密钥。

### 如何卸载并保留历史？

在安装目录运行以下命令，停止记录器和托盘并移除两个登录任务。历史文件会保留。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall-autostart.ps1
```

<details>
<summary>高级配置与开发验证</summary>

复制 `config.example.json` 为 `config.json` 可调整采样周期等参数。托盘和安装脚本默认使用本机端口 47831。运行 `npm.cmd run test:all` 执行自动测试，`npm.cmd run smoke` 会读取当前登录账户的真实额度。

自动化依赖本机 Codex CLI 和只读 SQLite 索引，开发时验证的 CLI 版本为 `0.180.0-alpha.5.1`。不同版本可能存在兼容性差异。可选的个人插件和旧版回滚备份未随 ZIP 分发。

</details>

[MIT 许可证](LICENSE) · [第三方来源与许可](THIRD-PARTY.md)
