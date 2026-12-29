// Each round asks real Podman in a new home and a new runtime folder, through the app's own code,
// and quits part way. `killed` is the code as it was sent back; `fix` is the code now.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { Questions, RUNTIMES } from "../../worker-environments/drivers/container/runtimes.ts";
import { RUNTIMES as KILLED } from "../../worker-environments/drivers/container/runtimes-killed.ts";

const side = process.argv[2];
const until = Date.now() + Number(process.argv[3]) * 1000;
let rounds = 0, left = 0, cut = 0, running = 0;
const waits: number[] = [];
const read = (path: string) => { try { return readFileSync(path, "utf8").replaceAll("\0", " "); } catch { return undefined; } };
/** The question's programs that still run. One round runs at a time, so each is this round's. */
function programsLeft(): string[] {
  return readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).flatMap((pid) => {
    const line = read(`/proc/${pid}/cmdline`);
    if (!line || !/podman info|dpkg-query/.test(line)) return [];
    if (/\) Z /.test(read(`/proc/${pid}/stat`) ?? ") Z ")) return [];
    return [`${pid} ${line}`];
  });
}
async function once(delay: number) {
  const home = mkdtempSync(join(tmpdir(), "infinitary-home-"));
  const rt = mkdtempSync(join(tmpdir(), "rt-"));
  const env = () => ({ ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), XDG_DATA_HOME: join(home, ".local/share"), XDG_RUNTIME_DIR: rt });
  let done = false;
  const questions = new Questions();
  const quit = new AbortController();
  const runtime = side === "fix" ? RUNTIMES.podman(env, questions) : KILLED.podman(env, quit.signal);
  const asked = runtime.host().then(() => (done = true), () => (done = true));
  await pause(delay);
  if (!done) cut++;
  const at = performance.now();
  if (side === "fix") await questions.end();
  else { quit.abort(); await asked; }
  waits.push(performance.now() - at);
  const still = programsLeft();
  if (still.length) { running++; console.log("STILL RUNNING", still); }
  try { rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { console.log(`[${side} ${delay} ms] ${(e as NodeJS.ErrnoException).code} ${String((e as NodeJS.ErrnoException).path).replace(home, "~")}`); }
  if (existsSync(home)) left++;
  rounds++;
}
console.log(execFileSync("podman", ["--version"], { encoding: "utf8" }).trim());
let next = 0;
await Promise.all([0].map(async () => { while (Date.now() < until) await once(5 + ((next++ * 7) % 200)); }));
waits.sort((a, b) => a - b);
const at = (p: number) => Math.round(waits[Math.floor((waits.length - 1) * p)] ?? 0);
console.log(JSON.stringify({ side, rounds, quitWhileAnswering: cut, homesLeft: left, roundsWithAProgramLeft: running, quitWaitMs: { median: at(0.5), p99: at(0.99), longest: at(1) } }));
process.exit(side === "fix" && (left || running) ? 1 : 0);
