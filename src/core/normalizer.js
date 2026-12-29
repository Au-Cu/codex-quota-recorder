"use strict";

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null);
}

function toFiniteNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function clampPercent(value) {
  const parsed = toFiniteNumber(value);
  if (parsed === null) return null;
  return Math.min(100, Math.max(0, parsed));
}

function windowLabel(minutes, slot) {
  if (minutes === 300) return "5 小时";
  if (minutes === 1440) return "24 小时";
  if (minutes === 10080) return "7 天";
  if (minutes && minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes && minutes % 60 === 0) return `${minutes / 60} 小时`;
  if (minutes) return `${minutes} 分钟`;
  return slot === "primary" ? "主限额" : "次限额";
}

function normalizeRateLimits(raw, metadata = {}) {
  if (!raw || typeof raw !== "object") return [];
  const outer = firstDefined(raw.rateLimits, raw.rate_limits, raw);
  if (!outer || typeof outer !== "object") return [];

  const limitId = String(
    firstDefined(outer.limitId, outer.limit_id, "codex"),
  );
  const limitName = firstDefined(outer.limitName, outer.limit_name, null);
  const planType = firstDefined(
    outer.planType,
    outer.plan_type,
    raw.planType,
    raw.plan_type,
    null,
  );
  const sampledAtEpoch =
    toFiniteNumber(metadata.sampledAtEpoch) || Date.now() / 1000;
  const sampledAt =
    metadata.sampledAt || new Date(sampledAtEpoch * 1000).toISOString();

  const samples = [];
  for (const slot of ["primary", "secondary"]) {
    const window = outer[slot];
    if (!window || typeof window !== "object") continue;

    const usedPercent = clampPercent(
      firstDefined(window.usedPercent, window.used_percent),
    );
    const windowMinutes = toFiniteNumber(
      firstDefined(
        window.windowDurationMins,
        window.window_minutes,
        window.windowMinutes,
      ),
    );
    const resetsAt = toFiniteNumber(
      firstDefined(window.resetsAt, window.resets_at, window.reset_at),
    );
    if (usedPercent === null) continue;

    samples.push({
      sampledAt,
      sampledAtEpoch,
      source: metadata.source || "unknown",
      sampleReason: metadata.sampleReason || "poll",
      limitId,
      limitName,
      planType,
      slot,
      windowMinutes,
      windowLabel: windowLabel(windowMinutes, slot),
      usedPercent,
      remainingPercent: Math.max(0, Math.min(100, 100 - usedPercent)),
      resetsAt,
      resetsAtIso: resetsAt
        ? new Date(resetsAt * 1000).toISOString()
        : null,
    });
  }

  return samples;
}

function streamKey(sample) {
  const duration = sample.windowMinutes || sample.slot;
  return `${sample.limitId || "codex"}:${duration}`;
}

module.exports = {
  clampPercent,
  normalizeRateLimits,
  streamKey,
  windowLabel,
};
