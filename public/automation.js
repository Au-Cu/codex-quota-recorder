const el = (id) => document.getElementById(id);
let account;
const switches = ["resume", "warm", "paused"];
const names = {
  reset: "额度重置",
  resumeOK: "续跑确认",
  resumeFail: "续跑失败",
  warmOK: "激活成功",
  warmFail: "激活失败",
  pending: "待恢复",
};
const stamp = (t) => new Date(t * 1000).toLocaleString();
async function load(data) {
  try {
    const res = await fetch(
      "/api/automation",
      data
        ? {
            method: "POST",
            headers: { "X-Quota": "local" },
            body: JSON.stringify({ ...data, account }),
          }
        : {},
    );
    const x = await res.json();
    if (!res.ok) throw Error(x.error || "服务不可用");
    el("state").textContent =
      x.status +
      " · " +
      (x.dry ? "模拟模式" : "自动模式") +
      " · " +
      (x.account || "等待登录");
    if (!x.settings) return;
    if (account !== x.account || data?.message) {
      account = x.account;
      for (const key of switches) el(key).checked = x.settings[key];
      for (const key of ["policy", "message", "hours"])
        el(key).value = x.settings[key];
      el("projects").value = x.settings.projects.join("\n");
      el("notify").replaceChildren();
      for (const [id, title] of Object.entries(names)) {
        const l = document.createElement("label"),
          b = document.createElement("input");
        b.type = "checkbox";
        b.id = id;
        b.checked = !x.settings.mute.includes(id);
        l.append(b, title);
        el("notify").append(l);
      }
    }
    el("jobs").textContent = x.jobs.length ? "" : "暂无待恢复任务";
    for (const j of x.jobs) {
      const p = document.createElement("p");
      p.textContent = [
        stamp(j.time),
        j.name,
        j.cwd,
        j.id,
        j.goal ? "Goal" : "",
        j.reason,
      ].join(" · ");
      for (const [action, title] of [
        ["up", "上移"],
        ["select", j.selected ? "取消选择" : "选中"],
        ["cancel", "排除"],
      ]) {
        const b = document.createElement("button");
        b.textContent = title;
        b.onclick = () => load({ action, key: j.key });
        p.append(b);
      }
      el("jobs").append(p);
    }
    el("events").replaceChildren(
      ...x.events.map((e) => {
        const p = document.createElement("p");
        p.textContent = stamp(e.time) + "  " + e.text;
        return p;
      }),
    );
    if (data) el("feedback").textContent = "已更新";
  } catch (e) {
    el("feedback").textContent = e.message;
    el("state").textContent = "无法更新 · " + e.message;
  }
}
for (const action of ["check", "ack"])
  el(action).onclick = () => load({ action });
el("save").onclick = () =>
  load({
    ...Object.fromEntries(switches.map((k) => [k, el(k).checked])),
    policy: el("policy").value,
    hours: el("hours").value,
    message: el("message").value,
    projects: el("projects")
      .value.split("\n")
      .map((t) => t.trim())
      .filter(Boolean),
    mute: Object.keys(names).filter((k) => !el(k).checked),
  });
load();
setInterval(() => load(), 15000);
