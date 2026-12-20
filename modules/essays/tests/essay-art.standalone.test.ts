// Run against every Git-backed essay, including new slugs not in the web fixtures.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { load } from "cheerio";
import sharp from "sharp";
import { figureSlots } from "../backend/render.ts";

const essays = new URL("../../../site/essays/", import.meta.url);
const media = new URL("../../../apps/web/public/media/essays/", import.meta.url);
const languages = ["en", "zh"] as const;

function svg(file: URL, moving: boolean, width: number, height: number) {
  assert.ok(file.pathname.endsWith(".svg"), file.pathname);
  const xml = readFileSync(file, "utf8");
  const $ = load(xml, { xml: true });
  const root = $("svg").first();
  assert.equal(Number(root.attr("width")), width, file.pathname);
  assert.equal(Number(root.attr("height")), height, file.pathname);
  assert.equal($("script, foreignObject").length, 0, file.pathname);
  const animated = $("animate, animateTransform, animateMotion, set").length > 0 || /\banimation(?:-name)?\s*:/.test(xml);
  assert.equal(animated, moving, `${file.pathname}: expected ${moving ? "motion" : "static"} SVG`);
  return $("text").toArray().map((node) => $(node).text().trim()).join(" ");
}

for (const entry of readdirSync(essays, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const slug = entry.name;
  test(`essay art: ${slug}`, async () => {
    const dir = new URL(`${slug}/`, essays);
    const asset = (file: string) => new URL(`${slug}/${file}`, media);
    const { cover, figures = {} } = JSON.parse(readFileSync(new URL("essay.json", dir), "utf8"));
    const info = await sharp(readFileSync(asset(cover.file))).metadata();
    assert.deepEqual([info.width, info.height], [3840, 2160], "4K cover pixels");
    assert.deepEqual([cover.width, cover.height], [info.width, info.height], "cover metadata");
    if (cover.card) await sharp(readFileSync(asset(cover.card))).metadata();
    for (const lang of languages) {
      assert.ok(cover.alt[lang]?.trim(), `cover.alt.${lang}`);
      const body = readFileSync(new URL(`${lang}.md`, dir), "utf8");
      assert.deepEqual(figureSlots(body).sort(), Object.keys(figures).sort(), `${lang} figure slots`);
    }
    for (const slot of Object.keys(figures)) {
      const fig = figures[slot];
      for (const lang of languages) assert.ok(fig.alt[lang]?.trim(), `${slot}.alt.${lang}`);
      // The four original raster plates predate the bilingual SVG format.
      const original = slug === "when-intelligence-stops-speaking-human" &&
        ["figure-1-pohl-archive.png", "figure-2-compression.jpg", "figure-3-faithfulness.png", "figure-4-chiang-archive.png"].includes(fig.file);
      if (original || fig.kind === "illustration") {
        assert.equal(fig.motion, undefined, slot);
        const image = await sharp(readFileSync(asset(fig.file))).metadata();
        assert.deepEqual([image.width, image.height], [fig.width, fig.height], slot);
        continue;
      }
      assert.ok(fig.kind === "flow" || fig.kind === "chart", `${slot}: choose flow, chart or illustration`);
      if (fig.kind === "chart") assert.equal(fig.motion, undefined, `${slot}: charts stay still`);
      const labels = languages.map((lang) => {
        assert.ok(fig.file[lang], `${slot}.file.${lang}`);
        const text = svg(asset(fig.file[lang]), false, fig.width, fig.height);
        if (lang === "en") assert.doesNotMatch(text, /\p{Script=Han}/u, slot);
        else assert.match(text, /\p{Script=Han}/u, slot);
        if (fig.kind === "flow") {
          assert.ok(fig.motion?.[lang], `${slot}.motion.${lang}`);
          assert.equal(svg(asset(fig.motion[lang]), true, fig.width, fig.height), text, `${slot}: motion must preserve ${lang} labels`);
        }
        return text;
      });
      assert.notEqual(labels[0], labels[1], `${slot}: localize both diagrams`);
    }
  });
}
