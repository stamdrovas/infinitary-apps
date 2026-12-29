import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { MERGE_WORDS } from "../../src/shared/vocabulary";
import { cleanGitEnv, type GitHttpHost, readAll, startGitHttpHost } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { send } from "./forgeSigninFixtures";
import { type GitHubStub, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { gitIdentityHome } from "./homeFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { taskKey } from "./rails";
import { DESTINATION_STORY_MARKER, DESTINATION_STORY_TITLE, destinationStory } from "./scenarios/destinationStory";
import { shownCard } from "./stack";

/**
 * Observations, not a gate, of the app's source as released: a project whose
 * host refuses the app's own sign-in, cloned by the person in their own
 * terminal and kept on the computer. GitHub, the model and every sign-in are
 * stand-ins.
 */
const OUT = process.env.LAB_OUT as string;
const keep = (name: string, value: unknown) => {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, "around.json");
  const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  all[name] = value;
  writeFileSync(file, JSON.stringify(all, null, 2));
  console.log(`LAB ${name}: ${JSON.stringify(value)}`);
};
/** Only for folders on this disk: a call that reaches a server in this process must be `asPerson`. */
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=Seed", "-c", "user.email=seed@localhost", ...args], { encoding: "utf8", env: cleanGitEnv(), timeout: 30_000, stdio: "pipe" }).trim();
const holds = (authorization: string | undefined, token: string) =>
  Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString().endsWith(`:${token}`);

let stops: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const stop of stops.reverse()) await stop().catch(() => undefined);
  stops = [];
});
const picture = (app: LaunchedApp, name: string) => app.page.screenshot({ path: join(OUT, `${name}.png`), timeout: 15_000 }).catch((error) => console.log(`no picture ${name}: ${error}`));

