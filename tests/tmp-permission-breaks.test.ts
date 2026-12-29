import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";

/** A diagnostic, never merged: breaks the permission rule one way at a time in a copy and lists which test each break fails. */
type Break = [name: string, file: string, from: string, to: string, tests: string[]];
const BREAKS = [
  [
    "00 unbroken",
    "src/core/orchestrator/reviewHistory.ts",
    "besidesPermissions(reader.timeline(review.id))",
    "besidesPermissions(reader.timeline(review.id))",
    [
      "src/core/orchestrator/permissionCards.bounded.test.ts",
      "src/core/orchestrator/reviewYes.test.ts",
      "src/core/orchestrator/keepsOpen.test.ts",
      "src/core/orchestrator/reviewAdvices.test.ts"
    ]
  ],
  [
    "01 the builder handoff lists the reviewer permission",
    "src/core/orchestrator/reviewHistory.ts",
    "besidesPermissions(reader.timeline(review.id))",
    "reader.timeline(review.id)",
    [
      "src/core/orchestrator/reviewYes.test.ts"
    ]
  ],
  [
    "02 an earlier change lists the permission of a task built on it",
    "src/core/orchestrator/reviewHistory.ts",
    "besidesPermissions(reader.timeline(task.id))",
    "reader.timeline(task.id)",
    [
      "src/core/orchestrator/permissionCards.bounded.test.ts"
    ]
  ],
  [
    "03 the reviewer is not told of the builder own permission answers",
    "src/core/orchestrator/reviewHistory.ts",
    "const own = reader.timeline(builder.id);",
    "const own = besidesPermissions(reader.timeline(builder.id));",
    [
      "src/core/orchestrator/permissionCards.bounded.test.ts",
      "src/core/orchestrator/reviewYes.test.ts"
    ]
  ],
  [
    "04 a choice is saved without the mark",
    "src/core/orchestrator/cardResolutions.ts",
    "? { permission: true as const }",
    "? {}",
    [
      "src/core/orchestrator/permissionCards.bounded.test.ts"
    ]
  ],
  [
    "05 a reply is saved without the mark",
    "src/core/tasks/taskTurns.ts",
    "        ...(input.permission ? { permission: true } : {}),\n",
    "",
    [
      "src/core/orchestrator/reviewYes.test.ts"
    ]
  ],
  [
    "06 a permission answer counts as an answer to a sent finding",
    "src/core/orchestrator/reportIntake.ts",
    "besidesPermissions(this.options.tasks.timeline(task.id)).findLast(isCaptainWord)",
    "this.options.tasks.timeline(task.id).findLast(isCaptainWord)",
    [
      "src/core/orchestrator/reviewYes.test.ts"
    ]
  ],
  [
    "07 a reply under an ended card is not marked",
    "src/core/orchestrator/crewSteer.ts",
    "(cards.get(source.cardId) ?? cards.ended.get(source.cardId))",
    "cards.get(source.cardId)",
    [
      "src/core/orchestrator/reviewYes.test.ts"
    ]
  ],
  [
    "08 an empty list of steps makes the plan card",
    "src/core/orchestrator/automaticChoice.ts",
    "  if (!offer?.actions.length && !offer?.chain?.parts.length) return undefined;\n  return offer.cardId;",
    "  return offer?.cardId;",
    [
      "src/core/orchestrator/permissionCards.bounded.test.ts",
      "src/core/orchestrator/keepsOpen.test.ts"
    ]
  ],
  [
    "09 the close names no lost question",
    "src/core/orchestrator/lostQuestions.ts",
    "      outlivesReview(card, tasks)\n",
    "      reviewedTaskOf(card, tasks)\n",
    [
      "src/core/orchestrator/reviewYes.test.ts"
    ]
  ],
  [
    "10 the permission card outlives its review",
    "src/core/orchestrator/reviewCard.ts",
    "  return !asksPermission(tasks.get(card.taskId)?.delivery, card);",
    "  return true;",
    [
      "src/core/orchestrator/reviewYes.test.ts",
      "src/core/orchestrator/reviewAdvices.test.ts"
    ]
  ],
  [
    "11 the advice runs on after the answer",
    "src/core/orchestrator/cardActions.ts",
    "      this.stopAdvice(card);\n      this.steerChoice",
    "      this.steerChoice",
    [
      "src/core/orchestrator/reviewAdvices.test.ts"
    ]
  ],
  [
    "12 the advice runs on after the review",
    "src/core/orchestrator/taskClose.ts",
    "          !isReviewAdvice(child.shape) ||\n          !adviceCardUp(this.host.tasks, this.host.cards, closed, child.id),",
    "          !isReviewAdvice(child.shape),",
    [
      "src/core/orchestrator/reviewAdvices.test.ts"
    ]
  ]
] as Break[];

const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(VITEST|TEST|NODE_ENV)/.test(name)),
);

async function run([name, file, from, to, tests]: Break): Promise<string> {
  const copy = join(mkdtempSync(join(tmpdir(), "permission-breaks-")), "copy");
  execFileSync("git", ["worktree", "add", "-q", "--detach", copy, "HEAD"]);
  symlinkSync(join(process.cwd(), "node_modules"), join(copy, "node_modules"));
  execFileSync(process.execPath, ["scripts/generate-messages.ts", "--compiled"], { cwd: copy });
  const text = readFileSync(join(copy, file), "utf8");
  if (text.split(from).length !== 2) return `## ${name}: NO MATCH`;
  writeFileSync(join(copy, file), text.replace(from, () => to));
  const out = await new Promise<string>((done) =>
    execFile(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", "--retry=0", ...tests],
      { cwd: copy, env, maxBuffer: 1 << 28 },
      (error, stdout, stderr) => done(`exit ${error ? error.code : 0}\n${stdout}\n${stderr}`),
    ),
  );
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips the run's colors
  const lines = out.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const failed = [
    ...new Set(lines.filter((line) => /^\s*FAIL /.test(line)).map((line) => line.trim().slice(0, 260))),
  ];
  const total = lines.find((line) => /^\s*Tests /.test(line)) ?? `no total: ${lines.slice(-25).join(" | ")}`;
  return [`## ${name}: ${lines[0]}; ${total.trim()}`, ...failed.map((line) => `   ${line}`)].join("\n");
}

it("lists what each break fails", { timeout: 35 * 60_000 }, async () => {
  const results: string[] = [];
  const queue = [...BREAKS];
  await Promise.all(
    [0, 1, 2].map(async () => {
      for (let next = queue.shift(); next; next = queue.shift()) results.push(await run(next));
    }),
  );
  throw new Error(`BREAKS\n${results.sort().join("\n")}\nEND BREAKS`);
});
