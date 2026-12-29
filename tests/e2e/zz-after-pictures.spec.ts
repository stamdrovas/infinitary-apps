import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { keyedService } from "../helpers/keyedServices";
import { minimumWindowSize, resizeWindow } from "./layout";
import { heroShot, regionShot, themed, windowShot } from "./pictures";
import { openProject } from "./projects";
import { pathWithStoppedPodman } from "../helpers/podmanStandIn";
import { launchSecrets } from "./secretsHarness";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";
const OUT = process.env.PICS as string;
const KEY = "e2b_invented-key-for-the-journey";
const E2B = { provider: "E2B" };
test("after", async () => {
  test.setTimeout(240_000);
  const stand = await keyedService("e2b", KEY);
  const l = await launchSecrets({ env: { INFINITARY_CLOUD_SANDBOX_URL: stand.url, PATH: pathWithStoppedPodman() } });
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
        await page.waitForTimeout(700);
        await windowShot(page, join(OUT, `after-${size}-${name}.png`));
      }
      await resizeWindow(app, page, laptop);
    };
    const runsIn = s.getByRole("combobox", { name: m.settingsProjectsRunsIn() });
    await both("project", runsIn);
    await focusOn(runsIn);
    await runsIn.pressSequentially("E2B");
    const form = s.locator('[data-cloud-allow="e2b"]');
    await expect(form).toBeVisible();
    const key = form.getByLabel(m.settingsCloudKeyField(E2B));
    await expect(key).toHaveValue("");
    await both("form-with-key", form);
    await focusOn(key);
    await typeInto(key, "e2b_not-the-key");
    await pressKey(key, "Enter");
    await expect(form).toContainText(m.settingsCloudKeyRefused(E2B));
    await both("form-key-refused", form);
    await key.fill("");
    await focusOn(key);
    await typeInto(key, KEY);
    const limit = form.getByLabel(m.settingsCloudLimitAmount());
    await limit.fill("0");
    await pressKey(limit, "Enter");
    await expect(form).toContainText(m.settingsBudgetAmountWrong());
    await both("form-wrong-amount", form);
    await limit.fill("10");
    await pressKey(limit, "Enter");
    await expect(form).toHaveCount(0);
    await expect(runsIn).toHaveValue("e2b");
    const row = s.getByLabel(m.settingsCloudLimitAmount());
    await both("rows-and-runs-on", row);
    const note = s.locator("[data-info-mark][aria-label*=\"which only\"]");
    console.log("info marks", await s.locator("[data-info-mark]").count());
    await focusOn(note);
    await page.waitForTimeout(500);
    await both("runs-on-note", note);
    await focusOn(row);
    await row.fill("");
    await pressKey(row, "Enter");
    await expect(s).toContainText(m.settingsBudgetAmountWrong());
    await both("row-wrong-amount", row);
    await row.fill("10");
    await pressKey(row, "Enter");
    const remove = s.locator('[data-cloud-key-remove="e2b"]');
    await heroShot(app, page, {
      region: s.getByText(m.settingsProjectsRunsIn(), { exact: true }).first(), anchors: [runsIn, remove], name: "cloud-sandboxes", dir: OUT,
    }).then((pair) => console.log(pair), (error) => console.log("hero refused", error));
    await pressKey(remove, "Enter");
    const confirm = s.locator("[data-cloud-key-confirm]");
    await expect(confirm).toBeVisible();
    await both("remove-asks", confirm);
    await pressKey(s.getByRole("button", { name: m.settingsWebSearchCancel(), exact: true }).last(), "Enter");
    const other = await page.evaluate(async () =>
      (await window.infinitary.repos.setup({ kind: "init", name: "shop" })).repo.id);
    await page.locator("[data-project-back]").click();
    const shop = await openProject(page, other);
    await focusOn(shop.getByRole("combobox", { name: m.settingsProjectsRunsIn() }));
    await page.keyboard.type("E2B");
    const asks = shop.locator('[data-cloud-allow="e2b"]');
    await expect(asks).toBeVisible();
    await both("form-without-key", asks);
    await page.getByRole("tab", { name: "Secrets", exact: true }).click();
    const kept = page.getByText(m.settingsCloudKeyLabel(E2B)).first();
    await expect(kept).toBeVisible();
    await both("secrets", kept);
  } finally { await l.close(); await stand.close(); }
});
