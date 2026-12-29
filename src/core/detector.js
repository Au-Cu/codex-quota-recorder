"use strict";

const { streamKey } = require("./normalizer");

function nearlyEqual(left, right, epsilon = 0.001) {
  if (left === null || right === null) return left === right;
  return Math.abs(Number(left) - Number(right)) <= epsilon;
}

function detectReset(previous, current, config) {
  if (!previous || !current) return null;
  if (streamKey(previous) !== streamKey(current)) return null;
  if (current.sampledAtEpoch <= previous.sampledAtEpoch) return null;

  const usageDrop = previous.usedPercent - current.usedPercent;
  const remainingJump =
    current.remainingPercent - previous.remainingPercent;
  const resetToFresh =
    current.usedPercent <= config.freshResetMaxUsedPercent &&
    usageDrop > 0.001;
  const significantDrop =
    usageDrop >= config.minUsageDropPercent || resetToFresh;

  const previousReset = Number(previous.resetsAt);
  const currentReset = Number(current.resetsAt);
  const hasPreviousReset = Number.isFinite(previousReset) && previousReset > 0;
  const hasCurrentReset = Number.isFinite(currentReset) && currentReset > 0;
  const resetTimeAdvanced =
    hasPreviousReset &&
    hasCurrentReset &&
    currentReset > previousReset + 60;
  const tolerance = config.scheduledToleranceSeconds;
  const crossedScheduledBoundary =
    hasPreviousReset &&
    previous.sampledAtEpoch < previousReset + tolerance &&
    current.sampledAtEpoch >= previousReset - tolerance;

  if(previous.usedPercent===0 && current.usedPercent===0 &&
     Math.abs(previousReset-previous.sampledAtEpoch-previous.windowMinutes*60)<10 &&
     Math.abs(currentReset-current.sampledAtEpoch-current.windowMinutes*60)<10)return null;
  const scheduledRollover =
    resetTimeAdvanced && crossedScheduledBoundary;
  if (!significantDrop && !scheduledRollover) return null;

  const observationGapSeconds =
    current.sampledAtEpoch - previous.sampledAtEpoch;
  const expectedPollSeconds = Math.max(
    1,
    Number(config.pollIntervalSeconds) || 60,
  );
  const gapThresholdSeconds = Math.max(
    expectedPollSeconds + 5,
    expectedPollSeconds * (Number(config.offlineGapFactor) || 2.5),
  );
  const observedAcrossGap =
    observationGapSeconds > gapThresholdSeconds;
  const windowSeconds =
    Number(current.windowMinutes || previous.windowMinutes) * 60;
  const scheduleAdvanceSeconds =
    resetTimeAdvanced ? currentReset - previousReset : 0;
  const resetWindowsAdvanced =
    Number.isFinite(windowSeconds) && windowSeconds > 0
      ? Math.max(0, Math.round(scheduleAdvanceSeconds / windowSeconds))
      : resetTimeAdvanced
        ? 1
        : 0;
  const possibleMultipleResets =
    observedAcrossGap &&
    ((windowSeconds > 0 && observationGapSeconds >= windowSeconds) ||
      resetWindowsAdvanced > 1);

  let kind = "usage_drop";
  if (crossedScheduledBoundary) {
    kind = "scheduled";
  } else if (
    hasPreviousReset &&
    current.sampledAtEpoch < previousReset - tolerance
  ) {
    kind = "early_or_manual";
  } else if (resetTimeAdvanced) {
    kind = "window_rollover";
  }

  let confidence = "medium";
  if (significantDrop && resetToFresh) confidence = "high";
  else if (significantDrop && resetTimeAdvanced) confidence = "high";
  else if (!significantDrop && scheduledRollover) confidence = "medium";

  return {
    eventKey: [
      streamKey(current),
      previous.sampledAtEpoch,
      current.sampledAtEpoch,
      previous.usedPercent,
      current.usedPercent,
    ].join(":"),
    detectedAt: current.sampledAt,
    detectedAtEpoch: current.sampledAtEpoch,
    kind,
    confidence,
    timingConfidence: observedAcrossGap
      ? possibleMultipleResets
        ? "low"
        : "medium"
      : "high",
    limitId: current.limitId,
    limitName: current.limitName,
    planType: current.planType || previous.planType,
    slot: current.slot,
    windowMinutes: current.windowMinutes,
    windowLabel: current.windowLabel,
    beforeRemainingPercent: previous.remainingPercent,
    afterRemainingPercent: current.remainingPercent,
    beforeUsedPercent: previous.usedPercent,
    afterUsedPercent: current.usedPercent,
    usageDropPercent: usageDrop,
    remainingJumpPercent: remainingJump,
    previousSampledAt: previous.sampledAt,
    currentSampledAt: current.sampledAt,
    previousResetsAt: previous.resetsAt,
    previousResetsAtIso: previous.resetsAtIso,
    newResetsAt: current.resetsAt,
    newResetsAtIso: current.resetsAtIso,
    source: current.source,
    resetTimeChanged: !nearlyEqual(previous.resetsAt, current.resetsAt),
    observationMode: observedAcrossGap
      ? "gap_recovery"
      : "continuous",
    observedAcrossGap,
    observationGapSeconds,
    gapThresholdSeconds,
    beforeObservation: observedAcrossGap
      ? "last_known_before_gap"
      : "continuous_last_sample",
    resetWindowsAdvanced,
    possibleMultipleResets,
  };
}

module.exports = {
  detectReset,
};
