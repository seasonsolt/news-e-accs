// Read-only by default. --apply creates missing objects, then reads back every stored byte.
// Run with OBJECT_STORE_* credentials, normally using --env-file on the production host.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { DAILY_ART_BANNER_WIDTHS, DAILY_ART_THEMES, dailyArtBanner, dailyArtMail } from "@aihot/site/daily-art";
import { getObject, objectStoreRemote, putObject } from "@aihot/backend/lib/objects";
import { RESERVE_DAILY_ART_THEMES } from "./reserve.ts";

const args = process.argv.slice(2);
const usage = "node tools/art/daily-editions/publish-r2.ts [--root <checkout-layout directory>] [--some <id,id,...>] [--apply]";
if (args.includes("--help")) {
  console.log(usage);
  process.exit(0);
}
let root = path.resolve(import.meta.dirname, "../../..");
let apply = false;
let selected: Set<string> | null = null;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--apply") apply = true;
  else if (arg === "--root" || arg === "--some") {
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value. ${usage}`);
    if (arg === "--root") root = path.resolve(value);
    else selected = new Set(value.split(","));
  } else throw new Error(`Unknown argument ${arg}. ${usage}`);
}
const themes = selected ? [...DAILY_ART_THEMES, ...RESERVE_DAILY_ART_THEMES].filter(theme => selected.has(theme.id)) : DAILY_ART_THEMES;
for (const id of selected ?? []) {
  if (!themes.some(theme => theme.id === id)) throw new Error(`Unknown daily art theme: ${id}`);
}
if (!objectStoreRemote()) throw new Error("OBJECT_STORE_* is not configured. This utility requires a remote bucket.");

interface Asset {
  key: string;
  file: string;
  contentType: string;
  size: number | null;
  sha256: string | null;
}
const assets: Asset[] = [];
for (const theme of themes) {
  const files = [
    ...DAILY_ART_BANNER_WIDTHS.map(width => ({ key: `daily-editions/${theme.id}-${width}.webp`, file: path.join("apps/web/public", dailyArtBanner(theme, width)), contentType: "image/webp" })),
    { key: `daily-editions/${theme.id}-mail.jpg`, file: path.join("apps/web/public", dailyArtMail(theme)), contentType: "image/jpeg" },
    { key: `daily-art-sources/${theme.id}.png`, file: `tools/art/daily-editions/originals/${theme.id}.png`, contentType: "image/png" },
  ];
  for (const file of files) {
    const info = await stat(path.join(root, file.file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (info && !info.isFile()) throw new Error(`Not a local file: ${file.file}`);
    assets.push({ ...file, size: info?.size ?? null, sha256: null });
  }
}
const missingLocal = assets.filter(asset => asset.size === null);
if (apply && missingLocal.length) throw new Error(`Missing local assets: ${missingLocal.map(asset => asset.file).join(", ")}`);

// Preflight the whole selection before the first write so an existing collision stops the batch.
const missing: Asset[] = [];
let verified = 0;
for (const asset of assets) {
  if (asset.size === null) {
    console.log(`missing-local ${asset.file}`);
    continue;
  }
  const bytes = await readFile(path.join(root, asset.file));
  asset.sha256 = createHash("sha256").update(bytes).digest("hex");
  asset.size = bytes.length;
  const stored = await getObject(asset.key);
  if (stored && !stored.equals(bytes)) throw new Error(`Immutable collision: ${asset.key}. Use a new theme id for changed artwork.`);
  if (!stored) {
    missing.push(asset);
    continue;
  }
  verified++;
  console.log(`verified ${asset.key} ${bytes.length} bytes sha256=${asset.sha256}`);
}
for (const asset of missing) {
  if (!apply) {
    console.log(`would-create ${asset.key} ${asset.size} bytes`);
    continue;
  }
  const bytes = await readFile(path.join(root, asset.file));
  if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) throw new Error(`Local file changed after preflight: ${asset.file}`);
  let putError: unknown;
  try {
    // R2 evaluates this create-only condition atomically, including concurrent publishers.
    await putObject(asset.key, bytes, asset.contentType, { ifAbsent: true });
  } catch (error) {
    putError = error;
  }
  const stored = await getObject(asset.key);
  if (!stored && putError) throw putError;
  if (stored && !stored.equals(bytes) && putError) throw new Error(`Immutable collision: ${asset.key}`, { cause: putError });
  if (!stored?.equals(bytes)) throw new Error(`Read-back does not match: ${asset.key}`);
  verified++;
  console.log(`verified ${asset.key} ${bytes.length} bytes sha256=${asset.sha256}`);
}
console.log(JSON.stringify({ mode: apply ? "apply" : "read-only", assets: assets.length, verified, missingRemote: apply ? 0 : missing.length, missingLocal: missingLocal.length }));
