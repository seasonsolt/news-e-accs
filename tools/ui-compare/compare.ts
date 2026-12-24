// Before / after pages for reviewing an interface change: the live site (A) beside this checkout (B), the same pages at the
// same moment with the same data, every change outlined and numbered on both. Describe the change in review.ts, then:
//   npm run build -w @aihot/web && npm run ui:compare            → .data/ui-compare/index.html and its pictures
//   npm run ui:compare -- --check                                 only check that every note finds its element
//   npm run ui:compare -- --only hot,story                        redo some pages, keep the rest
// The live site limits requests per address, so its side is read two pages at a time.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "@playwright/test";
import sharp from "sharp";
import { SITE } from "@aihot/site";
import { startPreview } from "./preview.ts";
import { REVIEW } from "./review.ts";
import type { Form, Note, ReviewPage } from "./types.ts";

const { values: args } = parseArgs({ options: {
  live: { type: "string", default: SITE.defaultUrl }, only: { type: "string" }, check: { type: "boolean", default: false },
  out: { type: "string", default: ".data/ui-compare" }, scheme: { type: "string", default: "light" },
} });
type Side = "before" | "after";
/** A numbered outline: note number, x, y, width, height in page pixels. */
type Mark = [number, number, number, number, number];
type Shot = { src: string; width: number; height: number; marks: Mark[] };
type Result = { slug: string; name: string; path: string; forms: Partial<Record<Form, { notes: string[]; before?: Shot; after?: Shot }>> };

const FORMS = {
  desktop: { max: 2600, scale: 1.5, viewport: { width: 1280, height: 860 }, touch: false },
  phone: { max: 3000, scale: 2, viewport: { width: 390, height: 844 }, touch: true },
} satisfies Record<Form, unknown>;
const pages = REVIEW.pages.filter((p) => !args.only || args.only.split(",").includes(p.slug));
if (!pages.length) throw new Error("No page to compare: check --only and review.ts");
const out = path.resolve(args.out);
mkdirSync(path.join(out, "shots"), { recursive: true });

const problems: string[] = [];
const results = new Map<string, Result>();
const previous = path.join(out, "review.json");
if (args.only && existsSync(previous)) for (const p of JSON.parse(readFileSync(previous, "utf8")).pages as Result[]) results.set(p.slug, p);
const notesFor = (page: ReviewPage, form: Form) => page.notes.filter((n) => !n.on || n.on === form);
const selectorOf = (note: Note, side: Side) => note[side] ?? note.at ?? null;

async function open(browser: Browser, origin: string, page: ReviewPage, form: Form): Promise<Page | null> {
  const { viewport, scale, touch } = FORMS[form];
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, isMobile: touch, hasTouch: touch, reducedMotion: "reduce", colorScheme: args.scheme as "light" | "dark" });
  if (args.check) await context.route(/\.(webp|jpe?g|png|avif|mp4|glb)(\?|$)/, (r) => r.abort());
  const tab = await context.newPage();
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await tab.goto(origin + page.path, { waitUntil: args.check ? "domcontentloaded" : "load", timeout: 30_000 }).catch(() => null);
    if (answer?.ok()) return tab;
    await tab.waitForTimeout(5_000);
  }
  await context.close();
  return null;
}

/** Scroll through once so lazy pictures load, wait for them, settle at the top. Returns how many never arrived. */
async function settle(tab: Page, top: number, bottom: number) {
  return tab.evaluate(async ([top, limit]) => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (let y = top; y < Math.min(limit, document.body.scrollHeight); y += 600) { scrollTo(0, y); await wait(130); }
    scrollTo(0, 0);
    await document.fonts.ready;
    const missing = () => [...document.images].filter((img) => {
      const box = img.getBoundingClientRect();
      return box.width > 8 && box.right > 0 && box.left < innerWidth && box.bottom > top && box.top < limit && !(img.complete && img.naturalWidth);
    }).length;
    for (let i = 0; missing() && i < 60; i++) await wait(250);
    await wait(600);
    return missing();
  }, [top, bottom] as const);
}

/** One screen at each stop, joined top to bottom. */
async function stacked(tab: Page, stops: number[]) {
  const screens: Buffer[] = [];
  for (const y of stops) {
    await tab.evaluate((to) => scrollTo(0, to), y);
    await tab.waitForTimeout(1_500);
    screens.push(await tab.screenshot());
  }
  return sharp(screens, { join: { across: 1 } }).png().toBuffer();
}

