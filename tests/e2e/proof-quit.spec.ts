import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { closeApp, type LaunchedApp, launchApp } from "./launch";
import { openProject, projectLine } from "./projects";

/**
 * Throwaway live proof, never merged. Each container app's program on the app's search path is a
 * recorder: it notes each question, waits until the test opens its gate, then runs the real program
 * and notes its end. A question with a start and no end was cut while the real program ran. A
 * recorder that hangs starts a child and never answers.
 */
const SIDE = process.env.PROOF_SIDE ?? "fix";
const REAL = process.env.PROOF_REAL === "1";
const OUT = process.env.PROOF_OUT ?? join(process.cwd(), "proof-quit.log");
const say = (line: string) => {
  console.log(line);
  appendFileSync(OUT, `${line}\n`);
};
const APPS = ["docker", "podman", ...(process.platform === "darwin" ? ["container"] : [])];
const realOf = (name: string) =>
  execFileSync("/bin/sh", ["-c", `command -v ${name} || true`], { encoding: "utf8" }).trim();

type Kit = ReturnType<typeof kit>;
/** `gateFrom` is the first question of an app that waits for its gate; `hang` never answers. */
function kit(apps: readonly string[], mode: { hang?: boolean; gateFrom?: Record<string, number> }) {
  const root = scratchDir("infinitary-proof-");
  const bin = join(root, "bin");
  const log = join(root, "asked");
  const gate = join(root, "gate");
  mkdirSync(bin);
  writeFileSync(log, "");
  const now = `$(${process.platform === "darwin" ? "perl -MTime::HiRes=time -e 'printf \"%d\", time*1000'" : "date +%s%3N"})`;
  for (const name of apps) {
    const from = mode.gateFrom?.[name] ?? 1;
    const body = mode.hang
      ? `sleep 600 &\necho "${now} ${name} $$ child $!" >>"${log}"\nwait`
      : `n=$(grep -c " ${name} [0-9]* ask " "${log}")
if [ "$n" -ge ${from} ]; then while [ ! -e "${gate}" ]; do sleep 0.01; done; fi
echo "${now} ${name} $$ start" >>"${log}"
"${realOf(name)}" "$@"; code=$?
echo "${now} ${name} $$ end $code" >>"${log}"
exit $code`;
    writeFileSync(join(bin, name), `#!/bin/bash\necho "${now} ${name} $$ ask $1" >>"${log}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, gate, lines: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
}

type Row = { pid: string; line: string };
const rows = (): Row[] =>
  execFileSync("ps", ["-axww", "-o", "pid=,ppid=,pgid=,stat=,args="], { encoding: "utf8" })
    .split("\n")
    .map((line) => ({ pid: line.trim().split(/\s+/)[0] ?? "", line: line.trim() }))
    .filter(({ line }) => !/^\S+\s+\S+\s+\S+\s+Z/.test(line))
    // Podman's helper for all of a person's Podman commands: any command, `podman version` too, leaves it.
    .filter(({ line }) => !/ catatonit -P$/.test(line));
const PROGRAMS = /(^|[\s/])(podman|dpkg-query|docker|docker-[a-z]+|catatonit|conmon)(\s|$)/;

/** Quits the app, opening the gate `openAt` ms after the quit is asked, and reads what is left as its process ends. */
async function quitAndRead(app: LaunchedApp, used: Kit, base: Set<string>, openAt?: number) {
  const stuck = [...used.lines()].sort((a, b) => Number(b.includes(" docker ")) - Number(a.includes(" docker "))).flatMap((line) => / (\d+) child (\d+)/.exec(line)?.slice(1) ?? []);
  const child = app.app.process();
  let left: Row[] = [];
  // The quit reaches its questions as it begins, so a program that must be running then starts before it.
  if (openAt !== undefined && openAt < 0) {
    writeFileSync(used.gate, "");
    await new Promise((done) => setTimeout(done, -openAt));
  }
  const asked = performance.now();
  let endedAt = 0;
  let cutAt: number | undefined;
  const exited = new Promise<void>((done) =>
    child.once("exit", () => {
      endedAt = performance.now() - asked;
      left = rows().filter(({ pid, line }) => !base.has(pid) && (PROGRAMS.test(line) || stuck.includes(pid)));
      done();
    }),
  );
  const watching = setInterval(() => {
    const [first] = stuck;
    if (!first || cutAt !== undefined) return;
    try {
      process.kill(Number(first), 0);
    } catch {
      cutAt = performance.now() - asked;
    }
  }, 5);
  if (openAt !== undefined && openAt >= 0) setTimeout(() => writeFileSync(used.gate, ""), openAt);
  const how = await closeApp(app.app);
  await exited;
  clearInterval(watching);
  const asks = used.lines();
  // Long enough for a question asked after the quit to show, and for a cut program to say it ended.
  await new Promise((done) => setTimeout(done, 1_500));
  const later = used.lines().slice(asks.length);
  await app.close();
  if (SIDE === "fix") expect(endedAt).toBeLessThan(11_500);
  for (const { pid } of left)
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {}
  return { how, endedAt, cutAt, left: left.map(({ line }) => line), asks, later };
}
type Read = Awaited<ReturnType<typeof quitAndRead>>;
/** The questions whose real program had started and had not ended when the app's process ended. */
const cutOf = ({ asks }: Read) => {
  const started = asks.filter((line) => / start$/.test(line)).map((line) => line.split(" ")[2]);
  return started.filter((pid) => !asks.some((line) => new RegExp(` ${pid} end `).test(line)));
};
const tell = (name: string, read: Read) =>
  say(
    `${SIDE} | ${name} | ${read.how}, app ended at ${read.endedAt.toFixed(0)} ms${read.cutAt === undefined ? "" : `, stand-in gone at ${read.cutAt.toFixed(0)} ms`} | real programs running at the end of the quit: ${cutOf(read).length} | left: ${read.left.length}\n${[...read.asks.map((line) => `    ${line}`), ...read.later.map((line) => `    after the app ended: ${line}`), ...read.left.map((line) => `    LEFT ${line}`)].join("\n")}`,
  );

const start = (used: Kit, given: { userDataDir?: string; homeDir?: string } = {}) =>
  launchApp({
    withMockProvider: true,
    ...given,
    env: { PATH: `${used.bin}:${process.env.PATH ?? ""}` },
  });
async function openPage(page: Page, name = "website") {
  const { repo } = await page.evaluate(
    (project) => window.infinitary.repos.setup({ kind: "init", name: project }),
    name,
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Projects", exact: true }).click();
  await expect(projectLine(page, repo.id)).toBeVisible();
  return openProject(page, repo.id);
}
const asksOf = (used: Kit, name: string) =>
  used.lines().filter((line) => line.includes(` ${name} `) && / ask /.test(line)).length;

test.describe.configure({ mode: "serial" });
/** When this app's quit reaches its container questions, or on main when its process ends. */
let reaches = 0;

test("a question that never answers, from the project's page", async () => {
  test.setTimeout(120_000);
  for (let round = 1; round <= 3; round++) {
    const used = kit(APPS, { hang: true });
    const base = new Set(rows().map(({ pid }) => pid));
    const app = await start(used);
    await openPage(app.page);
    await expect.poll(() => used.lines().filter((line) => line.includes(" child ")).length).toBe(APPS.length);
    const read = await quitAndRead(app, used, base);
    tell(`stuck, project page, round ${round}`, read);
    expect(read.how).toBe("quit");
    if (SIDE === "fix") expect(read.left).toEqual([]);
    else expect(read.left.length).toBeGreaterThanOrEqual(2 * APPS.length);
    expect(read.later.filter((line) => line.includes(" ask "))).toEqual([]);
    reaches = read.cutAt ?? read.endedAt;
  }
});

test("a question that never answers, from the start's sweep of two container apps", async () => {
  test.setTimeout(120_000);
  for (let round = 1; round <= 3; round++) {
    const used = kit(APPS, { hang: true });
    const userDataDir = scratchDir("infinitary-proof-data-");
    for (const name of ["docker", "podman"]) mkdirSync(join(userDataDir, "environments", name), { recursive: true });
    const base = new Set(rows().map(({ pid }) => pid));
    const app = await start(used, { userDataDir });
    await expect.poll(() => used.lines().filter((line) => line.includes(" child ")).length).toBe(1);
    const read = await quitAndRead(app, used, base);
    tell(`stuck, start's sweep of docker then podman, round ${round}`, read);
    if (SIDE === "fix") {
      expect(read.left).toEqual([]);
      expect(asksOf(used, "docker")).toBe(1);
      expect(asksOf(used, "podman")).toBe(0);
    } else expect(read.left.length).toBeGreaterThan(0);
  }
});

