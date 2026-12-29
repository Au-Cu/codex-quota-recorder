const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { Automation, defaults, allowed } = require("../src/automation");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quota-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = { dataDir: dir, live: true };
  let a = new Automation(config),
    now = 1798564000;
  const state = (a.db.accounts.test = {
    settings: { ...defaults, warm: true, resume: true },
    windows: {},
    events: [],
    jobs: [],
    done: {},
    log() {},
  });
  const r = {
    limitId: "codex",
    planType: "plus",
    credits: { hasCredits: false, unlimited: false },
    primary: { windowDurationMins: 300, usedPercent: 0 },
    secondary: { windowDurationMins: 10080, usedPercent: 0 },
  };
  const f = {
    r,
    state,
    jobs: [{ key: "a/1", id: "a", time: 12, cwd: "foo" }],
    calls: [],
    restart() {
      a = new Automation(config);
      f.state = a.db.accounts.test;
      f.state.log = () => {};
    },
    async run() {
      now += 60;
      for (const w of [r.primary, r.secondary])
        if (!f.fixed) w.resetsAt = now + w.windowDurationMins * 60;
      await a.tick(
        f.state,
        r,
        now,
        () => f,
        async (j) => {
          f.calls.push(j?.id || "warm");
          if (f.fail) throw Error("CLI");
        },
      );
    },
  };
  return f;
}
for (const [name, slots] of Object.entries({
  "5h": ["primary"],
  week: ["secondary"],
  early: ["primary"],
  both: ["primary", "secondary"],
  sleep: ["primary"],
  shutdown: ["secondary"],
  restart: ["primary"],
  offline: ["secondary"],
}))
  test(name, async (t) => {
    const f = fixture(t);
    for (const k of slots) f.r[k].usedPercent = 100;
    await f.run();
    assert.equal(f.calls.length, 0);
    f.restart();
    for (const k of slots) f.r[k].usedPercent = 0;
    await f.run();
    f.restart();
    await f.run();
    assert.deepEqual(f.calls, ["a"]);
  });
for (const name of [
  "credits",
  "partial",
  "busy",
  "denied",
  "paused",
  "missing",
  "selected",
  "project",
])
  test(name, async (t) => {
    const f = fixture(t);
    if (name === "partial") f.r.secondary.usedPercent = 100;
    if (name === "credits") f.r.credits.hasCredits = true;
    if (name === "busy") f.busy = true;
    if (name === "missing") delete f.r.primary.usedPercent;
    if (name === "denied") f.r.ordinaryUsageAllowed = false;
    if (name === "paused") f.state.settings.paused = true;
    if (["selected", "project"].includes(name)) f.state.settings.policy = name;
    await f.run();
    assert.equal(f.calls.length, 0);
  });
for (const name of ["moving", "fixed", "running", "unconfirmed", "multiple"])
  test(name, async (t) => {
    const f = fixture(t);
    f.jobs = [];
    f.busy = name === "running";
    f.fail = name === "unconfirmed";
    for (let i = 0; i < 9; i++) {
      await f.run();
      f.fixed = name === "fixed";
      f.restart();
    }
    assert.equal(f.calls.length, f.busy || f.fixed ? 0 : 1);
  });
for (const name of ["cancel", "manual", "archive", "delete", "complete"])
  test(name, async (t) => {
    const f = fixture(t);
    f.busy = true;
    await f.run();
    f.busy = false;
    if (name === "cancel") {
      f.state.done["a/1"] = "cancel";
      f.state.jobs = [];
    } else f.jobs = [];
    await f.run();
    assert.deepEqual(f.calls, []);
  });
test("one at a time", async (t) => {
  const f = fixture(t);
  f.state.settings.policy = "all";
  f.jobs.push({ id: "b", key: "b/1" });
  await f.run();
  await f.run();
  assert.deepEqual(f.calls, ["a"]);
  f.jobs.shift();
  await f.run();
  assert.deepEqual(f.calls, ["a", "b"]);
});
test("ambiguous submit survives crash", async (t) => {
  const f = fixture(t);
  f.fail = true;
  await f.run();
  f.restart();
  await f.run();
  assert.deepEqual(f.calls, ["a"]);
});