async function capture(browser: Browser, origin: string, side: Side, page: ReviewPage, form: Form) {
  const where = `${page.slug} ${form} ${side}`;
  const tab = await open(browser, origin, page, form);
  if (!tab) return void problems.push(`${where}: the page did not load`);
  try {
    const { max, viewport } = FORMS[form];
    const total = () => tab.evaluate(() => document.documentElement.scrollHeight);
    let top = page.foot ? Math.max(0, await total() - max) : 0;
    if (args.check) await tab.waitForTimeout(700);
    else {
      const missing = await settle(tab, top, top + max);
      if (missing) problems.push(`${where}: ${missing} pictures did not load`);
    }
    // The phone's tab bar is pinned to the screen; in a full-length picture it would lie across the middle of the page.
    await tab.addStyleTag({ content: ".mobile-tab-bar { visibility: hidden !important }" });
    // Pictures that arrived may have changed the page's length.
    if (page.foot) top = Math.max(0, await total() - max);
    let height = Math.min(max, await total());
    const marks: Mark[] = [];
    for (const [i, note] of notesFor(page, form).entries()) {
      const selector = selectorOf(note, side);
      if (!selector) continue;
      const found = await tab.locator(selector).first().boundingBox({ timeout: 1_500 }).catch(() => null);
      const box = found && { ...found, y: found.y - top };
      if (!box || box.width < 8 || box.height < 8) problems.push(`${where}: note ${i + 1} finds nothing at ${selector}`);
      else if (box.y > height || box.y + box.height < 0) problems.push(`${where}: note ${i + 1} sits outside the captured ${height}px`);
      else marks.push([i + 1, Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(Math.min(box.height, height - box.y))]);
    }
    const entry = results.get(page.slug)!;
    const stops = page.stops ? (await tab.locator(page.stops).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top + scrollY))).slice(0, Math.floor(max / viewport.height)) : [];
    if (stops.length) height = stops.length * viewport.height;
    const shot: Shot = { src: `shots/${page.slug}-${form}-${side}.webp`, width: viewport.width, height, marks };
    if (!args.check) {
      const png = stops.length ? await stacked(tab, stops) : await tab.screenshot({ fullPage: true, clip: { x: 0, y: top, width: viewport.width, height } });
      await sharp(png).webp({ quality: 80 }).toFile(path.join(out, shot.src));
    }
    entry.forms[form]![side] = shot;
  } finally {
    await tab.context().close();
  }
}

const started = Date.now();
const jobs = (Object.keys(FORMS) as Form[]).flatMap((form) => pages.map((page) => ({ page, form })));
for (const page of pages) results.set(page.slug, { slug: page.slug, name: page.name, path: page.path,
  forms: { desktop: { notes: notesFor(page, "desktop").map((n) => n.text) }, phone: { notes: notesFor(page, "phone").map((n) => n.text) } } });
// The pages carry the live address, so the two sides differ only by the change under review.
const preview = await startPreview({ port: 3190, live: args.live, siteUrl: args.live });
const browser = await chromium.launch({ channel: "chrome" });
try {
  await Promise.all(([["before", args.live, 1_500], ["after", preview.origin, 0]] as const).map(async ([side, origin, pause]) => {
    let next = 0;
    await Promise.all(Array.from({ length: 2 }, async () => {
      while (next < jobs.length) {
        const { page, form } = jobs[next++]!;
        await capture(browser, origin, side, page, form).catch((error) => problems.push(`${page.slug} ${form} ${side}: ${String(error).split("\n")[0]}`));
        if (pause) await new Promise((r) => setTimeout(r, pause));
      }
    }));
  }));
} finally {
  await browser.close();
  preview.stop();
}

if (!args.check) {
  const data = { title: REVIEW.title, taken: new Date().toISOString(), live: args.live, preview: "http://localhost:3100", figures: REVIEW.figures ?? [], figuresNote: REVIEW.figuresNote ?? "",
    pages: REVIEW.pages.map((p) => results.get(p.slug)).filter(Boolean) };
  writeFileSync(previous, JSON.stringify(data, null, 1));
  // A script rather than JSON, so the page also opens straight from the folder.
  writeFileSync(path.join(out, "review.js"), `window.REVIEW = ${JSON.stringify(data)};\n`);
  copyFileSync(path.join(import.meta.dirname, "page.html"), path.join(out, "index.html"));
}
console.log(`${args.check ? "Checked" : "Compared"} ${pages.length} pages in ${Math.round((Date.now() - started) / 1000)}s${args.check ? "" : ` → ${path.relative(process.cwd(), out)}/index.html`}`);
for (const p of problems) console.log(`✗ ${p}`);
process.exit(problems.length ? 1 : 0);
