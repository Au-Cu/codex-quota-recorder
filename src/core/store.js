"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const { detectReset } = require("./detector");
const { normalizeRateLimits, streamKey } = require("./normalizer");

async function pathExists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function appendJsonLine(file, value) {
  await fs.appendFile(file, `${JSON.stringify(value)}\n`, "utf8");
}

async function readStateFile(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function tailJsonLines(file, limit = 500, maxBytes = 4 * 1024 * 1024) {
  let handle;
  try {
    handle = await fs.open(file, "r");
    const stats = await handle.stat();
    if (!stats.size) return [];
    const start = Math.max(0, stats.size - maxBytes);
    const length = stats.size - start;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    let text = buffer.toString("utf8");
    if (start > 0) {
      const firstNewline = text.indexOf("\n");
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : "";
    }
    const rows = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        // A final partial write is ignored and will be retried on the next read.
      }
    }
    return rows.slice(-limit);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  } finally {
    await handle?.close();
  }
}

class QuotaStore {
  constructor(config) {
    this.config = config;
    this.dataDir = config.dataDir;
    this.samplesFile = path.join(this.dataDir, "samples.jsonl");
    this.resetsFile = path.join(this.dataDir, "resets.jsonl");
    this.stateFile = path.join(this.dataDir, "state.json");
    this.stateBackupFile = path.join(this.dataDir, "state.json.bak");
    this.state = {
      version: 1,
      streams: {},
      lastPersistedAt: {},
      updatedAt: null,
    };
    this.knownEventKeys = new Set();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    for (const candidate of [this.stateFile, this.stateBackupFile]) {
      try {
        const loaded = await readStateFile(candidate);
        if (loaded && loaded.version === 1) {
          this.state = {
            version: 1,
            streams: loaded.streams || {},
            lastPersistedAt: loaded.lastPersistedAt || {},
            updatedAt: loaded.updatedAt || null,
          };
          break;
        }
      } catch {
        // Try the backup, then start clean while preserving the damaged file.
      }
    }
    const recentResets = await tailJsonLines(this.resetsFile, 500);
    for (const event of recentResets) {
      if (event.eventKey) this.knownEventKeys.add(event.eventKey);
    }
  }

  currentSamples() {
    return Object.values(this.state.streams).sort(
      (left, right) =>
        (left.windowMinutes || 0) - (right.windowMinutes || 0),
    );
  }

  async ingestRateLimits(raw, metadata = {}) {
    const samples = normalizeRateLimits(raw, metadata);
    return this.ingestSamples(samples, {
      forcePersist: Boolean(metadata.forcePersist),
    });
  }

  async ingestSamples(samples, options = {}) {
    const accepted = [];
    const resets = [];
    let changed = false;

    for (const current of samples) {
      const key = streamKey(current);
      const previous = this.state.streams[key] || null;
      if (
        previous &&
        current.sampledAtEpoch < previous.sampledAtEpoch
      ) {
        continue;
      }

      const reset = detectReset(previous, current, this.config);
      const lastPersistedAt = Number(
        this.state.lastPersistedAt[key] || 0,
      );
      const heartbeatSeconds = this.config.sampleHeartbeatMinutes * 60;
      const valueChanged =
        !previous ||
        previous.usedPercent !== current.usedPercent ||
        previous.resetsAt !== current.resetsAt ||
        previous.planType !== current.planType ||
        previous.source !== current.source;
      const heartbeatDue =
        current.sampledAtEpoch - lastPersistedAt >= heartbeatSeconds;

      if (valueChanged || heartbeatDue || reset || options.forcePersist) {
        await appendJsonLine(this.samplesFile, {
          id: crypto.randomUUID(),
          ...current,
        });
        this.state.lastPersistedAt[key] = current.sampledAtEpoch;
        accepted.push(current);
      }

      if (
        reset &&
        reset.eventKey &&
        !this.knownEventKeys.has(reset.eventKey)
      ) {
        const event = { id: crypto.randomUUID(), ...reset };
        await appendJsonLine(this.resetsFile, event);
        this.knownEventKeys.add(event.eventKey);
        resets.push(event);
      }

      this.state.streams[key] = current;
      changed = true;
    }

    if (changed) {
      this.state.updatedAt = new Date().toISOString();
      await this.saveState();
    }

    return {
      accepted,
      resets,
      current: this.currentSamples(),
    };
  }

  async saveState() {
    const temporary = `${this.stateFile}.tmp-${process.pid}`;
    if (await pathExists(this.stateFile)) {
      try {
        await fs.copyFile(this.stateFile, this.stateBackupFile);
      } catch {
        // The state itself is still authoritative; backup failure is non-fatal.
      }
    }
    await fs.writeFile(
      temporary,
      `${JSON.stringify(this.state, null, 2)}\n`,
      "utf8",
    );
    try {
      await fs.rename(temporary, this.stateFile);
    } catch (error) {
      if (error.code !== "EEXIST" && error.code !== "EPERM") throw error;
      await fs.rm(this.stateFile, { force: true });
      await fs.rename(temporary, this.stateFile);
    }
  }

  async recentSamples(limit = this.config.historyLimit) {
    return tailJsonLines(this.samplesFile, limit);
  }

  async recentResets(limit = this.config.historyLimit) {
    return tailJsonLines(this.resetsFile, limit);
  }

  async latestReset() {
    const rows = await this.recentResets(1);
    return rows[0] || null;
  }
}

module.exports = {
  QuotaStore,
  appendJsonLine,
  tailJsonLines,
};
