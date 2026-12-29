"use strict";

const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

function sanitizeErrorText(value) {
  return String(value || "")
    .replace(
      /(["']?(?:authorization|token|api[_-]?key|cookie)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi,
      "$1[已隐藏]",
    )
    .replace(/\b(?:sk|sess|eyJ)[A-Za-z0-9._-]{20,}\b/g, "[已隐藏]");
}

function resolveLaunch(projectRoot) {
  const override = process.env.CODEX_QUOTA_CODEX_BIN;
  if (override) {
    const absolute = path.resolve(override);
    if (absolute.endsWith(".js")) {
      return { command: process.execPath, prefixArgs: [absolute] };
    }
    return { command: absolute, prefixArgs: [] };
  }

  const localWrapper = path.join(
    projectRoot,
    "node_modules",
    "@openai",
    "codex",
    "bin",
    "codex.js",
  );
  if (fs.existsSync(localWrapper)) {
    return { command: process.execPath, prefixArgs: [localWrapper] };
  }

  return { command: "codex", prefixArgs: [] };
}

class CodexAppServerProvider extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.child = null;
    this.lines = null;
    this.pending = new Map();
    this.nextId = 1;
    this.startPromise = null;
    this.stderrTail = "";
    this.closedByUser = false;
  }

  async start() {
    if (this.child && this.child.exitCode === null) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.#startProcess();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async #startProcess() {
    this.closedByUser = false;
    this.stderrTail = "";
    const launch = this.executable ? {command:this.executable,prefixArgs:[]} : resolveLaunch(this.config.projectRoot);
    const args = [...launch.prefixArgs, "app-server", "--stdio"];
    const childEnv = { ...process.env, RUST_LOG: "error" };

    // ChatGPT quota must come from Codex's managed login, not an unrelated API
    // key inherited from the shell.
    delete childEnv.OPENAI_API_KEY;
    if(this.executable)for(const k of Object.keys(childEnv))if(/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|OPENAI_BASE_URL/i.test(k))delete childEnv[k];

    const child = spawn(launch.command, args, {
      cwd: this.config.projectRoot,
      env: childEnv,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    this.child = child;

    child.stderr.on("data", (chunk) => {
      this.stderrTail = sanitizeErrorText(
        `${this.stderrTail}${chunk.toString("utf8")}`.slice(-8000),
      );
    });

    child.once("error", (error) => {
      this.#rejectAll(
        new Error(`无法启动 Codex app-server: ${error.message}`),
      );
    });
    child.once("exit", (code, signal) => {
      const suffix = this.stderrTail.trim()
        ? `；${this.stderrTail.trim().slice(-600)}`
        : "";
      const error = new Error(
        `Codex app-server 已退出（code=${code}, signal=${signal}）${suffix}`,
      );
      this.#rejectAll(error);
      this.emit("exit", error);
      this.child = null;
      this.lines?.close();
      this.lines = null;
    });

    this.lines = readline.createInterface({ input: child.stdout });
    this.lines.on("line", (line) => this.#handleLine(line));

    await this.request("initialize", {
      ...(this.executable ? {capabilities:{experimentalApi:true}} : {}),
      clientInfo: {
        name: "codex_quota_recorder",
        title: "Codex Quota Recorder",
        version: require(
          path.join(this.config.projectRoot, "package.json"),
        ).version,
      },
    });
    this.notify("initialized");
  }

  #handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }

    if (Object.hasOwn(message, "id")) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.pending.delete(message.id);
      if (message.error) {
        waiter.reject(
          new Error(
            sanitizeErrorText(
              message.error.message || JSON.stringify(message.error),
            ),
          ),
        );
      } else {
        waiter.resolve(message.result);
      }
      return;
    }

    if (message.method === "account/rateLimits/updated") {
      this.emit("rateLimitsUpdated", message.params || {});
    }
  }

  #rejectAll(error) {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  request(method, params) {
    if (!this.child || this.child.exitCode !== null) {
      return Promise.reject(new Error("Codex app-server 尚未运行。"));
    }
    const id = this.nextId++;
    const message = { method, id };
    if (params !== undefined) message.params = params;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 请求超时。`));
      }, this.config.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  notify(method, params) {
    if (!this.child || this.child.exitCode !== null) return;
    const message = { method };
    if (params !== undefined) message.params = params;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async getRateLimits() {
    await this.start();
    const result = await this.request("account/rateLimits/read");
    const limits = result?.rateLimits || result?.rate_limits;
    if (!limits || (!limits.primary && !limits.secondary)) {
      throw new Error(
        "当前 Codex 登录没有返回 ChatGPT 限额窗口；请确认使用 ChatGPT 账户登录。",
      );
    }
    return result;
  }

  async close() {
    this.closedByUser = true;
    this.#rejectAll(new Error("记录器正在关闭。"));
    if (this.child && this.child.exitCode === null) {
      this.child.kill();
    }
    this.lines?.close();
    this.lines = null;
    this.child = null;
  }
}

module.exports = {
  CodexAppServerProvider,
  resolveLaunch,
  sanitizeErrorText,
};