test("the real programs, from the project's page, then the same home again", async () => {
  test.skip(!REAL, "needs the real container apps");
  test.setTimeout(10 * 60_000);
  let left = 0;
  let cutAndAgain = 0;
  for (const before of [500, 400, 300, 200, 100, 50]) {
    const used = kit(APPS, {});
    const base = new Set(rows().map(({ pid }) => pid));
    const app = await start(used);
    await openPage(app.page);
    await expect.poll(() => APPS.every((name) => asksOf(used, name) > 0)).toBe(true);
    const { userDataDir, homeDir } = app;
    expect(existsSync(join(homeDir, ".local/share/containers"))).toBe(false);
    const read = await quitAndRead(app, used, base, reaches - before);
    tell(`real, project page, new home, programs started ${before} ms before`, read);
    left += read.left.length;
    if (SIDE !== "fix") continue;
    expect(read.left).toEqual([]);
    const podmanCut = cutOf(read).some((pid) => read.asks.some((line) => line.includes(` podman ${pid} start`)));
    const store = existsSync(join(homeDir, ".local/share/containers"));
    const again = kit(APPS, {});
    writeFileSync(again.gate, "");
    const next = await start(again, { userDataDir, homeDir });
    const settings = await openPage(next.page, "second");
    const option = settings.getByRole("combobox", { name: m.settingsProjectsRunsIn() }).locator('option[value="podman"]');
    await expect.poll(() => again.lines().filter((line) => / podman \d+ end 0/.test(line)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect(option).toHaveText("Podman");
    say(`    the same home again (podman cut before: ${podmanCut}, its store begun: ${store}): Runs in reads "${await option.textContent()}"\n${again.lines().map((line) => `        ${line}`).join("\n")}`);
    await next.close();
    if (podmanCut) cutAndAgain++;
    rmSync(join(homeDir, ".local/share/containers"), { recursive: true });
  }
  if (SIDE === "fix") expect(cutAndAgain).toBe(0);
  else expect(left).toBeGreaterThan(0);
});

test("the real programs, from the start's sweep, at each question it asks Podman", async () => {
  test.skip(!REAL, "needs the real container apps");
  test.setTimeout(10 * 60_000);
  let left = 0;
  const cut = { 1: 0, 2: 0, 3: 0 };
  for (const question of [1, 2, 3] as const)
    for (const before of question === 3 ? [120, 80, 50, 30] : [400, 200, 80]) {
      const used = kit(APPS, { gateFrom: { docker: 99, podman: question } });
      const userDataDir = scratchDir("infinitary-proof-data-");
      for (const name of ["docker", "podman"]) mkdirSync(join(userDataDir, "environments", name), { recursive: true });
      const base = new Set(rows().map(({ pid }) => pid));
      const app = await start(used, { userDataDir });
      await expect.poll(() => asksOf(used, "podman"), { timeout: 20_000 }).toBe(question);
      const read = await quitAndRead(app, used, base, reaches - before);
      tell(`real, start's sweep, podman question ${question}, started ${before} ms before`, read);
      left += read.left.length;
      if (cutOf(read).length > 0) cut[question]++;
      if (SIDE === "fix") {
        expect(read.left).toEqual([]);
        expect(asksOf(used, "podman")).toBe(question);
      }
    }
  say(`${SIDE} | sweep rounds with a real podman running at the quit, by question: ${JSON.stringify(cut)}`);
  if (SIDE === "fix") for (const count of Object.values(cut)) expect(count).toBe(0);
  else expect(left).toBeGreaterThan(0);
});
