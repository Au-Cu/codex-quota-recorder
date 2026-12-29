"use strict";

const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { URL } = require("node:url");

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function json(response, statusCode, value) {
  const body = JSON.stringify(value);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function csvEscape(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function resetKindLabel(kind) {
  return (
    {
      scheduled: "预定时间重置",
      early_or_manual: "疑似提前重置",
      window_rollover: "窗口滚动",
      usage_drop: "额度回升",
    }[kind] || kind
  );
}

function resetsToCsv(rows) {
  const headers = [
    "检测时间",
    "限额窗口",
    "重置分类",
    "重置前剩余(%)",
    "重置后剩余(%)",
    "重置前已用(%)",
    "重置后已用(%)",
    "重置前最后采样时间",
    "旧计划重置时间",
    "新计划重置时间",
    "数据来源",
    "置信度",
    "观测方式",
    "观测间隔(秒)",
    "可能跨过多次重置",
  ];
  const data = rows.map((row) => [
    row.detectedAt,
    row.windowLabel,
    resetKindLabel(row.kind),
    row.beforeRemainingPercent,
    row.afterRemainingPercent,
    row.beforeUsedPercent,
    row.afterUsedPercent,
    row.previousSampledAt,
    row.previousResetsAtIso,
    row.newResetsAtIso,
    row.source,
    row.confidence,
    row.observedAcrossGap ? "跨记录器离线区间" : "连续采样",
    row.observationGapSeconds,
    row.possibleMultipleResets ? "是" : "否",
  ]);
  return `\uFEFF${[headers, ...data]
    .map((row) => row.map(csvEscape).join(","))
    .join("\r\n")}\r\n`;
}

class DashboardServer {
  constructor({ config, store, sampler, version, requestShutdown }) {
    this.config = config;
    this.store = store;
    this.sampler = sampler;
    this.version = version;
    this.requestShutdown = requestShutdown;
    this.publicRoot = path.join(config.projectRoot, "public");
    this.server = null;
    this.sseClients = new Set();
    this.startedAt = new Date().toISOString();
    this.sampler.on("update", (update) => this.broadcast(update));
  }

  async start() {
    this.server = http.createServer((request, response) => {
      this.#handle(request, response).catch((error) => {
        if (!response.headersSent) {
          json(response, 500, { error: error.message });
        } else {
          response.end();
        }
      });
    });

    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(
        this.config.port,
        this.config.host,
        resolve,
      );
    });
  }

  async #handle(request, response) {
    const displayHost = this.config.host.includes(":")
      ? `[${this.config.host}]`
      : this.config.host;
    const origin = `http://${displayHost}:${this.config.port}`;
    const requestUrl = new URL(request.url, origin);
    const pathname = requestUrl.pathname;
    if(pathname==='/api/automation'&&this.auto){
      if(request.headers.host!==new URL(origin).host || (request.headers.origin&&request.headers.origin!==origin))return json(response,403,{})
      if(request.method==='POST'){
        if(request.headers['x-quota']!=='local')return json(response,403,{})
        let body=''
        request.setEncoding('utf8')
        for await(const part of request){body+=part;if(body.length>16000)return json(response,413,{})}
        try{
          const x=JSON.parse(body)
          if(x.action!=='check')this.auto.edit(x)
          if(x.action==='check')await this.auto.check()
        }catch{return json(response,400,{error:'设置无效或账户已改变'})}
      }
      return json(response,200,this.auto.view())
    }

    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'",
    );

    if (pathname === "/healthz") {
      return json(response, 200, {
        status: "ok",
        service: "codex-quota-recorder",
        version: this.version,
      });
    }

    if (pathname === "/api/status" && request.method === "GET") {
      const [latestReset, resets] = await Promise.all([
        this.store.latestReset(),
        this.store.recentResets(20),
      ]);
      return json(response, 200, {
        app: {
          name: "Codex Quota Recorder",
          version: this.version,
          startedAt: this.startedAt,
        },
        service: this.sampler.getStatus(),
        current: this.store.currentSamples(),
        latestReset,
        automation:this.auto ? {...this.auto.view(),settings:this.auto.s?{...this.auto.s.settings,message:undefined,projects:undefined}:null,jobs:this.auto.s?.jobs.map(()=>0)||[]} : null,
        resetCountPreview: resets.length,
        dataDir: this.store.dataDir,
        pollIntervalSeconds: this.config.pollIntervalSeconds,
        demo: this.config.demo,
        independentOfCodex: true,
      });
    }

    if (pathname === "/api/samples" && request.method === "GET") {
      const limit = Math.min(
        5000,
        Math.max(1, Number(requestUrl.searchParams.get("limit")) || 500),
      );
      return json(response, 200, {
        items: await this.store.recentSamples(limit),
      });
    }

    if (pathname === "/api/resets" && request.method === "GET") {
      const limit = Math.min(
        5000,
        Math.max(1, Number(requestUrl.searchParams.get("limit")) || 500),
      );
      return json(response, 200, {
        items: (await this.store.recentResets(limit)).reverse(),
      });
    }

    if (pathname === "/api/export.csv" && request.method === "GET") {
      const rows = await this.store.recentResets(5000);
      const body = resetsToCsv(rows.reverse());
      response.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="codex-quota-reset-history.csv"',
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
      });
      return response.end(body);
    }

    if (pathname === "/api/refresh" && request.method === "POST") {
      const requestedReason = requestUrl.searchParams.get("reason");
      const allowedReasons = new Set([
        "manual",
        "plugin",
        "session_end",
        "session_start",
      ]);
      const reason = allowedReasons.has(requestedReason)
        ? requestedReason
        : "manual";
      const update = await this.sampler.sampleNow(reason, {
        afterInFlight: reason === "session_end",
      });
      return json(response, 200, {
        ok: true,
        status: update?.status || this.sampler.getStatus(),
      });
    }

    if (pathname === "/api/shutdown" && request.method === "POST") {
      json(response, 202, {
        ok: true,
        message: "Final sampling and graceful shutdown started.",
      });
      setImmediate(() => this.requestShutdown?.());
      return;
    }

    if (pathname === "/api/events" && request.method === "GET") {
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      response.write("event: connected\ndata: {}\n\n");
      this.sseClients.add(response);
      const heartbeat = setInterval(() => {
        response.write(": heartbeat\n\n");
      }, 20_000);
      request.once("close", () => {
        clearInterval(heartbeat);
        this.sseClients.delete(response);
      });
      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return json(response, 405, { error: "Method not allowed" });
    }

    const relative = pathname === "/" ? "index.html" : pathname.slice(1);
    const resolved = path.resolve(this.publicRoot, relative);
    if (
      resolved !== this.publicRoot &&
      !resolved.startsWith(`${this.publicRoot}${path.sep}`)
    ) {
      return json(response, 403, { error: "Forbidden" });
    }

    try {
      const body = await fs.readFile(resolved);
      response.writeHead(200, {
        "Content-Type":
          MIME_TYPES[path.extname(resolved).toLowerCase()] ||
          "application/octet-stream",
        "Content-Length": body.length,
        "Cache-Control":
          path.extname(resolved) === ".html"
            ? "no-cache"
            : "public, max-age=3600",
      });
      if (request.method === "HEAD") return response.end();
      return response.end(body);
    } catch (error) {
      if (error.code === "ENOENT") {
        return json(response, 404, { error: "Not found" });
      }
      throw error;
    }
  }

  broadcast(update) {
    const payload = JSON.stringify({
      at: new Date().toISOString(),
      resetCount: update.resets?.length || 0,
      state: update.status?.state,
    });
    for (const client of this.sseClients) {
      client.write(`event: update\ndata: ${payload}\n\n`);
    }
  }

  async close() {
    for (const client of this.sseClients) client.end();
    this.sseClients.clear();
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
  }
}

module.exports = {
  DashboardServer,
  resetKindLabel,
  resetsToCsv,
};
