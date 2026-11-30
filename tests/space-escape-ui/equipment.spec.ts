import { test, expect } from "@playwright/test";

test("new avatar animates while running and flying; first person shoots, reloads and grapples", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await expect(page.locator("#world")).toHaveAttribute("data-ready", "true");
  await page.locator("#launch").click();
  await expect(page.locator("body")).toHaveAttribute("data-phase", "active");
  const player = () => page.evaluate(() => (window as any).__lastLight.player());
  const render = () => page.evaluate(() => (window as any).__lastLight.rendering());
  await page.keyboard.down("ShiftLeft"); await page.keyboard.down("KeyW");
  await expect.poll(async () => Math.abs((await render()).joints.leg_L)).toBeGreaterThan(.2);
  await expect.poll(async () => Math.abs((await render()).joints.shin_L)).toBeGreaterThan(.1);
  await page.screenshot({ path: info.outputPath("astronaut-running.png") });
  await page.keyboard.up("KeyW"); await page.keyboard.up("ShiftLeft");
  const start = (await player()).y;
  await page.keyboard.down("Space");
  await expect.poll(async () => (await player()).y).toBeGreaterThan(start + 3);
  await expect.poll(async () => (await player()).jetting).toBe(true);
  await page.screenshot({ path: info.outputPath("astronaut-jetpack.png") });
  await page.keyboard.up("Space");
  await page.keyboard.press("KeyV");
  await expect.poll(async () => (await render()).equipment.firstPerson).toBe(true);
  await expect.poll(async () => page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    return view.fpRifle?.parent === view.toolModel &&
      !!view.fpRifle.getObjectByName("barrel_shroud");
  })).toBe(true);
  await page.locator("#world").click({ position: { x: 720, y: 450 } });
  await page.mouse.down();
  await expect.poll(async () => (await player()).ammo).toBeLessThan(24);
  await page.mouse.up();
  await page.screenshot({ path: info.outputPath("kinetic-first-person.png") });
  await page.keyboard.press("KeyR");
  await expect.poll(async () => (await player()).reloadTime).toBeGreaterThan(1);
  await expect(page.locator("#weaponAmmo")).toContainText("换弹");
  await expect.poll(async () => (await player()).reloadTime).toBeLessThan(1.1);
  await page.screenshot({ path: info.outputPath("kinetic-reload.png") });
  await expect.poll(async () => (await player()).ammo).toBe(24);
  await page.keyboard.press("Digit2");
  await expect.poll(async () => (await player()).weapon).toBe("grapple");
  await page.keyboard.down("KeyK");
  await expect.poll(async () => (await player()).pitch).toBeLessThan(-.45);
  await page.keyboard.up("KeyK");
  await page.mouse.down();
  await expect.poll(async () => (await player()).hook).not.toBeNull();
  await expect.poll(async () => (await render()).equipment.cables).toBe(1);
  await expect.poll(async () => page.evaluate(() => {
    const view = (window as any).__lastLight.view();
    const cable = [...view.adventure.ropes.values()].find((entry: any) =>
      entry.isMesh && entry.visible && entry.geometry.getAttribute("position").count > 100,
    );
    if (!cable) return false;
    const { index } = cable.geometry;
    const position = cable.geometry.getAttribute("position");
    const vertex = (i: number) => view.camera.position.clone().fromBufferAttribute(position, i);
    const center = vertex(0).add(vertex(3)).multiplyScalar(0.5);
    const a = vertex(index.getX(0));
    const ab = vertex(index.getX(1)).sub(a);
    const ac = vertex(index.getX(2)).sub(a);
    const facesOut = ab.cross(ac).dot(a.sub(center)) > 0;
    return facesOut && center.distanceTo(view.grappleMuzzlePosition) < 0.02;
  })).toBe(true);
  await page.screenshot({ path: info.outputPath("echo-grapple.png") });
  await page.mouse.up();
  await expect.poll(async () => (await player()).hook).toBeNull();
  expect(errors).toEqual([]);
});
