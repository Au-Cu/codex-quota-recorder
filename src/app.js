"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");

const { loadConfig } = require("./config");
const { QuotaStore } = require("./core/store");
const { CodexAppServerProvider } = require("./providers/appserver");
const { MockProvider } = require("./providers/mock");
const { SessionLogProvider } = require("./providers/session-log");
const { QuotaSampler } = require("./sampler");
const { DashboardServer } = require("./web/server");

const projectRoot = path.resolve(__dirname, "..");
const packageJson = require(path.join(projectRoot, "package.json"));

function openBrowser(url) {
  if (process.platform === "win32") {
    const child = spawn("explorer.exe", [url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return;
  }
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

async function writeServiceDescriptor(config) {
  const descriptorFile = path.join(config.dataDir, "service.json");
  const temporary = `${descriptorFile}.tmp-${process.pid}`;
  const descriptor = {
    version: packageJson.version,
    projectRoot,
    appPath: path.join(projectRoot, "src", "app.js"),
    nodePath: process.execPath,
    dataDir: config.dataDir,
    host: config.host,
    port: config.port,
    dashboardUrl: `http://${config.host.includes(":") ? `[${config.host}]` : config.host}:${config.port}`,
    updatedAt: new Date().toISOString(),
  };
  await fs.writeFile(
    temporary,
    `${JSON.stringify(descriptor, null, 2)}\n`,
    "utf8",
  );
  try {
    await fs.rename(temporary, descriptorFile);
  } catch (error) {
    if (error.code !== "EEXIST" && error.code !== "EPERM") throw error;
    await fs.rm(descriptorFile, { force: true });
    await fs.rename(temporary, descriptorFile);
  }
  return descriptor;
}

async function main() {
  const config = loadConfig(projectRoot);
  if (config.demo && !process.env.CODEX_QUOTA_DATA_DIR) {
    config.dataDir = path.join(projectRoot, ".demo-data");
    config.pollIntervalSeconds = 3;
    config.sampleHeartbeatMinutes = 1;
  }

  const store = new QuotaStore(config);
  await store.init();
  await writeServiceDescriptor(config);

  const primaryProvider = config.demo
    ? new MockProvider()
    : new CodexAppServerProvider(config);
  const fallbackProvider = new SessionLogProvider();
  const sampler = new QuotaSampler({
    config,
    store,
    primaryProvider,
    fallbackProvider,
  });

  if (config.sampleOnce) {
    const update = await sampler.sampleNow("standalone", {
      afterInFlight: true,
    });
    await sampler.stop();
    console.log(
      JSON.stringify({
        ok: update?.status?.state !== "offline",
        state: update?.status?.state || "offline",
        sampledAt: update?.status?.lastSuccessAt || null,
        windows: update?.current?.length || 0,
        resetsDetected: update?.resets?.length || 0,
      }),
    );
    return;
  }

  let dashboard;
  const pidFile = path.join(config.dataDir, "quota-recorder.pid");
  let shuttingDown = false;

  async function shutdown(trigger = "shutdown") {
    if (shuttingDown) return;
    shuttingDown = true;
    if(dashboard?.auto){dashboard.auto.config.live=false;dashboard.auto.revision++}
    console.log(`正在关闭限额记录器（${trigger}），先保存最后一次额度…`);

    let timeout;
    const finalSample = sampler
      .sampleNow("shutdown", { afterInFlight: true })
      .catch((error) => {
        console.error(`关闭前最终采样失败：${error.message}`);
      });
    await Promise.race([
      finalSample,
      new Promise((resolve) => {
        timeout = setTimeout(resolve, config.shutdownSampleTimeoutMs);
      }),
    ]);
    clearTimeout(timeout);

    await sampler.stop();
    await dashboard?.close();
    try {
      await fs.rm(pidFile, { force: true });
    } catch {
      // A stale PID file is harmless and will be replaced next start.
    }
  }

  dashboard = new DashboardServer({
    config,
    store,
    sampler,
    version: packageJson.version,
    requestShutdown: () => {
      void shutdown("local-api");
    },
  });

  await dashboard.start();
  if(config.service&&!config.demo){
    const {Automation}=require('./automation')
    const file=path.join(config.dataDir,'automation-install.json')
    const opts=await fs.readFile(file,'utf8').then(t=>JSON.parse(t.replace(/^\uFEFF/,''))).catch(()=>({}))
    const auto=dashboard.auto=new Automation({...config,exe:opts.exe,live:opts.enabled===true})
    sampler.on('update',()=>{if(!shuttingDown)void auto.check()})
  }
  const displayHost = config.host.includes(":")
    ? `[${config.host}]`
    : config.host;
  const url = `http://${displayHost}:${config.port}`;
  await fs.writeFile(pidFile, `${process.pid}\n`, "utf8");

  console.log(`Codex 限额记录器已独立启动：${url}`);
  console.log(`记录目录：${config.dataDir}`);
  if (config.service) {
    console.log("后台服务模式：Codex 退出后仍会继续采样。");
  }
  if (config.demo) console.log("当前为演示模式，不会读取真实账户。");

  sampler.start().catch((error) => {
    console.error(`首次采样失败：${error.message}`);
  });

  if (config.openBrowser) {
    setTimeout(() => openBrowser(url), 500);
  }

  process.once("SIGINT", async () => {
    await shutdown("SIGINT");
    process.exit(0);
  });
  process.once("SIGTERM", async () => {
    await shutdown("SIGTERM");
    process.exit(0);
  });
  if (process.platform !== "win32") {
    process.once("SIGHUP", async () => {
      await shutdown("SIGHUP");
      process.exit(0);
    });
  }
}

main().catch((error) => {
  if (error.code === "EADDRINUSE") {
    const config = loadConfig(projectRoot);
    const displayHost = config.host.includes(":")
      ? `[${config.host}]`
      : config.host;
    const url = `http://${displayHost}:${config.port}`;
    console.error(`记录器似乎已经在运行：${url}`);
    if (config.openBrowser) openBrowser(url);
    process.exitCode = 0;
  } else {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
});

module.exports = {
  main,
  writeServiceDescriptor,
};
