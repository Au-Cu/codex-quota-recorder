# 参考版本和许可

2026-12-30 本地审计，版本以 GitHub HEAD 归档的提交号为准，未确认各仓库最新正式发布标签。Git 代理不可用，改用 codeload 源码包。onWatch 解压时 AGENTS.md 链接失败，相关 Go 源码可读。

- [Codex Auto Resume Windows](https://github.com/songyb111-gachon/codex-auto-resume-windows/tree/15df361f7f5c24e4efb8e0be921c94a4abad5f80) MIT。复用 tests/fixtures/usage-limit.json，见 LICENSE-AutoResume.txt。研究 Rust 的结构化错误、原 UUID 队列与高级版 Goal 分支。无需部署另一份 Windows 监听器。
- [onWatch 2.15.1](https://github.com/onllm-dev/onWatch/tree/c74475b8a06c5a366575bef0a45225d86e0a6dae) GPL-3.0。研究 internal/agent/codex_agent.go 的滑动判定与频率上限，独立实现三次采样规则，未复制代码或引入 Go 服务。
- [CCLimitPing](https://github.com/wavever/CCLimitPing/tree/7c299a47bd0617b6bf722a0c194727d3cd4163f9) MIT。将 internal/provider/codex.go 的临时只读请求参数移植至 src/automation.js，见 LICENSE-CCLimitPing.txt。未接入兑换或读取凭据的功能。
- [codex-warmup](https://github.com/linm1/codex-warmup/tree/4961a7ee266895297a0880b5ab6f91c6f3d0376e) MIT。查看 .github/workflows/warmup.yml 的 ephemeral 调用。未复制云端密钥工作流或硬编码其模型。

本机使用 Node 24 的 node:sqlite 和 Windows Codex 0.180.0-alpha.5.1。参考 [App Server](https://developers.openai.com/codex/app-server/) 和 [CLI](https://developers.openai.com/codex/cli/reference/)，实际能力以本机生成的 schema、queue 和 exec 帮助为准。
