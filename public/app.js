"use strict";

const COLORS = ["#36c785", "#6286ff", "#ff745a", "#a16ae8"];
const state = {
  status: null,
  samples: [],
  resets: [],
  refreshTimer: null,
};

const elements = {
  servicePill: document.querySelector("#service-pill"),
  serviceText: document.querySelector("#service-text"),
  refreshButton: document.querySelector("#refresh-button"),
  pollValue: document.querySelector("#poll-value"),
  sourceValue: document.querySelector("#source-value"),
  windowCount: document.querySelector("#window-count"),
  latestEmpty: document.querySelector("#latest-reset-empty"),
  latestContent: document.querySelector("#latest-reset-content"),
  latestBefore: document.querySelector("#latest-before"),
  latestAfter: document.querySelector("#latest-after"),
  latestCaption: document.querySelector("#latest-caption"),
  latestKind: document.querySelector("#latest-kind"),
  latestTime: document.querySelector("#latest-time"),
  quotaGrid: document.querySelector("#quota-grid"),
  lastSuccess: document.querySelector("#last-success"),
  serviceError: document.querySelector("#service-error"),
  chart: document.querySelector("#history-chart"),
  chartEmpty: document.querySelector("#chart-empty"),
  chartLegend: document.querySelector("#chart-legend"),
  resetBody: document.querySelector("#reset-table-body"),
  tableEmpty: document.querySelector("#table-empty"),
  dataDir: document.querySelector("#data-dir"),
  footerVersion: document.querySelector("#footer-version"),
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatNumber(value, digits = 0) {
  if (!Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString("zh-CN", {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  });
}

function formatDate(value, includeSeconds = false) {
  if (!value) return "未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: includeSeconds ? "2-digit" : undefined,
    hour12: false,
  }).format(date);
}

function sourceLabel(value) {
  return (
    {
      "app-server": "实时接口",
      "session-log": "会话日志",
      demo: "演示数据",
    }[value] || value || "未连接"
  );
}

function kindLabel(kind) {
  return (
    {
      scheduled: "预定时间重置",
      early_or_manual: "疑似提前重置",
      window_rollover: "窗口滚动",
      usage_drop: "额度回升",
    }[kind] || kind || "未知"
  );
}

function observationLabel(reset) {
  if (!reset?.observedAcrossGap) return "连续采样";
  const seconds = Number(reset.observationGapSeconds);
  if (!Number.isFinite(seconds)) return "跨离线区间";
  if (seconds >= 86400) {
    return `跨离线 ${formatNumber(seconds / 86400, 1)} 天`;
  }
  if (seconds >= 3600) {
    return `跨离线 ${formatNumber(seconds / 3600, 1)} 小时`;
  }
  return `跨离线 ${Math.max(1, Math.round(seconds / 60))} 分钟`;
}

function serviceLabel(service) {
  if (!service) return "正在连接";
  return (
    {
      online: "实时监测中",
      degraded: "日志回退中",
      offline: "等待恢复",
      starting: "正在连接",
    }[service.state] || service.state
  );
}

function gaugeClass(remaining) {
  if (remaining <= 20) return "is-low";
  if (remaining <= 50) return "is-medium";
  return "is-high";
}

function renderStatus() {
  const data = state.status;
  if (!data) return;
  const service = data.service || {};
  elements.servicePill.className = `service-pill is-${service.state || "starting"}`;
  elements.serviceText.textContent = serviceLabel(service);
  elements.pollValue.textContent = data.pollIntervalSeconds ?? "—";
  elements.sourceValue.textContent = sourceLabel(service.source);
  elements.windowCount.textContent = data.current?.length || 0;
  elements.dataDir.textContent = data.dataDir || "未知";
  elements.footerVersion.textContent = `v${data.app?.version || "—"}`;

  elements.lastSuccess.textContent = service.lastSuccessAt
    ? `最近成功采样 ${formatDate(service.lastSuccessAt, true)}`
    : "等待第一次成功采样…";

  if (service.lastError) {
    elements.serviceError.hidden = false;
    elements.serviceError.textContent =
      service.state === "degraded"
        ? `实时接口暂不可用，已回退到会话日志：${service.lastError}`
        : service.lastError;
  } else {
    elements.serviceError.hidden = true;
  }

  renderQuotas(data.current || []);
  renderLatest(data.latestReset);
}

