// Does Podman's own long-lived helper, `catatonit -P`, stay after any question to it, and which quits leave one?
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { Questions, RUNTIMES } from "../../worker-environments/drivers/container/runtimes.ts";
import { RUNTIMES as KILLED } from "../../worker-environments/drivers/container/runtimes-killed.ts";

const helpers = () => readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { return readFileSync(`/proc/${p}/cmdline`, "utf8").startsWith("catatonit\0-P"); } catch { return false; } });
const fresh = () => {
  const home = mkdtempSync(join(tmpdir(), "infinitary-home-"));
  const rt = mkdtempSync(join(tmpdir(), "rt-"));
  return { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), XDG_DATA_HOME: join(home, ".local/share"), XDG_RUNTIME_DIR: rt };
};
/** What a round left; the round's own helpers are ended after the count. */
const tally = async (before: string[]) => {
  await pause(100);
  const left = helpers().filter((p) => !before.includes(p));
  if (left.length) sample ??= execFileSync("ps", ["-o", "pid,ppid,pgid,sid,args", "-p", left.join(",")], { encoding: "utf8" });
  for (const p of left) process.kill(Number(p), "SIGKILL");
  return left.length;
};
let sample: string | undefined;
for (const args of [["version"], ["info"], ["info"], ["ps"]]) {
  const before = helpers();
  const { status } = spawnSync("podman", args, { env: fresh(), stdio: "ignore" });
  console.log("plain", JSON.stringify({ command: `podman ${args[0]}`, status, helpersLeft: await tally(before) }));
}
{
  const env = fresh(), before = helpers();
  const first = spawnSync("podman", ["info"], { env, stdio: "ignore" }).status;
  const one = helpers().filter((p) => !before.includes(p));
  spawnSync("podman", ["info"], { env, stdio: "ignore" });
  const two = helpers().filter((p) => !before.includes(p));
  console.log("plain twice, same runtime folder", JSON.stringify({ first, sameHelper: one.join() === two.join(), count: two.length }));
  await tally(before);
}
for (const side of ["killed", "fix"] as const)
  for (const delay of [20, 60, 100, 150, 200, 300, 400, 500, 600, 1500]) {
    let left = 0, answered = 0;
    for (let n = 0; n < 5; n++) {
      const env = fresh(), before = helpers(), questions = new Questions(), quit = new AbortController();
      let done = false;
      const asked = (side === "fix" ? RUNTIMES.podman(() => env, questions) : KILLED.podman(() => env, quit.signal)).host().then(() => (done = true), () => {});
      await pause(delay);
      if (done) answered++;
      if (side === "fix") await questions.end(); else quit.abort();
      await asked;
      left += (await tally(before)) ? 1 : 0;
    }
    console.log(side, JSON.stringify({ quitAfterMs: delay, rounds: 5, answeredBeforeQuit: answered, roundsLeavingHelper: left }));
  }
console.log(sample);
