// Runs commands in two WSL environments while others come and go, and shows what wsl.exe says when a command has no code of its own.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
const W = new URL("../worker-environments/", import.meta.url);
const { Bench } = await import(new URL("kit/bench.ts", W));
const { wslLaunch } = await import(new URL("drivers/windows/wsl.ts", W));
const { nameOf } = await import(new URL("drivers/container/ledger.ts", W));
const bench = new Bench({ command: process.argv[2], args: process.argv.slice(3), env: process.env }, "docker.io/alpine/git@sha256:9715cfe170c5ace9f686bf65e325bca30296b8ad7ba20a910e4db2df17a224d5");
bench.facts = await bench.connection.request("initialize", { protocolVersion: "0.1" });
const steady = await Promise.all([bench.create(bench.spec()), bench.create(bench.spec())]);
const idOf = (id) => JSON.parse(readFileSync(join(process.env.WORKENV_DRIVER_STATE, "wsl", nameOf(id), "kept.json"), "utf8")).more.id;
console.log(steady.map(({ id }) => idOf(id)).join());
const until = Date.now() + 240_000;
let ran = 0, odd = 0, churned = 0; const slow = [];
let doing = new Set();
const exec = (id, words, input) => new Promise((done) => {
  const l = wslLaunch(idOf(id), "task", words, {});
  const from = Date.now();
  const c = spawn(l.command, l.args, { env: { ...process.env, ...l.env }, windowsHide: true });
  let out = "", err = "";
  c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d));
  c.stdin.on("error", () => {}); c.stdin.end(input);
  c.once("close", (code) => done({ code, out, err, ms: Date.now() - from }));
});
async function runner(id) {
  while (Date.now() < until) {
    const mark = randomUUID();
    const r = await exec(id, ["/bin/sh", "-c", `echo ${mark} >>/tmp/ran; cat >/dev/null; echo ok`], "x");
    ran++; slow.push(r.ms);
    if (r.code !== 0 || r.out.trim() !== "ok") {
      odd++;
      const during = [...doing].join(",");
      const seen = await exec(id, ["/bin/sh", "-c", `grep -c ${mark} /tmp/ran`]);
      console.log(JSON.stringify({ at: new Date().toISOString(), ...r, out: r.out.replaceAll("\0", ""), during, ranInside: seen.out.trim(), next: seen.code }));
    }
  }
}
async function churn() {
  while (Date.now() < until) {
    try {
      doing.add("create"); const e = await bench.create(bench.spec()); doing.delete("create");
      doing.add("destroy"); await bench.connection.request("environment/destroy", { id: e.id, owner: bench.owner }); doing.delete("destroy");
      churned++;
    } catch (e) { console.log("churn", e.message); }
  }
}
await Promise.all([...steady.flatMap(({ id }) => [runner(id), runner(id)]), churn(), churn(), churn()]);
slow.sort((a, b) => a - b);
console.log(`ran ${ran} odd ${odd} churned ${churned} median ${slow[slow.length >> 1]} max ${slow.at(-1)}`);
await Promise.race([bench.cleanUp(), new Promise((r) => setTimeout(r, 30_000))]);
process.exit(0);