function renderQuotas(samples) {
  if (!samples.length) {
    elements.quotaGrid.innerHTML = `
      <article class="quota-card quota-card-placeholder">
        <div class="skeleton skeleton-circle"></div>
        <div class="placeholder-lines">
          <span class="skeleton"></span>
          <span class="skeleton"></span>
        </div>
      </article>`;
    return;
  }

  elements.quotaGrid.innerHTML = samples
    .map((sample) => {
      const remaining = Number(sample.remainingPercent);
      const circumference = 2 * Math.PI * 52;
      const offset = circumference * (1 - remaining / 100);
      return `
        <article class="quota-card">
          <div class="quota-gauge ${gaugeClass(remaining)}">
            <svg viewBox="0 0 120 120" role="img" aria-label="${escapeHtml(sample.windowLabel)}剩余 ${formatNumber(remaining, 1)}%">
              <circle class="gauge-track" cx="60" cy="60" r="52"></circle>
              <circle
                class="gauge-value"
                cx="60"
                cy="60"
                r="52"
                stroke-dasharray="${circumference}"
                stroke-dashoffset="${offset}"
              ></circle>
            </svg>
            <div class="gauge-number">
              <strong>${formatNumber(remaining, remaining % 1 ? 1 : 0)}%</strong>
              <small>REMAINING</small>
            </div>
          </div>
          <div class="quota-info">
            <h3>${escapeHtml(sample.windowLabel)}窗口</h3>
            <p>已使用 ${formatNumber(sample.usedPercent, 1)}%</p>
            <div class="quota-details">
              <div><span>计划重置</span><b>${formatDate(sample.resetsAtIso)}</b></div>
              <div><span>本次采样</span><b>${formatDate(sample.sampledAt, true)}</b></div>
              <div><span>账户计划</span><b>${escapeHtml(sample.planType || "未提供")}</b></div>
            </div>
          </div>
        </article>`;
    })
    .join("");
}

function renderLatest(reset) {
  if (!reset) {
    elements.latestEmpty.hidden = false;
    elements.latestContent.hidden = true;
    return;
  }
  elements.latestEmpty.hidden = true;
  elements.latestContent.hidden = false;
  elements.latestBefore.textContent = `${formatNumber(reset.beforeRemainingPercent, 1)}%`;
  elements.latestAfter.textContent = `${formatNumber(reset.afterRemainingPercent, 1)}%`;
  elements.latestCaption.textContent = `${reset.windowLabel}窗口 · 重置前最后采样 ${formatDate(reset.previousSampledAt, true)} · ${observationLabel(reset)}`;
  elements.latestKind.textContent = kindLabel(reset.kind);
  elements.latestTime.textContent = formatDate(reset.detectedAt, true);
}

function renderTable() {
  if (!state.resets.length) {
    elements.resetBody.innerHTML = "";
    elements.tableEmpty.hidden = false;
    return;
  }
  elements.tableEmpty.hidden = true;
  elements.resetBody.innerHTML = state.resets
    .map(
      (reset) => `
        <tr>
          <td>${formatDate(reset.detectedAt, true)}</td>
          <td>${escapeHtml(reset.windowLabel)}</td>
          <td><span class="table-tag ${reset.kind === "early_or_manual" ? "is-early" : ""}">${escapeHtml(kindLabel(reset.kind))}</span></td>
          <td><strong class="before-value">${formatNumber(reset.beforeRemainingPercent, 1)}%</strong></td>
          <td><strong class="after-value">${formatNumber(reset.afterRemainingPercent, 1)}%</strong></td>
          <td>${formatDate(reset.previousResetsAtIso)}</td>
          <td><span class="table-tag ${reset.observedAcrossGap ? "is-early" : ""}">${escapeHtml(observationLabel(reset))}</span></td>
          <td>${escapeHtml(sourceLabel(reset.source))}</td>
        </tr>`,
    )
    .join("");
}

function streamKey(sample) {
  return `${sample.limitId || "codex"}:${sample.windowMinutes || sample.slot}`;
}

