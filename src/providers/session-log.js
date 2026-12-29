"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function listJsonlFiles(root, maxFiles = 1000) {
  const files = [];
  const pending = [root];
  while (pending.length && files.length < maxFiles) {
    const directory = pending.pop();
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(fullPath);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const stats = await fs.stat(fullPath);
          files.push({ path: fullPath, mtimeMs: stats.mtimeMs });
        } catch {
          // The active rollout can rotate between readdir and stat.
        }
      }
    }
  }
  return files
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, 30);
}

async function readTail(file, maxBytes = 2 * 1024 * 1024) {
  let handle;
  try {
    handle = await fs.open(file, "r");
    const stats = await handle.stat();
    const start = Math.max(0, stats.size - maxBytes);
    const buffer = Buffer.alloc(stats.size - start);
    await handle.read(buffer, 0, buffer.length, start);
    let text = buffer.toString("utf8");
    if (start > 0) {
      const newline = text.indexOf("\n");
      text = newline >= 0 ? text.slice(newline + 1) : "";
    }
    return text;
  } finally {
    await handle?.close();
  }
}

function extractLatestRateLimits(text) {
  const lines = text.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.includes('"token_count"') || !line.includes("rate_limit")) {
      continue;
    }
    try {
      const event = JSON.parse(line);
      const payload = event.payload;
      const rateLimits = payload?.rate_limits || payload?.rateLimits;
      if (event.type === "event_msg" && payload?.type === "token_count" && rateLimits) {
        const sampledAtEpoch = Date.parse(event.timestamp) / 1000;
        return {
          raw: rateLimits,
          sampledAt: event.timestamp,
          sampledAtEpoch: Number.isFinite(sampledAtEpoch)
            ? sampledAtEpoch
            : undefined,
        };
      }
    } catch {
      // Ignore a partial active line.
    }
  }
  return null;
}

class SessionLogProvider {
  constructor() {
    const codexHome =
      process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
    this.sessionsRoot = path.join(codexHome, "sessions");
  }

  async getLatestRateLimits() {
    const files = await listJsonlFiles(this.sessionsRoot);
    let latest = null;
    for (const file of files) {
      let candidate;
      try {
        candidate = extractLatestRateLimits(await readTail(file.path));
      } catch {
        continue;
      }
      if (
        candidate &&
        (!latest ||
          (candidate.sampledAtEpoch || 0) > (latest.sampledAtEpoch || 0))
      ) {
        latest = candidate;
      }
    }
    if (!latest) {
      throw new Error("Codex 会话日志中尚无可用的限额快照。");
    }
    return latest;
  }
}

module.exports = {
  SessionLogProvider,
  extractLatestRateLimits,
  listJsonlFiles,
  readTail,
};
