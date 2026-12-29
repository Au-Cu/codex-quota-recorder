"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const { QuotaStore } = require("../src/core/store");
const { QuotaSampler } = require("../src/sampler");
const { DashboardServer } = require("../src/web/server");

class SequenceProvider extends EventEmitter {
  constructor() {
    super();
    this.callCount = 0;
    this.now = Math.floor(Date.now() / 1000);
  }

  async getRateLimits() {
    this.callCount += 1;
    const usedPercent = this.callCount === 1 ? 50 : 0;
    return {
      rateLimits: {
        limitId: "codex-e2e",
        planType: "test",
        primary: {
          usedPercent,
          windowDurationMins: 10080,
          resetsAt:
            this.callCount === 1
              ? this.now + 86400
              : this.now + 604800,
        },
      },
    };
  }

  async close() {}
}

test("仪表盘 API 返回 50% -> 100% 的重置记录", async (context) => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-quota-recorder-e2e-"),
  );
  const config = {
    host: "127.0.0.1",
    port: 0,
    projectRoot: path.resolve(__dirname, ".."),
    dataDir: tempRoot,
    pollIntervalSeconds: 3600,
    minUsageDropPercent: 5,
    freshResetMaxUsedPercent: 1,
    scheduledToleranceSeconds: 180,
    offlineGapFactor: 2.5,
    sampleHeartbeatMinutes: 10,
    historyLimit: 500,
    demo: false,
  };
  const store = new QuotaStore(config);
  await store.init();
  const sampler = new QuotaSampler({
    config,
    store,
    primaryProvider: new SequenceProvider(),
    fallbackProvider: {
      async getLatestRateLimits() {
        throw new Error("unused");
      },
    },
  });
  const dashboard = new DashboardServer({
    config,
    store,
    sampler,
    version: "test",
  });

  context.after(async () => {
    await sampler.stop();
    await dashboard.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  await dashboard.start();
  await sampler.start();
  await delay(10);
  await sampler.sampleNow();

  const port = dashboard.server.address().port;
  const response = await fetch(
    `http://127.0.0.1:${port}/api/resets?limit=10`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].beforeRemainingPercent, 50);
  assert.equal(body.items[0].afterRemainingPercent, 100);
  assert.equal(body.items[0].kind, "early_or_manual");
});
