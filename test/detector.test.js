"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { detectReset } = require("../src/core/detector");

const config = {
  minUsageDropPercent: 5,
  freshResetMaxUsedPercent: 1,
  scheduledToleranceSeconds: 180,
  pollIntervalSeconds: 60,
  offlineGapFactor: 2.5,
};

function sample(overrides = {}) {
  const sampledAtEpoch = overrides.sampledAtEpoch ?? 1_000_000;
  const usedPercent = overrides.usedPercent ?? 50;
  const resetsAt = overrides.resetsAt ?? 1_010_000;
  return {
    sampledAtEpoch,
    sampledAt: new Date(sampledAtEpoch * 1000).toISOString(),
    source: "test",
    limitId: "codex",
    limitName: null,
    planType: "plus",
    slot: "primary",
    windowMinutes: 10080,
    windowLabel: "7 天",
    usedPercent,
    remainingPercent: 100 - usedPercent,
    resetsAt,
    resetsAtIso: new Date(resetsAt * 1000).toISOString(),
    ...overrides,
  };
}

test("记录预定时间重置前的最后剩余额度", () => {
  const previous = sample({
    sampledAtEpoch: 1_000_000,
    usedPercent: 50,
    resetsAt: 1_000_060,
  });
  const current = sample({
    sampledAtEpoch: 1_000_070,
    usedPercent: 0,
    resetsAt: 1_604_860,
  });

  const event = detectReset(previous, current, config);
  assert.equal(event.kind, "scheduled");
  assert.equal(event.beforeRemainingPercent, 50);
  assert.equal(event.afterRemainingPercent, 100);
  assert.equal(event.confidence, "high");
});

test("计划时间前的 50% -> 100% 标记为提前或后台重置", () => {
  const previous = sample({
    sampledAtEpoch: 1_000_000,
    usedPercent: 50,
    resetsAt: 1_500_000,
  });
  const current = sample({
    sampledAtEpoch: 1_000_060,
    usedPercent: 0,
    resetsAt: 1_604_860,
  });

  const event = detectReset(previous, current, config);
  assert.equal(event.kind, "early_or_manual");
  assert.equal(event.beforeRemainingPercent, 50);
  assert.equal(event.afterRemainingPercent, 100);
});

test("即使只从已用 1% 降到 0%，也能捕捉完整重置", () => {
  const previous = sample({ usedPercent: 1 });
  const current = sample({
    sampledAtEpoch: 1_000_060,
    usedPercent: 0,
  });
  const event = detectReset(previous, current, config);
  assert.ok(event);
  assert.equal(event.beforeRemainingPercent, 99);
});

test("小数百分比回到全新窗口也会记录", () => {
  const previous = sample({ usedPercent: 0.2 });
  const current = sample({
    sampledAtEpoch: 1_000_060,
    usedPercent: 0,
  });
  const event = detectReset(previous, current, config);
  assert.ok(event);
  assert.equal(event.beforeRemainingPercent, 99.8);
  assert.equal(event.afterRemainingPercent, 100);
});

test("正常消耗不会被误判为重置", () => {
  const previous = sample({ usedPercent: 20 });
  const current = sample({
    sampledAtEpoch: 1_000_060,
    usedPercent: 25,
  });
  assert.equal(detectReset(previous, current, config), null);
});

test("小幅后台修正且未归零时不会被误判", () => {
  const previous = sample({ usedPercent: 20 });
  const current = sample({
    sampledAtEpoch: 1_000_060,
    usedPercent: 18,
  });
  assert.equal(detectReset(previous, current, config), null);
});

test("窗口按计划滚动，即使重置后迅速消耗也会留下记录", () => {
  const previous = sample({
    sampledAtEpoch: 1_000_000,
    usedPercent: 10,
    resetsAt: 1_000_060,
  });
  const current = sample({
    sampledAtEpoch: 1_000_080,
    usedPercent: 10,
    resetsAt: 1_604_860,
  });
  const event = detectReset(previous, current, config);
  assert.ok(event);
  assert.equal(event.kind, "scheduled");
  assert.equal(event.beforeRemainingPercent, 90);
});

test("记录器离线期间重置仍保留停机前最后剩余额度", () => {
  const previous = sample({
    sampledAtEpoch: 1_000_000,
    usedPercent: 50,
    resetsAt: 1_086_400,
  });
  const current = sample({
    sampledAtEpoch: 1_259_200,
    usedPercent: 0,
    resetsAt: 1_691_200,
  });

  const event = detectReset(previous, current, config);
  assert.ok(event);
  assert.equal(event.beforeRemainingPercent, 50);
  assert.equal(event.afterRemainingPercent, 100);
  assert.equal(event.observationMode, "gap_recovery");
  assert.equal(event.observedAcrossGap, true);
  assert.equal(event.beforeObservation, "last_known_before_gap");
  assert.equal(event.timingConfidence, "medium");
});

test("跨过多个完整窗口时明确标记可能漏掉中间重置", () => {
  const previous = sample({
    sampledAtEpoch: 1_000_000,
    usedPercent: 50,
    resetsAt: 1_086_400,
  });
  const current = sample({
    sampledAtEpoch: 2_296_000,
    usedPercent: 0,
    resetsAt: 2_296_000,
  });

  const event = detectReset(previous, current, config);
  assert.ok(event);
  assert.equal(event.observedAcrossGap, true);
  assert.equal(event.possibleMultipleResets, true);
  assert.equal(event.timingConfidence, "low");
});
