// Diagnostic only, never merged: applies one deliberate defect at a time to throwaway copies and records which tests reject it.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [root, work] = process.argv.slice(2);
const G = "src/core/forge/providers/github/", A = "src/core/axi/", W = "src/core/orchestrator/workflowEvidence.ts";
const B = G + "manyRuns.bounded.test.ts", F = G + "finishedRuns.test.ts";
const breaks = [
  ["none (baseline)", [], [B, F, A+"manyRuns.channel.test.ts", A+"appToolAnswers.test.ts", A+"appToolRefusals.test.ts", A+"servedAppCommands.test.ts", A+"appToolHelp.test.ts", A+"appToolCommands.integration.test.ts", "src/core/session/toolCrossing.test.ts", "src/core/forge/providers/gitlab/workflows.test.ts", G+"runChecks.test.ts"]],
  ["a run whose attempts differ is taken from the batch", [[G+"watchReads.ts", "if (suite.every?.totalCount !== checks.length * attempt) return undefined;", ""]], [B]],
  ["a check no Actions job made counts as a job", [[G+"watchReads.ts", '!ACTIONS_JOB.test(check.externalId ?? "") ||', ""]], [B]],
  ["a run answered as another run is taken", [[G+"watchReads.ts", "if (node?.databaseId !== id || !attempt || suite?.status", "if (!attempt || suite?.status"]], [B]],
  ["failed jobs without whole steps are taken", [[G+"watchReads.ts", "(conclusion !== null && FAILED_JOB.has(conclusion) && !itsSteps)", "false"]], [B]],
  ["a run list past one answer's length is not remembered", [[G+"runCalls.ts", "this.heardList(method, path, caught.answer);", "{}"]], [B]],
  ["known runs are shared across sign-ins", [[G+"finishedRuns.ts", "return `${reader}\\n${runId}`;", "return `\\n${reader.split(\"\\n\")[1]}\\n${runId}`;"]], [B, F]],
  ["a rerun forgets nothing", [[G+"finishedRuns.ts", 'if (key.includes(`\\n${project}\\n`)) this.drop(key);', "void key;"]], [B, F]],
  ["a job is answered under any run", [[G+"finishedRuns.ts", "const job = known?.jobs.get(jobId);", "const job = known?.jobs.get(jobId) ?? [...this.known.values()].map((k) => k.jobs.get(jobId)).find(Boolean);"], [G+"workflows.ts", "if (job.runId !== runId)", "if (!known && job.runId !== runId)"]], [B, F]],
  ["a known job is never used", [[G+"workflows.ts", "if (!known) return undefined;", "return undefined;"]], [B]],
  ["a finished run is known for ever", [[G+"finishedRuns.ts", " || this.now() - known.at > FINISHED_RUN_KNOWN_MS", ""]], [F]],
  ["the room kept has no end", [[G+"finishedRuns.ts", "this.items <= (this.options.maxItems ?? FINISHED_RUNS_MAX_ITEMS)", "this.items >= 0"]], [F]],
  ["a spent allowance stops nothing", [[W, "if (allowanceResetOf(caught) !== undefined) spent = why;", ""]], [B]],
  ["a run left out counts as read", [[W, "    for (const [at, id] of runIds.entries()) {", '    for (const known of readings.values()) if (typeof known !== "string") this.observe(taskId, known);\n    for (const [at, id] of runIds.entries()) {']], [B]],
  ["a job's log is not refused for several runs", [[W, "if (ids.length > 1 && (save ||", "if (ids.length > 99 && (save ||"]], [B, A+"manyRuns.channel.test.ts"]],
  ["every run of a read goes alone", [[W, "(await context.workflows.runs?.(runIds)) ??", ""]], [B, A+"manyRuns.channel.test.ts"]],
  ["several pipelines answer the first alone", [[W, "if (runIds.length > 1) return this.readMany(taskId, context, runIds);", ""]], ["src/core/forge/providers/gitlab/workflows.test.ts"]],
  ["several runs are not shaped", [[A+"appToolAnswers.ts", "if (RUN_HEADING.test(rawText.slice(0, 64))) return shapeManyRuns(commandName, rawText);", ""]], [A+"appToolAnswers.test.ts", A+"manyRuns.channel.test.ts"]],
  ["the command takes one run id", [["src/core/pi/forgeTools.ts", "Type.Array(Type.Integer({ minimum: 1 }), { minItems: 1, maxItems: WORKFLOW_RUNS_A_READ }),", ""]], [A+"appToolRefusals.test.ts", A+"manyRuns.channel.test.ts"]],
  ["the help does not say to pass many", [["src/core/pi/forgeTools.ts", "Repeat; up to 50", "Run id"], ["src/core/pi/forgeTools.ts", ", up to 50 in one call", ""]], [A+"servedAppCommands.test.ts", A+"manyRuns.channel.test.ts"]],
  ["help leaves out a list's limit", [[A+"appToolCommands.ts", 'if (field.kind === "json" || field.oneOrMany) return', 'if (field.kind === "json") return']], [A+"appToolHelp.test.ts"]],
  ["one repeated id reads back as a list", [[A+"appToolCommands.ts", "field.oneOrMany && items.length === 1 ? items[0] : items", "items"]], [A+"appToolCommands.integration.test.ts"]],
  ["a work computer sends the first run alone", [["src/core/helper/toolCallbacks.ts", "[{ ...read, runIds: [runId as number, ...more] }]", "[read]"]], ["src/core/session/toolCrossing.test.ts"]],
  ["an older home is asked anyway", [["src/core/helper/toolCallbacks.ts", "if (!listsChange(options.homeChanges?.() ?? null, READ_MANY_RUNS))", "if (false)"]], ["src/core/session/toolCrossing.test.ts"]],
  ["a run read by hand records no checks", [[W, "recordRunChecks(this.options.tasks, taskId, run, now);", ""]], [G+"runChecks.test.ts"]],
];
const results = [];
function copy(n) {
  const at = join(work, `copy-${n}`);
  rmSync(at, { recursive: true, force: true }); mkdirSync(at, { recursive: true });
  for (const name of readdirSync(root)) {
    if ([".git", "node_modules", "out", "dist"].includes(name)) continue;
    execFileSync("cp", ["-R", join(root, name), join(at, name)]);
  }
  symlinkSync(join(root, "node_modules"), join(at, "node_modules"));
  return at;
}
async function one(at, [name, edits, files]) {
  const kept = new Map();
  for (const [file, from, to] of edits) {
    const path = join(at, file), now = readFileSync(path, "utf8");
    if (!kept.has(path)) kept.set(path, now);
    if (!now.includes(from)) { results.push({ name, error: `no such text in ${file}` }); for (const [p, s] of kept) writeFileSync(p, s); return; }
    writeFileSync(path, now.replaceAll(from, () => to));
  }
  const out = join(at, "result.json"); rmSync(out, { force: true });
  let said = "";
  await new Promise((done) => {
    const child = spawn("node_modules/.bin/vitest", ["run", ...files, "--maxWorkers=1", "--reporter=json", `--outputFile=${out}`], { cwd: at });
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (said += d));
    child.on("exit", done);
  });
  for (const [p, s] of kept) writeFileSync(p, s);
  let r; try { r = JSON.parse(readFileSync(out, "utf8")); } catch { results.push({ name, error: said.slice(-1500) }); return; }
  const failed = r.testResults.flatMap((f) => [...f.assertionResults.filter((t) => t.status === "failed").map((t) => ({ test: t.fullName, why: (t.failureMessages[0] ?? "").slice(0, name.startsWith("none") ? 1500 : 260) })), ...(f.assertionResults.length ? [] : [{ test: f.name, why: f.message?.slice(0, 900) }])]);
  results.push({ name, passed: r.numPassedTests, failed });
}
breaks.splice(0, breaks.length, ...breaks.filter(([name]) => name === "a job is answered under any run"), ["none (baseline)", [], [B, F]]);
const queue = [...breaks];
const LANES = [1, 2, 3];
await Promise.all(LANES.map(async (n) => { const at = copy(n); for (let b; (b = queue.shift()); ) { await one(at, b); writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 1)); } }));
for (const r of results) console.log(`\n## ${r.name}: ${r.error ? `ERROR ${r.error}` : `${r.passed} passed, ${r.failed.length} failed`}${(r.failed ?? []).map((f) => `\n - ${f.test}\n   ${f.why.replaceAll("\n", " | ")}`).join("")}`);
for (const n of LANES) rmSync(join(work, `copy-${n}`), { recursive: true, force: true });

// A defect no test rejects, one that could not be applied, or a failing baseline ends the run red; a planned failure does not.
const baseline = new Set((results.find((r) => r.name.startsWith("none"))?.failed ?? []).map((f) => f.test));
const wrong = results.filter((r) => r.error || (r.name.startsWith("none") ? r.failed.length > 0 : r.failed.every((f) => baseline.has(f.test))));
console.log(`\n${results.length - wrong.length} of ${breaks.length} as planned`);
if (wrong.length || results.length !== breaks.length) { console.log(`Not as planned: ${wrong.map((r) => r.name).join("; ")}`); process.exit(1); }
