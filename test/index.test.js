const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { scan, Automation, deliver } = require("../src/automation");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const f = require("./usage-limit.json").database_failure;
test("read only Codex index integration", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quota-index-"));
  const prev = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  const db = (name) => new DatabaseSync(path.join(dir, name + ".sqlite"));
  const state = db("state_5"),
    history = db("thread_history_1"),
    goals = db("goals_1"),
    queue = db("queue_1");
  t.after(() => {
    for (const d of [state, history, goals, queue]) d.close();
    if (prev) process.env.CODEX_HOME = prev;
    else delete process.env.CODEX_HOME;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  state.exec(
    "create table threads(id,cwd,source,name,creator_account_id,creator_user_id,model_provider,rollout_path,archived)",
  );
  state
    .prepare("insert into threads values(?,?,?,?,?,?,?,?,0)")
    .run(f.thread_id, dir, "vscode", "demo", "a", "u", "openai", __filename);
  history.exec(
    "create table thread_turns(thread_id,turn_id,status,error_json,completed_at,rollout_ordinal)",
  );
  history
    .prepare("insert into thread_turns values(?,?,?,?,?,1)")
    .run(f.thread_id, f.turn_id, f.status, f.error_json, f.completed_at);
  goals.exec(
    "create table thread_goals(thread_id,status,updated_at_ms,goal_id)",
  );
  queue.exec("create table queued_items(thread_id)");
  const jobs = (a = "a", b = 0) => scan("u", a, b).jobs;
  assert.equal(jobs().length, 1);
  assert.equal(jobs("b").length, 0);
  assert.equal(jobs("a", f.completed_at).length, 0);
  goals
    .prepare("insert into thread_goals values(?,?,1,?)")
    .run(f.thread_id, "usage_limited", "g");
  assert.equal(jobs()[0].goal, "g");
  const rpc = {
    request: async (m, x) => {
      if (m === "thread/turns/list")
        return {
          data: [
            {
              status: "failed",
              error: JSON.parse(f.error_json),
              id: f.turn_id,
            },
          ],
        };
      if (m === "thread/goal/set")
        assert.deepEqual(x, {
          threadId: f.thread_id,
          status: "active",
          origin: "automatic",
        });
      return {
        goal: {
          status: m.endsWith("get") ? "usageLimited" : "active",
          tokenBudget: 500,
        },
      };
    },
  };
  await deliver(rpc, null, jobs()[0]);
  goals.exec("update thread_goals set status='paused'");
  assert.equal(jobs().length, 0);
  goals.exec("delete from thread_goals");
  state.exec("update threads set archived=1");
  assert.equal(jobs().length, 0);
  state.exec("update threads set archived=0");
  history.exec("update thread_turns set status='interrupted'");
  assert.equal(jobs().length, 0);
  history.exec("update thread_turns set status='failed',error_json='{}'");
  assert.equal(jobs().length, 0);
  state.exec("delete from threads");
  assert.equal(jobs().length, 0);
  const a = new Automation({ dataDir: dir, live: true });
  await a.check();
  assert.match(a.status, /cli/);
});
