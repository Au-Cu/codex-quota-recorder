"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractLatestRateLimits,
} = require("../src/providers/session-log");

test("从会话 JSONL 尾部提取最新 token_count 限额快照", () => {
  const lines = [
    JSON.stringify({
      timestamp: "2026-07-28T10:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        rate_limits: {
          primary: { used_percent: 10, window_minutes: 300 },
        },
      },
    }),
    JSON.stringify({
      timestamp: "2026-07-28T11:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        rate_limits: {
          primary: { used_percent: 16, window_minutes: 10080 },
        },
      },
    }),
  ];
  const result = extractLatestRateLimits(`${lines.join("\n")}\n`);
  assert.equal(result.raw.primary.used_percent, 16);
  assert.equal(result.sampledAt, "2026-07-28T11:00:00.000Z");
});

test("无快照时返回 null", () => {
  assert.equal(extractLatestRateLimits('{"type":"event_msg"}\n'), null);
});
