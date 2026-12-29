"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeRateLimits,
  streamKey,
  windowLabel,
} = require("../src/core/normalizer");

test("规范化 app-server 的 camelCase 数据", () => {
  const samples = normalizeRateLimits(
    {
      rateLimits: {
        limitId: "codex",
        planType: "plus",
        primary: {
          usedPercent: 16,
          windowDurationMins: 10080,
          resetsAt: 1_785_820_476,
        },
      },
    },
    {
      source: "app-server",
      sampledAtEpoch: 1_700_000_000.25,
    },
  );
  assert.equal(samples.length, 1);
  assert.equal(samples[0].remainingPercent, 84);
  assert.equal(samples[0].windowLabel, "7 天");
  assert.equal(samples[0].sampledAtEpoch, 1_700_000_000.25);
});

test("规范化会话 JSONL 的 snake_case 数据", () => {
  const samples = normalizeRateLimits({
    limit_id: "codex",
    plan_type: "pro",
    primary: {
      used_percent: 50,
      window_minutes: 300,
      resets_at: 1_700_000_000,
    },
    secondary: {
      used_percent: 25,
      window_minutes: 10080,
      resets_at: 1_700_604_800,
    },
  });
  assert.equal(samples.length, 2);
  assert.equal(samples[0].remainingPercent, 50);
  assert.equal(samples[1].remainingPercent, 75);
  assert.equal(streamKey(samples[0]), "codex:300");
});

test("生成常见窗口标签", () => {
  assert.equal(windowLabel(300), "5 小时");
  assert.equal(windowLabel(1440), "24 小时");
  assert.equal(windowLabel(10080), "7 天");
  assert.equal(windowLabel(4320), "3 天");
});
