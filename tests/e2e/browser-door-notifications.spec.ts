import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { startedPushService } from "../helpers/browserPushService";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { standInBrowserPush } from "./browserNotifications";
import { openDevices } from "./deviceFixtures";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { pairTab } from "./pairedBrowser";
import { pushedCardPrompt, pushedCards } from "./scenarios/pushedCards";
import { expectUpdateSeen, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * Card notifications in a paired browser (docs/browser-door.md,
 * "Notifications"), from the approved plan for them: a browser that turned
 * them on gets each new card and each answered reply while its page is closed,
 * in the words the computer's own notification shows (docs/phone-push.md),
 * sealed to it at its own push service and by nobody else's way; nothing goes while someone is at the
 * page; a press opens the card; Settings -> Devices says when one last showed;
 * and Remove ends them. Settings is driven by keys (docs/keyboard.md).
 */

const SEEN_HERE = "Berth plan";
const FIRST_AWAY = "Harbour choice";
const SECOND_AWAY = "Tide table";

/** Sent past the prompt, since the app's window stays on Settings, where the browser's row is read. */
async function ask(page: Page, title: string): Promise<void> {
  await page.evaluate((text) => window.infinitary.conversation.send(text), pushedCardPrompt(title));
}

const ROUNDS = [
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ n, close: "as written" })),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((n) => ({ n, close: "at the read" })),
];

for (const { n, close } of ROUNDS)
test(`round ${n}, the page closes ${close}`, async () => {
  const userDataDir = scratchDir("infinitary-browser-notifications-");
  const service = await startedPushService();
  const port = await claimedPort();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [pushedCards()],
    env: {
      INFINITARY_BROWSER_DOOR_PORT: String(port),
      INFINITARY_BROWSER_PUSH_SERVICE: service.origin,
    },
  });
  let browser: Browser | undefined;
  try {
    const { page } = launched;
    browser = await chromium.launch();
    const context = await browser.newContext();
    const stood = service.browser();
    await standInBrowserPush(context, stood.subscription);

    const tab = await context.newPage();
    await pairTab(page, tab);
    const row = page.locator("[data-browser-row]");
    await expect(row).toContainText(m.devicesBrowserNotifyOff());

    // Turned on in the browser itself, by keys: the browser asks its person, and both windows say so.
    await openDevices(tab);
    const turnOn = tab.getByRole("button", { name: m.devicesBrowserNotifyTurnOn() });
    await expect(tab.locator("[data-browser-home-screen]")).toHaveText(
      m.devicesBrowserNotifyHomeScreen(),
    );
    await pressKey(turnOn, "Enter");
    await expect(turnOn).toHaveCount(0);
    await expect(row).toContainText(m.devicesBrowserNotifyOn());
    await expect(tab.locator("[data-browser-row]")).toContainText(m.devicesBrowserNotifyOn());

    // While someone is at the page the card is read there, and nothing is posted.
    await leaveSettings(tab);
    const watched = tab.evaluate(
      (title) =>
        new Promise<{ drawn: number; read: number }>((done) => {
          let drawn = 0;
          const look = () => {
            const shown = document.querySelector('[data-stage-entry="shown"]')?.textContent;
            if (shown?.includes(title)) drawn = Date.now();
            else requestAnimationFrame(look);
          };
          look();
          const { cards } = window.infinitary;
          const report = cards.seenUpdate;
          cards.seenUpdate = async (id, life, update) => {
            const answer = await report(id, life, update);
            done({ drawn, read: Date.now() });
            return answer;
          };
        }),
      SEEN_HERE,
    );
    await ask(page, SEEN_HERE);
    let times: { drawn: number; read: number };
    if (close === "at the read") times = await watched;
    else {
      await expect(shownCard(tab, SEEN_HERE)).toBeVisible({ timeout: 30_000 });
      const seen = await tab.evaluate(async () => (await window.infinitary.cards.list())[0]?.id);
      await expectUpdateSeen(tab, seen ?? "");
      times = await watched;
    }
    await tab.close();
    const closed = Date.now();
    await expect(row).not.toContainText(m.devicesBrowserConnected());

    await ask(page, FIRST_AWAY);
    const titles = () => service.posts.map((post) => String(stood.opened(post.body).body).split("\n")[0]);
    await expect.poll(titles, { timeout: 30_000 }).toContain(FIRST_AWAY);
    await ask(page, SECOND_AWAY);
    await expect.poll(titles, { timeout: 30_000 }).toContain(SECOND_AWAY);
    const lost = titles().includes(SEEN_HERE);
    const drawn = times.drawn ? `${times.read - times.drawn} ms after it was drawn` : "as it was drawn";
    console.log(
      `ROUND ${close} ${n}: ${lost ? "LOST" : "held"}; read ${drawn}; closed ${closed - times.read} ms after the read; posted ${JSON.stringify(titles())}`,
    );
    expect(titles()).toEqual([FIRST_AWAY, SECOND_AWAY]);
  } finally {
    await browser?.close();
    await launched.close();
    await service.close();
  }
});
