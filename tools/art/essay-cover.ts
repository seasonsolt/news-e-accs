// Prepare a Git-backed essay cover locally. The site never runs super-resolution on a page request.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import sharp from "sharp";

const [source, output, executable] = process.argv.slice(2);
if (!source || !output?.endsWith(".webp") || !executable) {
  throw new Error("Usage: node tools/art/essay-cover.ts original.png cover-4k.webp /path/to/realesrgan-ncnn-vulkan");
}
const { width, height } = await sharp(source).metadata();
if (Math.abs(width / height - 16 / 9) > 0.01 || width * 4 < 3840 || height * 4 < 2160) {
  throw new Error("Use a landscape 16:9 source of at least 960 × 540. Check the crop before enhancement.");
}
const work = mkdtempSync(join(tmpdir(), "essay-cover-"));
try {
  const binary = resolve(executable);
  const enhanced = join(work, "enhanced.png");
  const encoded = join(work, "cover.webp");
  execFileSync(binary, ["-i", resolve(source), "-o", enhanced, "-m", join(dirname(binary), "models"),
    "-n", "realesrgan-x4plus", "-s", "4", "-j", "1:2:2"], { stdio: "inherit" });
  const result = await sharp(enhanced).metadata();
  if (result.width !== width * 4 || result.height !== height * 4) throw new Error("Expected a 4× model output");
  // Preserve the original edge transitions. Full-strength x4plus hardens fine lines and highlights.
  const pixels = (file: string) => sharp(file).resize(3840, 2160, { fit: "fill" })
    .toColourspace("srgb").removeAlpha().raw().toBuffer();
  const original = await pixels(source);
  const detail = await pixels(enhanced);
  for (let i = 0; i < original.length; i++) original[i] = Math.round((3 * original[i] + detail[i]) / 4);
  const blend = join(work, "blend.png");
  await sharp(original, { raw: { width: 3840, height: 2160, channels: 3 } }).png().toFile(blend);
  execFileSync("cwebp", ["-q", "90", "-m", "6", "-mt", blend, "-o", encoded], { stdio: "inherit" });
  const info = await sharp(encoded).metadata();
  if (info.width !== 3840 || info.height !== 2160) throw new Error("Invalid cover dimensions");
  writeFileSync(output, readFileSync(encoded), { flag: "wx" });
  console.log(`Saved ${output} (3840 × 2160)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
