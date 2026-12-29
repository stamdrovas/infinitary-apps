import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Locator, test } from "@playwright/test";
import { minimumWindowSize, resizeWindow } from "./layout";
import { regionShot, themed, windowShot } from "./pictures";
import { openProject } from "./projects";
import { launchSecrets } from "./secretsHarness";
import { pressWindowKey } from "./windowKeys";
function stopped() {
  const bin = mkdtempSync(join(tmpdir(), "infinitary-podman-stand-in-"));
  writeFileSync(join(bin, "podman"), "#!/bin/sh\nexit 125\n", { mode: 0o755 });
  return `${bin}:${process.env.PATH ?? ""}`;
}
const OUT = process.env.PICS as string;
test("before", async () => {
  test.setTimeout(240_000);
  const l = await launchSecrets({ env: { PATH: stopped() } });
  try {
    const { app, page } = l;
    const { repo } = await page.evaluate(() => window.infinitary.repos.setup({ kind: "init", name: "website" }));
    await resizeWindow(app, page, { width: 1440, height: 900 });
    await pressWindowKey(app, ",", ["meta"]);
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    const s = await openProject(page, repo.id);
    await themed(app, page, "dark");

    const min = await minimumWindowSize(app);
    const laptop = { width: 1440, height: 900 };
    // Each view at a laptop's size and at the narrowest, back at the laptop's after.
    const both = async (name: string, at: Locator) => {
      for (const [size, box] of [["laptop", laptop], ["narrow", min]] as const) {
        await resizeWindow(app, page, box);
        await at.scrollIntoViewIfNeeded();
        await windowShot(page, join(OUT, `before-${size}-${name}.png`));
      }
      await resizeWindow(app, page, laptop);
    };
    await both("project", s.getByText("Runs in", { exact: true }).first());
    await page.getByRole("tab", { name: "Secrets", exact: true }).click();
    await both("secrets", page.getByRole("tabpanel").first());
  } finally { await l.close(); }
});
