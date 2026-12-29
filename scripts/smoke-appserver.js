"use strict";

const path = require("node:path");

const { loadConfig } = require("../src/config");
const {
  CodexAppServerProvider,
} = require("../src/providers/appserver");
const { normalizeRateLimits } = require("../src/core/normalizer");

async function main() {
  const projectRoot = path.resolve(__dirname, "..");
  const config = loadConfig(projectRoot, ["--no-open"]);
  const provider = new CodexAppServerProvider(config);
  try {
    const result = await provider.getRateLimits();
    const samples = normalizeRateLimits(result, {
      source: "smoke-test",
    });
    if (!samples.length) {
      throw new Error("app-server 已响应，但没有返回 ChatGPT 限额窗口。");
    }
    console.log("Codex app-server 读取成功：");
    for (const sample of samples) {
      console.log(
        `- ${sample.windowLabel}：剩余 ${sample.remainingPercent}%，下次重置 ${sample.resetsAtIso || "未知"}`,
      );
    }
  } finally {
    await provider.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
