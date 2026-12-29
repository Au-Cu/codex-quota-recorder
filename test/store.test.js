"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { QuotaStore } = require("../src/core/store");

function raw(usedPercent, resetsAt) {
  return {
    rateLimits: {
      limitId: "codex",
      planType: "plus",
      primary: {
        usedPercent,
        windowDurationMins: 10080,
        resetsAt,
      },
    },
  };
}

test("端到端保存重置前 50% 与重置后 100%", async (context) => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-quota-recorder-test-"),
  );
  context.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  const store = new QuotaStore({
    dataDir: tempRoot,
    minUsageDropPercent: 5,
    freshResetMaxUsedPercent: 1,
    scheduledToleranceSeconds: 180,
    pollIntervalSeconds: 60,
    offlineGapFactor: 2.5,
    sampleHeartbeatMinutes: 10,
    historyLimit: 500,
  });
  await store.init();
  await store.ingestRateLimits(raw(50, 2_000_000), {
    source: "test",
    sampledAtEpoch: 1_000_000,
  });
  const result = await store.ingestRateLimits(raw(0, 2_604_800), {
    source: "test",
    sampledAtEpoch: 1_000_060,
  });

  assert.equal(result.resets.length, 1);
  assert.equal(result.resets[0].beforeRemainingPercent, 50);
  assert.equal(result.resets[0].afterRemainingPercent, 100);

  const persisted = await store.recentResets(10);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].beforeRemainingPercent, 50);
  assert.equal(store.currentSamples()[0].remainingPercent, 100);
});

test("重启后继续使用上一次最后采样", async (context) => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-quota-recorder-restart-"),
  );
  context.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });
  const config = {
    dataDir: tempRoot,
    minUsageDropPercent: 5,
    freshResetMaxUsedPercent: 1,
    scheduledToleranceSeconds: 180,
    pollIntervalSeconds: 60,
    offlineGapFactor: 2.5,
    sampleHeartbeatMinutes: 10,
    historyLimit: 500,
  };
  const first = new QuotaStore(config);
  await first.init();
  await first.ingestRateLimits(raw(50, 2_000_000), {
    source: "test",
    sampledAtEpoch: 1_000_000,
  });

  const restarted = new QuotaStore(config);
  await restarted.init();
  const result = await restarted.ingestRateLimits(raw(0, 2_604_800), {
    source: "test",
    sampledAtEpoch: 1_000_060,
  });
  assert.equal(result.resets[0].beforeRemainingPercent, 50);
});

test("强制最终采样即使额度未变化也会单独落盘", async (context) => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-quota-recorder-final-"),
  );
  context.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });
  const store = new QuotaStore({
    dataDir: tempRoot,
    minUsageDropPercent: 5,
    freshResetMaxUsedPercent: 1,
    scheduledToleranceSeconds: 180,
    pollIntervalSeconds: 60,
    offlineGapFactor: 2.5,
    sampleHeartbeatMinutes: 10,
    historyLimit: 500,
  });
  await store.init();
  await store.ingestRateLimits(raw(50, 2_000_000), {
    source: "test",
    sampleReason: "poll",
    sampledAtEpoch: 1_000_000,
  });
  await store.ingestRateLimits(raw(50, 2_000_000), {
    source: "test",
    sampleReason: "shutdown",
    forcePersist: true,
    sampledAtEpoch: 1_000_030,
  });

  const samples = await store.recentSamples(10);
  assert.equal(samples.length, 2);
  assert.equal(samples[1].sampleReason, "shutdown");
  assert.equal(samples[1].remainingPercent, 50);
});

test("长时间停机后恢复会把重置标记为跨离线区间", async (context) => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-quota-recorder-gap-"),
  );
  context.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });
  const config = {
    dataDir: tempRoot,
    minUsageDropPercent: 5,
    freshResetMaxUsedPercent: 1,
    scheduledToleranceSeconds: 180,
    pollIntervalSeconds: 60,
    offlineGapFactor: 2.5,
    sampleHeartbeatMinutes: 10,
    historyLimit: 500,
  };
  const beforeShutdown = new QuotaStore(config);
  await beforeShutdown.init();
  await beforeShutdown.ingestRateLimits(raw(50, 1_086_400), {
    source: "test",
    sampledAtEpoch: 1_000_000,
  });

  const afterRestart = new QuotaStore(config);
  await afterRestart.init();
  const result = await afterRestart.ingestRateLimits(raw(0, 1_691_200), {
    source: "test",
    sampledAtEpoch: 1_259_200,
  });

  assert.equal(result.resets.length, 1);
  assert.equal(result.resets[0].beforeRemainingPercent, 50);
  assert.equal(result.resets[0].observedAcrossGap, true);
  assert.equal(result.resets[0].observationMode, "gap_recovery");
});
