"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULTS = Object.freeze({
  host: "127.0.0.1",
  port: 47831,
  pollIntervalSeconds: 60,
  minUsageDropPercent: 5,
  freshResetMaxUsedPercent: 1,
  scheduledToleranceSeconds: 180,
  offlineGapFactor: 2.5,
  sampleHeartbeatMinutes: 10,
  historyLimit: 500,
  requestTimeoutMs: 20_000,
  shutdownSampleTimeoutMs: 8_000,
});

function numberInRange(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function readJsonIfPresent(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error(`无法读取配置文件 ${file}: ${error.message}`);
  }
}

function parseArgs(argv) {
  const result = {
    open: true,
    demo: false,
    sampleOnce: false,
    service: false,
    port: undefined,
    dataDir: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--open") result.open = true;
    else if (arg === "--no-open") result.open = false;
    else if (arg === "--demo") result.demo = true;
    else if (arg === "--sample-once") result.sampleOnce = true;
    else if (arg === "--service") result.service = true;
    else if (arg === "--port") result.port = argv[++index];
    else if (arg === "--data-dir") result.dataDir = argv[++index];
  }
  return result;
}

function loadConfig(projectRoot, argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const fileConfig = readJsonIfPresent(path.join(projectRoot, "config.json"));
  const defaultDataDir = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "CodexQuotaRecorder")
    : path.join(os.homedir(), ".codex-quota-recorder");

  const config = {
    ...DEFAULTS,
    ...fileConfig,
    openBrowser: args.open && !args.sampleOnce && !args.service,
    demo: args.demo,
    sampleOnce: args.sampleOnce,
    service: args.service,
    projectRoot,
    dataDir:
      args.dataDir ||
      process.env.CODEX_QUOTA_DATA_DIR ||
      fileConfig.dataDir ||
      defaultDataDir,
  };

  config.port = numberInRange(
    args.port || process.env.CODEX_QUOTA_PORT || config.port,
    DEFAULTS.port,
    1024,
    65535,
  );
  config.pollIntervalSeconds = numberInRange(
    config.pollIntervalSeconds,
    DEFAULTS.pollIntervalSeconds,
    15,
    3600,
  );
  config.minUsageDropPercent = numberInRange(
    config.minUsageDropPercent,
    DEFAULTS.minUsageDropPercent,
    0.5,
    100,
  );
  config.freshResetMaxUsedPercent = numberInRange(
    config.freshResetMaxUsedPercent,
    DEFAULTS.freshResetMaxUsedPercent,
    0,
    20,
  );
  config.scheduledToleranceSeconds = numberInRange(
    config.scheduledToleranceSeconds,
    DEFAULTS.scheduledToleranceSeconds,
    0,
    3600,
  );
  config.offlineGapFactor = numberInRange(
    config.offlineGapFactor,
    DEFAULTS.offlineGapFactor,
    1.5,
    20,
  );
  config.sampleHeartbeatMinutes = numberInRange(
    config.sampleHeartbeatMinutes,
    DEFAULTS.sampleHeartbeatMinutes,
    1,
    1440,
  );
  config.historyLimit = numberInRange(
    config.historyLimit,
    DEFAULTS.historyLimit,
    50,
    5000,
  );
  config.shutdownSampleTimeoutMs = numberInRange(
    config.shutdownSampleTimeoutMs,
    DEFAULTS.shutdownSampleTimeoutMs,
    1_000,
    60_000,
  );

  if (config.host !== "127.0.0.1" && config.host !== "::1") {
    throw new Error("为保护本地数据，host 只能是 127.0.0.1 或 ::1。");
  }

  return config;
}

module.exports = {
  DEFAULTS,
  loadConfig,
  parseArgs,
};
