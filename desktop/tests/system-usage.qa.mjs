import assert from "node:assert/strict";

/** Run on a real workspace with an image open, including the narrow Windows sizes. */
export async function checkSystemUsage(page, capture) {
  const button = page.getByRole("button", { name: "System usage", exact: true });
  const panel = page.getByRole("group", { name: "This computer", exact: true });
  const geometry = () => page.locator(".workbench-status").evaluate(footer => {
    const image = document.querySelector(".research-canvas");
    return [footer.offsetHeight, image.clientWidth, image.clientHeight];
  });
  await button.waitFor();
  const before = await geometry();
  await button.click();
  await panel.waitFor();
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll(".system-usage__row");
    return rows.length === 3 && [...rows].every(row => row.querySelector(".usage-bar > span"));
  });
  const values = await panel.evaluate(element => {
    const box = element.getBoundingClientRect();
    const rows = [...element.querySelectorAll(".system-usage__row")];
    const visible = box.left >= 0 && box.right <= innerWidth && box.top >= 0 &&
      box.bottom <= innerHeight && element.contains(document.elementFromPoint(box.x + 10, box.y + 10));
    return {
      visible, fits: rows.every(row => row.scrollWidth <= row.clientWidth && row.offsetHeight < 32),
      readings: rows.map(row => [row.firstElementChild.textContent, row.lastElementChild.textContent]),
    };
  });
  assert.ok(values.visible && values.fits, JSON.stringify(values));
  assert.deepEqual(values.readings.map(row => row[0]), ["CPU", "Memory", "Disk"]);
  assert.match(values.readings[0][1], /^(?:100|[1-9]?\d)%$/);
  for (const [, text] of values.readings.slice(1)) assert.match(text, / \/ .* [GM]iB$/);
  assert.deepEqual(await geometry(), before, "The usage panel moved the image");
  await capture();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  await page.mouse.move(2, 2);
  await button.press("Enter");
  await panel.waitFor();
  await button.press("Escape");
  await panel.waitFor({ state: "hidden" });
  return values;
}
