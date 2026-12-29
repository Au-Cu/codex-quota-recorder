"use strict";

const { EventEmitter } = require("node:events");

class MockProvider extends EventEmitter {
  constructor() {
    super();
    this.startedAt = Date.now();
  }

  async getRateLimits() {
    const elapsed = Math.floor((Date.now() - this.startedAt) / 1000);
    let usedPercent = 50;
    let resetsAt = Math.floor(Date.now() / 1000) + 3 * 86400;
    if (elapsed >= 8 && elapsed < 18) usedPercent = 0;
    else if (elapsed >= 18) usedPercent = Math.min(8, elapsed - 17);
    if (elapsed >= 8) {
      resetsAt = Math.floor(Date.now() / 1000) + 7 * 86400;
    }
    return {
      rateLimits: {
        limitId: "codex-demo",
        planType: "demo",
        primary: {
          usedPercent,
          windowDurationMins: 10080,
          resetsAt,
        },
        secondary: {
          usedPercent: Math.min(100, usedPercent / 2),
          windowDurationMins: 300,
          resetsAt: Math.floor(Date.now() / 1000) + 5 * 3600,
        },
      },
    };
  }

  async close() {}
}

module.exports = {
  MockProvider,
};
