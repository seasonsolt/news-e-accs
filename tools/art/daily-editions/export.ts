// Run with Node 24. Website banners keep the complete panorama. The letter uses a closer 15:7 crop.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { DAILY_ART_THEMES, dailyArtBanner, dailyArtMail } from "@aihot/site/daily-art";
import { RESERVE_DAILY_ART_THEMES } from "./reserve.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const publicDir = path.join(root, "apps/web/public");
const brandDir = path.join(root, "site/brand");
const mailWidth = 1200;
const mailHeight = 560;
const mark = await sharp(path.join(brandDir, "logo.svg"), { density: 300 }).resize(60, 60).png().toBuffer();
const wordmark = await sharp(path.join(brandDir, "wordmark.svg"), { density: 300 }).resize({ height: 92 }).png().toBuffer();
// A soft shadow keeps the light wordmark legible on pale stock and snow.
const shadow = Buffer.from('<svg width="510" height="260" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="s" cx="22%" cy="24%" r="74%"><stop stop-color="#10121c" stop-opacity=".76"/><stop offset="1" stop-color="#10121c" stop-opacity="0"/></radialGradient></defs><rect width="510" height="260" fill="url(#s)"/></svg>');

const ids = new Set(process.argv.slice(2));
const themes = ids.size ? [...DAILY_ART_THEMES, ...RESERVE_DAILY_ART_THEMES].filter((theme) => ids.has(theme.id)) : DAILY_ART_THEMES;
if (ids.size && themes.length !== ids.size) throw new Error("Unknown daily art ID in: " + [...ids].join(", "));

await mkdir(path.join(publicDir, "media/art/daily-editions"), { recursive: true });
for (const theme of themes) {
  const source = path.join(import.meta.dirname, "originals", theme.id + ".png");
  for (const width of [800, 1600] as const) {
    await sharp(source).resize(width).webp({ quality: 77, effort: 5 }).toFile(path.join(publicDir, dailyArtBanner(theme, width)));
  }
  const { width, height } = await sharp(source).metadata();
  const cropWidth = Math.round(height * mailWidth / mailHeight);
  const left = Math.round((width - cropWidth) * theme.focus / 100);
  await sharp(source)
    .extract({ left, top: 0, width: cropWidth, height })
    .resize(mailWidth, mailHeight)
    .composite([{ input: shadow, left: 0, top: 0 }, { input: mark, left: 64, top: 48 }, { input: wordmark, left: 134, top: 32 }])
    .jpeg({ quality: 79, mozjpeg: true })
    .toFile(path.join(publicDir, dailyArtMail(theme)));
}
