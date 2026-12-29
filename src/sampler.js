"use strict";

const { EventEmitter } = require("node:events");

const { sanitizeErrorText } = require("./providers/appserver");

class QuotaSampler extends EventEmitter {
  constructor({ config, store, primaryProvider, fallbackProvider }) {
    super();
    this.config = config;
    this.store = store;
    this.primaryProvider = primaryProvider;
    this.fallbackProvider = fallbackProvider;
    this.timer = null;
    this.notificationTimer = null;
    this.inFlight = null;
    this.stopped = false;
    this.status = {
      state: "starting",
      source: null,
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastError: null,
      nextPollAt: null,
      lastSampleReason: null,
    };

    this.primaryProvider.on?.("rateLimitsUpdated", () => {
      clearTimeout(this.notificationTimer);
      this.notificationTimer = setTimeout(
        () => this.sampleNow("notification"),
        500,
      );
    });
  }

  async start() {
    this.stopped = false;
    await this.sampleNow("startup");
    this.#schedule();
  }

  #schedule() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    const delay = this.config.pollIntervalSeconds * 1000;
    this.status.nextPollAt = new Date(Date.now() + delay).toISOString();
    this.timer = setTimeout(async () => {
      await this.sampleNow("poll");
      this.#schedule();
    }, delay);
  }

  async sampleNow(reason = "manual", options = {}) {
    if (this.stopped) return null;
    if (this.inFlight) {
      const existing = await this.inFlight;
      if (options.afterInFlight && !this.stopped) {
        return this.sampleNow(reason);
      }
      return existing;
    }
    const sampling = this.#sample(reason);
    this.inFlight = sampling;
    try {
      return await sampling;
    } finally {
      if (this.inFlight === sampling) this.inFlight = null;
    }
  }

  async #sample(reason) {
    this.status.lastAttemptAt = new Date().toISOString();
    const forcePersist = new Set([
      "manual",
      "session_end",
      "shutdown",
      "standalone",
      "startup",
    ]).has(reason);
    let ingestion;
    try {
      const raw = await this.primaryProvider.getRateLimits();
      const nowEpoch = Date.now() / 1000;
      ingestion = await this.store.ingestRateLimits(raw, {
        source: this.config.demo ? "demo" : "app-server",
        sampleReason: reason,
        forcePersist,
        sampledAtEpoch: nowEpoch,
        sampledAt: new Date(nowEpoch * 1000).toISOString(),
      });
      this.status = {
        ...this.status,
        state: "online",
        source: this.config.demo ? "demo" : "app-server",
        lastSuccessAt: new Date().toISOString(),
        lastError: null,
        lastSampleReason: reason,
      };
    } catch (primaryError) {
      try {
        const fallback = await this.fallbackProvider.getLatestRateLimits();
        ingestion = await this.store.ingestRateLimits(fallback.raw, {
          source: "session-log",
          sampleReason: reason,
          forcePersist,
          sampledAt: fallback.sampledAt,
          sampledAtEpoch: fallback.sampledAtEpoch,
        });
        this.status = {
          ...this.status,
          state: "degraded",
          source: "session-log",
          lastSuccessAt: new Date().toISOString(),
          lastError: sanitizeErrorText(primaryError.message),
          lastSampleReason: reason,
        };
      } catch (fallbackError) {
        this.status = {
          ...this.status,
          state: "offline",
          source: null,
          lastError: sanitizeErrorText(
            `${primaryError.message}；回退读取失败：${fallbackError.message}`,
          ),
        };
        ingestion = {
          accepted: [],
          resets: [],
          current: this.store.currentSamples(),
        };
      }
    }

    const update = {
      status: this.getStatus(),
      ...ingestion,
    };
    this.emit("update", update);
    return update;
  }

  getStatus() {
    return { ...this.status };
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.notificationTimer);
    try {
      await this.inFlight;
    } catch {
      // The provider is closed below; the last status already contains the error.
    }
    await this.primaryProvider.close?.();
  }
}

module.exports = {
  QuotaSampler,
};