function renderChart() {
  const canvas = elements.chart;
  const rect = canvas.getBoundingClientRect();
  const scale = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(rect.width * scale);
  canvas.height = Math.round(rect.height * scale);
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  const width = rect.width;
  const height = rect.height;
  context.clearRect(0, 0, width, height);

  const valid = state.samples
    .filter(
      (sample) =>
        Number.isFinite(Number(sample.remainingPercent)) &&
        !Number.isNaN(Date.parse(sample.sampledAt)),
    )
    .sort((left, right) => Date.parse(left.sampledAt) - Date.parse(right.sampledAt));
  const groups = new Map();
  for (const sample of valid) {
    const key = streamKey(sample);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(sample);
  }

  const drawable = [...groups.entries()].filter(([, values]) => values.length >= 2);
  elements.chartEmpty.hidden = drawable.length > 0;
  elements.chartLegend.innerHTML = [...groups.entries()]
    .map(([, values], index) => {
      return `<span class="legend-item"><i class="legend-dot legend-color-${index % COLORS.length}"></i>${escapeHtml(values[0].windowLabel)}</span>`;
    })
    .join("");
  if (!drawable.length) return;

  const padding = { top: 16, right: 20, bottom: 34, left: 42 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const minTime = Math.min(...valid.map((sample) => Date.parse(sample.sampledAt)));
  let maxTime = Math.max(...valid.map((sample) => Date.parse(sample.sampledAt)));
  if (maxTime === minTime) maxTime += 1000;
  const x = (time) =>
    padding.left + ((time - minTime) / (maxTime - minTime)) * plotWidth;
  const y = (remaining) =>
    padding.top + (1 - remaining / 100) * plotHeight;

  context.font =
    '10px Inter, "Segoe UI", "Microsoft YaHei", sans-serif';
  context.textBaseline = "middle";
  for (let tick = 0; tick <= 100; tick += 25) {
    const yValue = y(tick);
    context.beginPath();
    context.strokeStyle = "rgba(17, 26, 25, 0.08)";
    context.lineWidth = 1;
    context.moveTo(padding.left, yValue);
    context.lineTo(width - padding.right, yValue);
    context.stroke();
    context.fillStyle = "rgba(17, 26, 25, 0.46)";
    context.textAlign = "right";
    context.fillText(`${tick}%`, padding.left - 10, yValue);
  }

  context.textBaseline = "top";
  context.textAlign = "center";
  context.fillStyle = "rgba(17, 26, 25, 0.46)";
  const timeTicks = 4;
  for (let index = 0; index <= timeTicks; index += 1) {
    const ratio = index / timeTicks;
    const time = minTime + (maxTime - minTime) * ratio;
    const label = new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(time));
    context.fillText(label, padding.left + plotWidth * ratio, height - 22);
  }

  drawable.forEach(([, values], index) => {
    const color = COLORS[index % COLORS.length];
    context.beginPath();
    context.strokeStyle = color;
    context.lineWidth = 2.5;
    context.lineJoin = "round";
    context.lineCap = "round";
    values.forEach((sample, sampleIndex) => {
      const px = x(Date.parse(sample.sampledAt));
      const py = y(Number(sample.remainingPercent));
      if (sampleIndex === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.stroke();
  });

  for (const reset of state.resets) {
    const time = Date.parse(reset.detectedAt);
    if (time < minTime || time > maxTime) continue;
    const px = x(time);
    context.beginPath();
    context.strokeStyle = "rgba(255, 116, 90, 0.45)";
    context.setLineDash([4, 5]);
    context.moveTo(px, padding.top);
    context.lineTo(px, padding.top + plotHeight);
    context.stroke();
    context.setLineDash([]);
  }
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response.json();
}

async function refreshAll() {
  const [status, samples, resets] = await Promise.all([
    fetchJson("/api/status"),
    fetchJson("/api/samples?limit=700"),
    fetchJson("/api/resets?limit=500"),
  ]);
  state.status = status;
  state.samples = samples.items || [];
  state.resets = resets.items || [];
  renderStatus();
  renderTable();
  renderChart();
}

function scheduleRefresh() {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => {
    refreshAll().catch((error) => {
      elements.serviceError.hidden = false;
      elements.serviceError.textContent = `仪表盘刷新失败：${error.message}`;
    });
  }, 250);
}

elements.refreshButton.addEventListener("click", async () => {
  elements.refreshButton.disabled = true;
  elements.refreshButton.textContent = "采样中…";
  try {
    await fetchJson("/api/refresh", { method: "POST" });
    await refreshAll();
  } catch (error) {
    elements.serviceError.hidden = false;
    elements.serviceError.textContent = `手动采样失败：${error.message}`;
  } finally {
    elements.refreshButton.disabled = false;
    elements.refreshButton.textContent = "立即采样";
  }
});

window.addEventListener("resize", () => renderChart());

const events = new EventSource("/api/events");
events.addEventListener("update", scheduleRefresh);
events.addEventListener("error", () => {
  setTimeout(scheduleRefresh, 3000);
});

refreshAll().catch((error) => {
  elements.serviceError.hidden = false;
  elements.serviceError.textContent = `无法载入仪表盘：${error.message}`;
});
setInterval(scheduleRefresh, 30_000);
