"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { resetsToCsv } = require("../src/web/server");

test("CSV 带 UTF-8 BOM 并包含重置前剩余字段", () => {
  const csv = resetsToCsv([
    {
      detectedAt: "2026-07-28T11:00:00.000Z",
      windowLabel: "7 天",
      kind: "early_or_manual",
      beforeRemainingPercent: 50,
      afterRemainingPercent: 100,
      beforeUsedPercent: 50,
      afterUsedPercent: 0,
      previousSampledAt: "2026-07-28T10:59:00.000Z",
      previousResetsAtIso: "2026-08-01T00:00:00.000Z",
      newResetsAtIso: "2026-08-04T00:00:00.000Z",
      source: "app-server",
      confidence: "high",
    },
  ]);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.match(csv, /重置前剩余\(%\)/);
  assert.match(csv, /"50"/);
  assert.match(csv, /疑似提前重置/);
});
