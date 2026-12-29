"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFile } = require("node:child_process"),
  { randomUUID, createHash } = require("node:crypto");
const { CodexAppServerProvider } = require("./providers/appserver");
const defaults = {
  resume: false,
  warm: false,
  paused: false,
  policy: "latest",
  projects: [],
  hours: "00:00-00:00",
  mute: [],
  message:
    "请继续上一次因额度耗尽而中断的任务。先检查已有进度及实际文件状态，从中断处继续，避免重复执行已经完成的操作。保持原有目标、约束和授权范围，直至完成原任务并验证结果。如果原任务已经完成，则无需继续。",
};
function allowed(r) {
  const w = [r.primary, r.secondary].filter(Boolean);
  return (
    r.limitId === "codex" &&
    ["plus", "pro", "prolite"].includes(r.planType) &&
    r.ordinaryUsageAllowed !== false &&
    !r.rateLimitReachedType &&
    !r.spendControlReached &&
    !r.individualLimit &&
    r.credits?.hasCredits === false &&
    r.credits.unlimited === false &&
    Number(r.credits.balance || 0) === 0 &&
    w.length === 2 && r.primary.windowDurationMins===300 && r.secondary.windowDurationMins===10080 &&
    w.every(
      (x) =>
        Number.isFinite(x.usedPercent) &&
        x.usedPercent >= 0 &&
        x.usedPercent < 100,
    )
  );
}
function observe(s, r, now) {
  const ready = [];
  for (const w of [r.primary, r.secondary].filter(Boolean)) {
    const m = w.windowDurationMins,
      end = w.resetsAt,
      prev = s.windows[m];
    if (![300, 10080].includes(m)) continue;
    if (
      prev?.sent &&
      end === prev.end &&
      now - prev.time >= 30 &&
      end > now &&
      end - now < m * 60 - 25
    ) {
      if (!s.confirmed?.includes(prev.sent)) {
        s.confirmed = [...(s.confirmed || []), prev.sent].slice(-10);
        s.log("warmOK", "新窗口已激活", now);
      }
    }
    const moving = w.usedPercent === 0 && Math.abs(end - now - m * 60) <= 8;
    if (prev && now - prev.time < 30) continue;
    const count = moving
      ? prev &&
        now - prev.time <= 180 &&
        Math.abs(end - prev.end - (now - prev.time)) <= 8
        ? prev.count + 1
        : 1
      : 0;
    const sent = prev?.sent || 0;
    s.windows[m] = { end, time: now, count, sent };
    if (count >= 3 && now - sent >= m * 60) ready.push(m);
  }
  return ready;
}
function scan(user, account, base) {
  const { DatabaseSync } = require("node:sqlite");
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  function read(file, q, ...args) {
    const d = new DatabaseSync(path.join(home, file + ".sqlite"), {
      readOnly: true,
    });
    try {
      return d.prepare(q).all(...args);
    } finally {
      d.close();
    }
  }
  const threads = read(
    "state_5",
    "SELECT id,cwd,source,name,creator_account_id a,creator_user_id u,model_provider p,rollout_path file FROM threads WHERE archived=0",
  );
  const goals = read(
    "goals_1",
    "SELECT thread_id,status,updated_at_ms stamp,goal_id FROM thread_goals",
  );
  const queued = read("queue_1", "SELECT DISTINCT thread_id FROM queued_items");
  const turns = read(
    "thread_history_1",
    "SELECT thread_id,turn_id id,status,completed_at t,json_extract(error_json,'$.codexErrorInfo') code FROM thread_turns x WHERE NOT EXISTS (SELECT 1 FROM thread_turns y WHERE y.thread_id=x.thread_id AND y.rollout_ordinal>x.rollout_ordinal)",
  );
  let busy = queued.length > 0,
    jobs = [],
    latest = {};
  const boot = Date.now() / 1000 - os.uptime();
  for (const h of threads) {
    const t = turns.find((x) => x.thread_id === h.id),
      g = goals.find((x) => x.thread_id === h.id);
    if (t) latest[h.id] = t;
    if (
      g?.status === "active" ||
      (t?.status === "inProgress" &&
        fs.existsSync(h.file) &&
        fs.statSync(h.file).mtimeMs / 1000 >= boot - 10)
    )
      busy = true;
    if (
      !t ||
      h.a !== account ||
      h.u !== user ||
      h.p !== "openai" ||
      !["vscode", "cli", "exec", "appServer"].includes(h.source)
    )
      continue;
    if (
      !/^[a-f0-9-]{36}$/i.test(h.id) ||
      !fs.existsSync(h.cwd) ||
      !fs.existsSync(h.file)
    )
      continue;
    if (g && !["usageLimited", "usage_limited"].includes(g.status)) continue;
    if (
      t.status !== "failed" ||
      t.code !== "usageLimitExceeded" ||
      !(t.t > base)
    )
      continue;
    if (queued.some((x) => x.thread_id === h.id)) continue;
    jobs.push({
      id: h.id,
      key: h.id + "/" + t.id,
      turn: t.id,
      time: t.t,
      cwd: h.cwd,
      name: h.name || path.basename(h.cwd),
      goal: g?.goal_id,
      stamp: g?.stamp,
      reason: t.code,
    });
  }
  return { busy, latest, jobs: jobs.sort((a, b) => b.time - a.time) };
}
function command(exe, args, cwd) {
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (
      /API_KEY|ACCESS_TOKEN|AUTH_TOKEN|OPENAI_BASE_URL|CODEX_THREAD_ID/i.test(k)
    )
      delete env[k];
  return new Promise((ok, fail) => {
    const child = execFile(
      exe,
      args,
      { cwd, env, windowsHide: true, timeout: 45000, maxBuffer: 1048576 },
      (err, out, stderr) =>
        err
          ? fail(Error("CLI"))
          : ok({ out, warn: /warning|failed/i.test(stderr) }),
    );
    child.stdin.end();
  });
}
async function deliver(p, exe, j, msg, guard = () => {}) {
  if (j) {
    const threadId = j.id;
    const last = (
      await p.request("thread/turns/list", {
        threadId,
        itemsView: "notLoaded",
        limit: 1,
      })
    ).data[0];
    const { goal } = await p.request("thread/goal/get", { threadId });
    if (
      last?.id !== j.turn ||
      last.status !== "failed" ||
      last.error?.codexErrorInfo !== "usageLimitExceeded"
    )
      throw Error("turn");
    if (j.goal) {
      if (goal?.status !== "usageLimited") throw Error("goal");
      guard();
      const result = await p.request("thread/goal/set", {
        threadId,
        status: "active",
        origin: "automatic",
      });
      if (
        result.goal?.status !== "active" ||
        result.goal.tokenBudget !== goal.tokenBudget
      )
        throw Error("goal");
      return;
    }
    if (goal) throw Error("goal");
    guard();
    const result = await command(
      exe,
      ["queue", "--thread", threadId, "--message", msg, "--resume"],
      j.cwd,
    );
    if (result.warn) throw Error("queue");
  } else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quota-"));
    try {
      // Adapted from wavever/CCLimitPing internal/provider/codex.go (MIT).
      const { out } = await command(
        exe,
        [
          "exec",
          "--ephemeral",
          "--json",
          "--skip-git-repo-check",
          "--disable",
          "hooks",
          "--sandbox",
          "read-only",
          "--ignore-user-config",
          "--disable",
          "shell_tool",
          "--disable",
          "multi_agent",
          "-c",
          'model_reasoning_effort="low"',
          "-c",
          'web_search="disabled"',
          "Reply only with OK. Do not use tools.",
        ],
        dir,
      );
      if (
        !out
          .split(/\r?\n/)
          .some((line) => line && JSON.parse(line).item?.text?.trim() === "OK")
      )
        throw Error("reply");
    } finally {
      try {
        fs.rmdirSync(dir);
      } catch {}
    }
  }
}
class Automation {
  constructor(config) {
    this.config = config;
    this.file = path.join(config.dataDir, "automation.json");
    this.db = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, "utf8"))
      : { accounts: {} };
    this.status = "无法确认额度状态";
    this.revision = 0;
  }
  save() {
    const tmp = this.file + "." + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(this.db), { flush: true });
    fs.renameSync(tmp, this.file);
  }
  view() {
    const s = this.s;
    return {
      status: this.status,
      account: this.key,
      settings: s?.settings || null,
      jobs: s?.jobs || [],
      events: s?.events || [],
      next: this.next || null,
      dry: !this.config.live,
    };
  }
  edit(x) {
    const s = this.s;
    if (!s || x.account !== this.key) throw Error("account");
    const a = { ...s.settings };
    for (const k of Object.keys(defaults)) if (Object.hasOwn(x, k)) a[k] = x[k];
    if (
      !["latest", "all", "project", "selected"].includes(a.policy) ||
      !/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(a.hours) ||
      typeof a.message !== "string" ||
      !a.message.trim() ||
      a.message.length > 2000 ||
      /sk-|bearer |cookie:|(?:token|api.key)\s*[:=]/i.test(a.message) ||
      ![a.resume, a.warm, a.paused].every((b) => typeof b === "boolean") ||
      ![a.projects, a.mute].every(
        (v) => Array.isArray(v) && v.every((t) => typeof t === "string"),
      )
    )
      throw Error("settings");
    s.settings = a;
    const i = s.jobs.findIndex((j) => j.key === x.key);
    if (i >= 0) {
      const j = s.jobs[i];
      if (x.action === "cancel") {
        s.done[j.key] = "cancel";
        s.jobs.splice(i, 1);
      }
      if (x.action === "select") j.selected = !j.selected;
      if (x.action === "up" && i)
        s.jobs.splice(i - 1, 0, ...s.jobs.splice(i, 1));
    }
    if (x.action === "ack") s.hold = null;
    this.revision++;
    this.save();
  }
  async check() {
    if (this.running || Date.now() < this.retry || Date.now()-this.checked<15000) return;
    this.checked=Date.now()
    this.running = true;
    const p = new CodexAppServerProvider({
      ...this.config,
      requestTimeoutMs: 8000,
    });
    try {
      let exe = this.config.exe;
      if(exe && !fs.existsSync(exe) && exe.includes('WindowsApps')){
        const result=await command(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command','(Get-AppxPackage OpenAI.Codex).InstallLocation'],this.config.projectRoot)
        const root=result.out.trim()
        if(/^C:\\Program Files\\WindowsApps\\OpenAI\.Codex_[\w.]+__2p2nqsd0c76g0$/i.test(root))exe=path.join(root,'app','resources','codex.exe')
      }
      if (!exe || !fs.existsSync(exe)) throw Error("cli");
      p.executable = exe;
      await p.start();
      const identity = async () => {
        const a = await p.request("account/read", {});
        if (
          a.account?.type !== "chatgpt" ||
          !a.userId ||
          !a.workspaceRouting?.chatgptAccountId ||
          a.workspaceRouting.accountRoutingOverride !== "NO_CONSTRAINT"
        )
          throw Error("identity");
        return [a.userId, a.workspaceRouting.chatgptAccountId];
      };
      const ids = await identity(),
        key = createHash("sha256")
          .update(JSON.stringify(ids))
          .digest("hex")
          .slice(0, 24);
      const now = Math.floor(Date.now() / 1000);
      const first=!Object.keys(this.db.accounts).length;
      const s = (this.db.accounts[key] ??= {
        base: now,
        windows: {},
        settings: {
          ...defaults,
          resume: first && !!this.config.live,
          warm: first && !!this.config.live,
        },
        done: {},
        jobs: [],
        events: [],
      });
      this.key = key;
      this.s = s;
      s.log = (type, text, time = now) => {
        s.events.unshift({ type, text, time, id: randomUUID() });
        s.events.length = Math.min(120, s.events.length);
      };
      const read = async () => {
        const raw = await p.getRateLimits();
        const r = raw.rateLimitsByLimitId?.codex || raw.rateLimits;
        if (
          raw.ordinaryUsageAllowed === false ||
          raw.rateLimits.ordinaryUsageAllowed === false
        )
          r.ordinaryUsageAllowed = false;
        return r;
      };
      const r = await read();
      const get = () => scan(...ids, s.base);
      await this.tick(s, r, now, get, async (j, msg) => {
        const help=await command(exe,[j?'queue':'exec','--help'],this.config.projectRoot)
        const flags=j?['--thread','--message','--resume']:['--ephemeral','--ignore-user-config','--sandbox']
        if(!flags.every(flag=>help.out.includes(flag)))throw Error('CLI')
        const fresh = await read();
        if (
          JSON.stringify(await identity()) !== JSON.stringify(ids) ||
          !allowed(fresh) ||
          Date.now() / 1000 - now > 20 ||
          !this.config.live ||
          this.rev !== this.revision
        )
          throw Error("changed");
        const check = get();
        if (
          check.busy ||
          (j
            ? !check.jobs.some((x) => x.key === j.key && x.stamp === j.stamp)
            : check.jobs.length ||
              !["primary", "secondary"].some(
                (k) =>
                  fresh[k]?.usedPercent === 0 &&
                  s.windows[fresh[k].windowDurationMins]?.sent === now &&
                  Math.abs(
                    fresh[k].resetsAt - now - fresh[k].windowDurationMins * 60,
                  ) <= 10,
              ))
        )
          throw Error("changed");
        await deliver(p, exe, j, msg, () => {
          const current = get();
          if (
            this.rev !== this.revision ||
            current.busy ||
            !current.jobs.some(
              (x) =>
                x.key === j.key && x.goal === j.goal && x.stamp === j.stamp,
            )
          )
            throw Error("changed");
        });
        if (!j) await read();
      });
      this.failures = 0;
      this.retry = 0;
    } catch (e) {
      this.key = null;
      this.s = null;
      this.status =
        "无法确认额度状态 · " +
        (["identity", "cli"].includes(e.message)
          ? e.message
          : e.code === "ERR_SQLITE_ERROR"
            ? "本地索引不可用"
            : "接口或数据异常");
      this.failures = Math.min(5, (this.failures || 0) + 1);
      this.retry = Date.now() + 15000 * 2 ** this.failures;
    } finally {
      await p.close();
      this.running = false;
      this.next = Math.max(this.retry || 0, Date.now() + 60000);
    }
  }
  async tick(s, r, now, get, send) {
    const a = s.settings,
      { jobs, busy, latest = {} } = get();
    for (const w of [r.primary, r.secondary].filter(Boolean)) {
      const prev = s.windows[w.windowDurationMins];
      if (
        prev?.sent &&
        !s.confirmed?.includes(prev.sent) &&
        now - prev.sent >= 240 &&
        !s.warned?.includes(prev.sent)
      ) {
        s.warned = [...(s.warned || []), prev.sent].slice(-10);
        s.log("warmFail", "激活后未确认计时，已停止重试");
      }
    }
    const ready = observe(s, r, now);
    const old = s.jobs;
    s.jobs = old.filter((j) =>
      jobs.some((x) => x.key === j.key && x.stamp === j.stamp),
    );
    for (const x of jobs)
      if (!s.done[x.key] && !s.jobs.some((j) => j.key === x.key)) {
        s.jobs.push({
          ...x,
          account: this.key,
          quota: [r.primary?.usedPercent, r.secondary?.usedPercent],
        });
        s.log("pending", "存在待恢复任务");
      }
    if (s.hold) {
      const h = s.hold;
      const t = latest[h.id];
      if (
        t &&
        t.id !== h.turn &&
        !h.verified &&
        ["inProgress", "completed"].includes(t.status)
      ) {
        h.verified = true;
        s.log("resumeOK", "原会话已有新进度 · " + h.id);
      }
      if (jobs.some((x) => x.key === h.key) || busy) {
        if (!h.verified && !h.warned && now - s.last >= 300) {
          h.warned = true;
          s.log("resumeFail", "未确认续跑，已停止重发");
        }
        this.status = h.verified
          ? "原会话运行中"
          : h.warned
            ? "续跑未确认，请核对执行记录"
            : "已提交，等待原会话确认";
        this.save();
        return;
      }
      s.hold = null;
    }
    this.save();
    const clock = new Date(now * 1000).toTimeString().slice(0, 5),
      [from, to] = a.hours.split("-");
    if (
      a.paused ||
      !(
        from === to ||
        (from < to ? clock >= from && clock < to : clock >= from || clock < to)
      )
    )
      return void (this.status = "自动化已暂停");
    if (!allowed(r))
      return void (this.status =
        r.secondary?.usedPercent >= 100
          ? "等待周额度恢复"
          : "等待额度恢复或订阅授权");
    if (busy) return void (this.status = "已有任务或消息排队");
    const list = s.jobs.filter(
      (j) => !a.projects.length || a.projects.includes(j.cwd),
    );
    const j =
      a.policy === "latest"
        ? [...list].sort((x, y) => y.time - x.time)[0]
        : list.find((x) =>
            a.policy === "selected"
              ? x.selected
              : a.policy !== "project" || a.projects.length,
          );
    if (s.jobs.length && (!j || !a.resume))
      return void (this.status = "待恢复，等待选择或开启");
    if (
      !j &&
      (!ready.length ||
        !a.warm ||
        jobs.some((x) => s.done[x.key] !== "cancel") ||
        now - (s.last || 0) < 18000)
    )
      return void (this.status = "正在监控 · 无待恢复任务");
    if (!this.config.live) return void (this.status = "模拟检查");
    if (j && now - j.time < 60) return void (this.status = "等待中断状态稳定");
    this.rev = this.revision;
    if (j) {
      s.done[j.key] = "submitted";
      s.hold = j;
      if (a.policy === "latest")
        for (const x of list) if (x !== j) s.done[x.key] = "cancel";
      s.jobs = s.jobs.filter((x) => !s.done[x.key]);
    } else for (const m of ready) s.windows[m].sent = now;
    s.last = now;
    this.status = j ? "正在恢复任务" : "正在激活";
    s.log("intent", this.status + (j ? " " + j.id : ""));
    this.save();
    try {
      await send(j, a.message);
      this.status = j ? "已提交，等待原会话确认" : "已请求，等待计时确认";
      s.log("submitted", this.status);
    } catch (e) {
      this.status =
        (j ? "续跑" : "激活") +
        "未确认 · " +
        (["queue", "goal", "turn", "changed", "CLI", "reply"].includes(
          e.message,
        )
          ? e.message
          : "接口失败");
      s.log(j ? "resumeFail" : "warmFail", this.status);
    }
    this.save();
  }
}
module.exports = { Automation, defaults, allowed, scan, observe, deliver };
