import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import sharp from "sharp";
import { addDays } from "@aihot/contracts/time";
import { DAILY_ART_BANNER_WIDTHS, DAILY_ART_ROTATIONS, DAILY_ART_THEMES, dailyArtBanner, dailyArtForDate, dailyArtMail, dailyArtSrcSet } from "@aihot/site/daily-art";

test("the original four-week rotation preserves issued styles and avoids repeating at a cycle boundary", () => {
  const first = "2026-11-28";
  const ids = new Set(DAILY_ART_THEMES.slice(0, 28).map((theme) => theme.id));
  assert.equal(ids.size, 28);
  assert.equal(dailyArtForDate(first).id, "signal-garden");
  let previous;
  const orders = new Set<string>();
  // Include the dates preceding the first rollout, plus leap years and many cycle boundaries.
  for (let cycle = -60; cycle < 0; cycle++) {
    const order: string[] = [];
    for (let offset = 0; offset < 28; offset++) {
      const date = addDays(first, cycle * 28 + offset);
      const theme = dailyArtForDate(date);
      assert.notEqual(theme.id, previous, date);
      previous = theme.id;
      order.push(theme.id);
    }
    assert.deepEqual(new Set(order), ids);
    orders.add(order.join(","));
  }
  assert.equal(orders.size, 60);
});

test("the current catalogue uses every style once per cycle, including across the changeover", () => {
  const { from, count } = DAILY_ART_ROTATIONS.at(-1)!;
  const ids = new Set(DAILY_ART_THEMES.map((theme) => theme.id));
  assert.equal(dailyArtForDate("2026-11-29").id, "infrared-array", "the issue published under the 40-theme rotation keeps its artwork");
  let previous = dailyArtForDate(addDays(from, -1)).id;
  for (let cycle = 0; cycle < 4; cycle++) {
    const seen = new Set<string>();
    for (let i = 0; i < count; i++) {
      const date = addDays(from, count * cycle + i);
      const { id } = dailyArtForDate(date);
      assert.notEqual(id, previous, date);
      seen.add(id);
      previous = id;
    }
    assert.deepEqual(seen, ids);
  }
});

test("every edition ships responsive WebP through 3840 × 1280 and the email header as a 1200 × 560 JPEG", async () => {
  assert.equal(DAILY_ART_ROTATIONS.at(-1)!.count, DAILY_ART_THEMES.length);
  assert.equal(new Set(DAILY_ART_THEMES.map((theme) => theme.id)).size, DAILY_ART_THEMES.length);
  const web = new URL("../apps/web/public/", import.meta.url);
  for (const theme of DAILY_ART_THEMES) {
    assert.ok(theme.focus >= 0 && theme.focus <= 100, theme.id);
    assert.deepEqual(dailyArtSrcSet(theme).split(", "), DAILY_ART_BANNER_WIDTHS.map(width => `${dailyArtBanner(theme, width)} ${width}w`));
    for (const width of DAILY_ART_BANNER_WIDTHS) {
      const url = new URL("." + dailyArtBanner(theme, width), web);
      const metadata = await sharp(fileURLToPath(url)).metadata();
      assert.equal(metadata.format, "webp", theme.id);
      assert.equal(metadata.width, width, theme.id);
      if (width === 3840) assert.equal(metadata.height, 1280, theme.id);
      assert.ok(Math.abs(metadata.width / metadata.height - 3) < 0.02, theme.id);
    }
    const mail = new URL("." + dailyArtMail(theme), web);
    const { format, width, height } = await sharp(fileURLToPath(mail)).metadata();
    assert.deepEqual({ format, width, height }, { format: "jpeg", width: 1200, height: 560 }, theme.id);
  }
});
