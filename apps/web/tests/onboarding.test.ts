import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ASCENT, ASCENT_FADE, ASCENT_LOOP, ascentAt } from "../app/features/onboarding/ascent.ts";

const script = readFileSync(fileURLToPath(new URL("../../../tools/make-media.sh", import.meta.url)), "utf8");

test("the onboarding film and its captions use the same plates and timing", () => {
  const clips = [...script.matchAll(/^\s+"([a-z0-9-]+)\|[^|]+\|([\d.]+)\|/gm)].map((m) => ({ art: m[1], hold: Number(m[2]) }));
  assert.deepEqual(clips, ASCENT.map(({ art, hold }) => ({ art, hold })));
  assert.equal(Number(/\bXF=([\d.]+)/.exec(script)![1]), ASCENT_FADE);
  for (const { art } of ASCENT) assert.ok(existsSync(fileURLToPath(new URL(`../public/media/art/epochs/${art}-1600.webp`, import.meta.url))), art);
});

test("both onboarding cuts and posters exist and use the release rendered by the media script", () => {
  const player = readFileSync(fileURLToPath(new URL("../app/features/onboarding/Onboarding.tsx", import.meta.url)), "utf8");
  const styles = readFileSync(fileURLToPath(new URL("../app/app.css", import.meta.url)), "utf8");
  const cuts = [...script.matchAll(/^render \d+ \d+ (ascent-[a-z0-9-]+)$/gm)].map((match) => match[1]!);
  assert.equal(cuts.length, 2);
  for (const cut of cuts) {
    for (const suffix of [".mp4", "-poster.jpg"]) {
      const file = `${cut}${suffix}`;
      assert.ok(existsSync(fileURLToPath(new URL(`../public/media/${file}`, import.meta.url))), file);
      assert.ok(player.includes(`/media/${file}`), `player uses ${file}`);
    }
    assert.ok(styles.includes(`/media/${cut}-poster.jpg`), `pre-paint poster uses ${cut}`);
  }
});

test("the film accelerates toward the present and settles on a Type I civilization", () => {
  const holds = ASCENT.map((a) => a.hold);
  const agents = ASCENT.findIndex((a) => a.art === "agents");
  assert.ok(holds[0]! > holds[agents]! * 2, "deep time holds far longer than the present");
  assert.equal(ASCENT.at(-1)!.art, "kardashev-i-speculative");
  assert.equal(Math.max(...holds), ASCENT.at(-1)!.hold, "the last plate holds longest");
});

test("the lunar exploration shot is captioned for the first crewed Moon landing", () => {
  const lunar = ASCENT.find(({ art }) => art === "space-age-v2")!;
  assert.equal(lunar.zh, "1969 · 首次载人登月");
  assert.equal(lunar.en, "1969 · First crewed Moon landing");
});

test("the caption switches halfway through each crossfade and wraps with the loop", () => {
  const first = ASCENT[0]!.hold;
  assert.equal(ascentAt(0), 0);
  assert.equal(ascentAt(first - ASCENT_FADE / 2 - 0.01), 0);
  assert.equal(ascentAt(first - ASCENT_FADE / 2 + 0.01), 1);
  assert.equal(ascentAt(ASCENT_LOOP - ASCENT_FADE), ASCENT.length - 1);
  assert.equal(ascentAt(ASCENT_LOOP - 0.01), 0, "fades back into the Big Bang");
  assert.equal(ascentAt(ASCENT_LOOP + 0.5), 0, "the next loop starts over");
});
