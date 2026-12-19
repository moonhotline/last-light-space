import { test, expect, type Page } from "@playwright/test";

test.use({ video: "off" });

const ZERO_SCROLL_VIEWPORTS = [
  { name: "desktop-1920x1080", width: 1920, height: 1080 },
  { name: "desktop-1440x900", width: 1440, height: 900 },
  { name: "laptop-1280x720", width: 1280, height: 720 },
  { name: "short-1280x540", width: 1280, height: 540 },
  { name: "mobile-390x844", width: 390, height: 844 },
] as const;

async function settleLayout(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test("AAA title screen has zero scrollbars, hides in-game chrome, keeps consistent scale, and never soft-locks on feedback", async ({
  page,
}, testInfo) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#world")).toHaveAttribute("data-ready", "true", {
    timeout: 25000,
  });
  await expect(page.locator("#launch")).toBeEnabled({ timeout: 25000 });
  await expect(page.locator("body")).toHaveAttribute("data-panel", "landing");

  await expect
    .poll(() =>
      page.evaluate(() => (window as any).__lastLight?.rendering?.().frames ?? 0),
    )
    .toBeGreaterThan(6);

  for (const vp of ZERO_SCROLL_VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await settleLayout(page);

    await page.locator("#practiceTab").click();
    await expect(page.locator("#soloSeedForm")).toBeVisible();
    await expect(page.locator("#coopForm")).toBeHidden();

    // 1. Zero page or sheet scrollbars
    const metrics = await page.evaluate(() => {
      const root = document.documentElement;
      const landing = document.getElementById("landing");
      const h1 = landing?.querySelector("h1");
      const subtitle = landing?.querySelector(".mission-title");
      return {
        pageOverflowY: root.scrollHeight - window.innerHeight,
        pageOverflowX: root.scrollWidth - window.innerWidth,
        sheetOverflowY: landing ? landing.scrollHeight - landing.clientHeight : -1,
        sheetOverflowX: landing ? landing.scrollWidth - landing.clientWidth : -1,
        h1FontPx: h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0,
        subtitleFontPx: subtitle ? parseFloat(getComputedStyle(subtitle).fontSize) : 0,
      };
    });
    expect(metrics.pageOverflowY, `${vp.name} page vertical overflow`).toBeLessThanOrEqual(0);
    expect(metrics.pageOverflowX, `${vp.name} page horizontal overflow`).toBeLessThanOrEqual(0);
    expect(metrics.sheetOverflowY, `${vp.name} #landing vertical scrollbar`).toBeLessThanOrEqual(0);
    expect(metrics.sheetOverflowX, `${vp.name} #landing horizontal scrollbar`).toBeLessThanOrEqual(0);

    // Guard against legacy media-query regressions inflating title typography on 1080p/720p
    expect(metrics.h1FontPx, `${vp.name} h1 size`).toBeLessThanOrEqual(68);
    expect(metrics.subtitleFontPx, `${vp.name} subtitle size`).toBeLessThanOrEqual(14);

    // 2. Entire #landing lockup fits within the viewport without clipping
    const landingBox = await page.locator("#landing").boundingBox();
    expect(landingBox, `${vp.name} #landing box`).not.toBeNull();
    expect(landingBox!.y).toBeGreaterThanOrEqual(0);
    expect(landingBox!.y + landingBox!.height).toBeLessThanOrEqual(vp.height + 1);
    expect(landingBox!.x).toBeGreaterThanOrEqual(0);
    expect(landingBox!.x + landingBox!.width).toBeLessThanOrEqual(vp.width + 1);

    // 3. In-game chrome is hidden on the title screen
    for (const sel of [
      ".wordmark",
      ".mission-clock",
      "#inventoryButton",
      "#linkState",
      "#snapshot",
      "#camera",
      "#pause",
      ".atmosphere-director-panel",
      ".landing-caption",
    ]) {
      await expect(page.locator(sel), `${vp.name} hide ${sel}`).toBeHidden();
    }

    // 4. Quiet utility controls remain accessible
    await expect(page.locator("#sound")).toBeVisible();
    await expect(page.locator("#feedbackBtn")).toBeVisible();

    // 5. Seed input + randomize button remain aligned and proportional
    const seedBox = await page.locator("#cosmosSeed").boundingBox();
    const randBox = await page.locator("#randomizeSeed").boundingBox();
    expect(seedBox && randBox).toBeTruthy();
    expect(
      Math.abs(seedBox!.y + seedBox!.height - (randBox!.y + randBox!.height)),
    ).toBeLessThanOrEqual(2);
    expect(seedBox!.width).toBeGreaterThan(randBox!.width);

    if (
      vp.name === "desktop-1920x1080" ||
      vp.name === "laptop-1280x720" ||
      vp.name === "mobile-390x844"
    ) {
      await page.screenshot({ path: testInfo.outputPath(`title-${vp.name}.png`) });
    }

    // 6. Co-op tab also fits with zero overflow and aligned #roomCode / #join
    await page.locator("#coopTab").click();
    await expect(page.locator("#coopForm")).toBeVisible();
    await expect(page.locator("#soloSeedForm")).toBeHidden();
    await settleLayout(page);

    const coopOverflow = await page.evaluate(() => {
      const root = document.documentElement;
      const landing = document.getElementById("landing");
      return {
        pageOverflowY: root.scrollHeight - window.innerHeight,
        pageOverflowX: root.scrollWidth - window.innerWidth,
        sheetOverflowY: landing ? landing.scrollHeight - landing.clientHeight : -1,
        sheetOverflowX: landing ? landing.scrollWidth - landing.clientWidth : -1,
      };
    });
    expect(coopOverflow.pageOverflowY).toBeLessThanOrEqual(0);
    expect(coopOverflow.pageOverflowX).toBeLessThanOrEqual(0);
    expect(coopOverflow.sheetOverflowY).toBeLessThanOrEqual(0);
    expect(coopOverflow.sheetOverflowX).toBeLessThanOrEqual(0);

    const roomBox = await page.locator("#roomCode").boundingBox();
    const joinBox = await page.locator("#join").boundingBox();
    expect(roomBox && joinBox).toBeTruthy();
    expect(
      Math.abs(roomBox!.y + roomBox!.height - (joinBox!.y + joinBox!.height)),
    ).toBeLessThanOrEqual(2);
  }

  // 7. Extreme short mobile landscape stays bounded inside viewport and scrollable (never clipped)
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator("#practiceTab").click();
  await settleLayout(page);
  const shortBox = await page.locator("#landing").boundingBox();
  expect(shortBox).not.toBeNull();
  expect(shortBox!.y).toBeGreaterThanOrEqual(0);
  expect(shortBox!.y + shortBox!.height).toBeLessThanOrEqual(391);

  // 8. Opening and closing Feedback from title screen returns cleanly to #landing (button + Escape)
  await page.setViewportSize({ width: 1440, height: 900 });
  await settleLayout(page);
  await page.locator("#feedbackBtn").click();
  await expect(page.locator("#feedbackSheet")).toBeVisible();
  await expect(page.locator("#landing")).toBeHidden();
  await page.locator("#closeFeedback").click();
  await expect(page.locator("#feedbackSheet")).toBeHidden();
  await expect(page.locator("#landing")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-panel", "landing");

  await page.locator("#feedbackBtn").click();
  await expect(page.locator("#feedbackSheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#feedbackSheet")).toBeHidden();
  await expect(page.locator("#landing")).toBeVisible();

  // 9. Entering gameplay restores in-game topbar and atmosphere director
  await page.locator("#launch").click();
  await expect(page.locator("body")).toHaveAttribute("data-phase", "active");
  await expect(page.locator(".atmosphere-director-panel")).toBeVisible();
  await expect(page.locator(".mission-clock")).toBeVisible();
  await expect(page.locator("#camera")).toBeVisible();
  await expect(page.locator("#pause")).toBeVisible();

  expect(errors).toEqual([]);
});