/** A host whose repositories only GitHub CLI's stand-in sign-in opens; the app's own is refused with `refusal`. */
async function organization(refusal: number): Promise<{ origin: string; host: GitHttpHost; bare: string; refused: string[] }> {
  const root = scratchDir("lab-organization-");
  const seed = join(root, "seed");
  const bare = join(root, "octo", "journey.git");
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "--initial-branch=main");
  git(seed, "commit", "-q", "--allow-empty", "-m", "seed");
  execFileSync("git", ["clone", "-q", "--bare", seed, bare], { env: cleanGitEnv() });
  const host = await startGitHttpHost((authorization) => holds(authorization, "gho_cli_only"));
  host.setRoot(root);
  stops.push(() => host.close());
  const refused: string[] = [];
  const front: Server = createServer(async (req, res) => {
    await readAll(req);
    refused.push(`${req.method} ${req.url}${req.headers.authorization ? " with a sign-in" : ""}`);
    res.writeHead(refusal, { "content-type": "text/plain" });
    res.end(refusal === 404 ? "Repository not found." : "Refused for this sign-in.");
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", () => resolve()));
  stops.push(() => new Promise<void>((resolve) => front.close(() => resolve())));
  return { origin: `http://127.0.0.1:${(front.address() as AddressInfo).port}`, host, bare, refused };
}

/** The stand-in GitHub, except that it refuses the organization's project over its API too. */
async function refusingApi(github: GitHubStub, refusal: number, refused: string[]): Promise<Record<string, string>> {
  const base = github.env.INFINITARY_GITHUB_API_URL as string;
  const front: Server = createServer(async (req, res) => {
    const body = await readAll(req);
    if (/^\/repos\/octo\/journey(?![\w-])/.test(req.url ?? "") || (req.url === "/graphql" && body.includes("journey"))) {
      refused.push(`API ${req.method} ${req.url}`);
      res.writeHead(refusal, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: refusal === 404 ? "Not Found" : "Refused for this sign-in." }));
      return;
    }
    const answer = await fetch(`${base}${req.url}`, {
      method: req.method ?? "GET",
      headers: { authorization: req.headers.authorization ?? "", "content-type": req.headers["content-type"] ?? "application/json" },
      ...(body.length ? { body: new Uint8Array(body) } : {}),
    });
    res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", () => resolve()));
  stops.push(() => new Promise<void>((resolve) => front.close(() => resolve())));
  const origin = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  return Object.fromEntries(Object.entries(github.env).map(([name, value]) => [name, value.replace(base, origin)]));
}

for (const refusal of [403, 404])
  test(`a folder the person cloned, merged on this computer, the app refused with ${refusal}`, async () => {
    test.setTimeout(300_000);
    const name = `refused with ${refusal}`;
    const { origin, host, bare, refused } = await organization(refusal);
    const github = await startGitHubStub();
    stops.push(() => github.close());
    const api = await refusingApi(github, refusal, refused);
    const userDataDir = scratchDir("lab-around-");
    seedGitHubSignIn(userDataDir);
    const parent = scratchDir("lab-clone-");
    const folder = join(parent, "journey");
    /** The person's own terminal, holding GitHub CLI's stand-in sign-in. */
    const asPerson = (cwd: string, ...args: string[]) =>
      new Promise<{ ok: boolean; out: string }>((resolve) => {
        execFile(
          "git",
          ["-C", cwd, "-c", `http.extraHeader=Authorization: Basic ${Buffer.from("octo:gho_cli_only").toString("base64")}`, "-c", `url.${host.origin}/.insteadOf=https://github.com/`, ...args],
          { encoding: "utf8", env: cleanGitEnv(), timeout: 60_000 },
          (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout}${stderr}`.trim().slice(0, 500) }),
        );
      });
    keep(`${name}: cloned in the person's terminal`, await asPerson(parent, "clone", "-q", "https://github.com/octo/journey.git", folder));
    git(folder, "config", "user.name", "Person");
    git(folder, "config", "user.email", "person@localhost");
    const app = await launchApp({
      withMockProvider: true,
      scenarios: [destinationStory(true)],
      userDataDir,
      prepareHome: gitIdentityHome("Person", "person@localhost"),
      env: { ...api, INFINITARY_GIT_UPSTREAM_URL: origin },
    });
    stops.push(() => app.close());
    const { page } = app;
    const repo = () => page.evaluate(async () => (await window.infinitary.repos.list()).find((row) => row.name === "journey"));
    const cards = () => page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title)).catch(() => null);
    try {
      const added = await page.evaluate((path) => window.infinitary.repos.setup({ kind: "adopt", path, name: "journey" }), folder).catch((error) => String(error));
      await expect.poll(async () => Boolean(await repo()), { timeout: 60_000 }).toBe(true);
      const asAdded = await repo();
      keep(`${name}: the folder added`, { added, origin: asAdded?.origin, delivery: asAdded?.delivery });
      await page.evaluate((id) => window.infinitary.repos.configure(id, { delivery: "local-only", autonomy: false }), asAdded?.id as string).catch((error) => keep(`${name}: local merge not set`, String(error)));
      keep(`${name}: where changes go`, (await repo())?.delivery);
      const title = `journey ${DESTINATION_STORY_MARKER}`;
      await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
      const key = await taskKey(page, title);
      const card = shownCard(page, DESTINATION_STORY_TITLE);
      await expect(card).toBeVisible({ timeout: 120_000 });
      await picture(app, `around-${refusal}-card`);
      await card.getByRole("button", { name: MERGE_WORDS.land, exact: true }).click();
      await expect.poll(() => { try { return git(folder, "show", "main:meter.txt"); } catch { return ""; } }, { timeout: 60_000 }).toBe("reads on time");
      const status = () => page.evaluate(async (wanted) => { const row = (await window.infinitary.tasks.board()).tasks.find((each) => each.key === wanted); const all = row ? await window.infinitary.tasks.detail(row.id) : null; return all ? { status: all.status, closedReason: all.closedReason } : null; }, key);
      await expect.poll(async () => (await status())?.status, { timeout: 30_000 }).toBe("done").catch(() => undefined);
      keep(`${name}: merged on the computer`, { task: await status(), main: git(folder, "log", "--format=%s", "main").split(/\r?\n/) });
      keep(`${name}: sent up from the person's own terminal`, { push: await asPerson(folder, "push", "origin", "main"), onTheHost: git(bare, "log", "--format=%s", "main").split(/\r?\n/) });
      await picture(app, `around-${refusal}-merged`);
    } catch (error) {
      keep(`${name}: stopped at`, String(error).replace(/\u001b\[[0-9;]*m/g, "").slice(0, 900));
    } finally {
      const board = await page.evaluate(() => window.infinitary.tasks.board()).catch(() => null);
      keep(`${name}: board`, board?.tasks.map((task) => ({ key: task.key, status: task.status, activity: task.activity })));
      keep(`${name}: cards`, await cards());
      keep(`${name}: what the app asked the host`, refused.slice(0, 40));
      await picture(app, `around-${refusal}-end`);
      const log = join(userDataDir, "logs", "main.log");
      if (existsSync(log)) copyFileSync(log, join(OUT, `around-${refusal}-main.log`));
    }
  });
