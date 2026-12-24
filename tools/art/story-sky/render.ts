/**
 * Draws the still skies of the story pages (features/item/StorySky.tsx) with the front page's own field,
 * without the slab and with the moon at the right edge, clear of the headline: one plate per light of the day, 16:9, in the three widths the page offers.
 *
 *   node tools/art/story-sky/render.ts [output folder]
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { build, type Rollup } from "vite";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const home = join(root, "apps/web/app/features/home");
const out = process.argv[2] ?? join(root, "apps/web/public/media/art/story-sky");
/** The hour each plate is drawn at and how far into the field the camera stands. */
const PLATES = [["night", 3.17, 0.45], ["dawn", 5.5, 0.35], ["day", 10.5, 0.3], ["gold", 17.2, 0.4], ["dusk", 18.6, 0.35], ["evening", 21.4, 0.5]] as const;
const [WIDTH, HEIGHT] = [2400, 1350];

const entry = "\0story-sky";
const bundle = (await build({
  root, configFile: false, logLevel: "warn",
  plugins: [{
    name: "story-sky",
    enforce: "pre", resolveId: (id) => (id.endsWith("story-sky:entry") ? entry : undefined),
    load: (id) => (id === entry ? `import { createField } from ${JSON.stringify(join(home, "field.ts"))};
      window.plate = (hours, depth) => { const canvas = document.querySelector("canvas"), field = createField(canvas, { small: false, still: true });
        field.render({ hours, depth, arrival: 0, time: 31, wind: .55, lean: [0, 0], bob: 0 }); return canvas.toDataURL("image/png"); };` : undefined),
    async transform(_code, id) {
      if (id !== join(home, "field.ts")) return;
      const source = await readFile(id, "utf8");
      const bare = source.replace("scene.add(stone)", "stone.visible = false").replace(/vec3 SH = vec3\(.*?\);/, "vec3 SH = vec3(.001);").replace("-6.4 + arrival * 6.4", "10.5");
      if (bare === source || bare.includes("scene.add(stone)") || !bare.includes("SH = vec3(.001)") || bare.includes("-6.4 + arrival")) throw new Error("field.ts no longer has the slab or the moon where this script removes it");
      return { code: bare, moduleType: "ts" } as never;
    },
  }],
  build: { write: false, lib: { entry: "story-sky:entry", formats: ["iife"], name: "StorySky" } },
}) as Rollup.RollupOutput[])[0]!.output[0].code;

const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu"] });
try {
  for (const [name, hours, depth] of PLATES) {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    await page.setContent(`<style>*{margin:0}canvas{display:block;width:${WIDTH}px;height:${HEIGHT}px}</style><canvas></canvas>`);
    await page.addScriptTag({ content: bundle });
    const url = await page.evaluate(([h, d]) => (window as unknown as { plate(h: number, d: number): string }).plate(h, d), [hours, depth] as const);
    await page.close();
    const png = Buffer.from(url.split(",")[1]!, "base64");
    for (const width of [2400, 1600, 800]) {
      const { size } = await sharp(png).resize(width).webp({ quality: 74 }).toFile(join(out, `${name}-${width}.webp`));
      console.log(name, width, `${Math.round(size / 1024)} KB`);
    }
  }
} finally {
  await browser.close();
}
