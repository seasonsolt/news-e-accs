// Local-only gallery, generated from the reserve catalogue. No production date is assigned.
import { writeFileSync } from "node:fs";
import { dailyArtBanner, dailyArtMail, dailyArtSrcSet } from "@aihot/site/daily-art";
import { RESERVE_DAILY_ART_THEMES } from "./reserve.ts";

const local = (url: string) => `../../../apps/web/public${url}`;
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const navigation = RESERVE_DAILY_ART_THEMES.map(theme =>
  `      <a href="#${theme.id}">${escape(theme.nameZh)} / ${escape(theme.name)}</a>`,
).join("\n");
const cards = RESERVE_DAILY_ART_THEMES.map(theme => {
  const name = escape(`${theme.nameZh} / ${theme.name}`);
  const banner = local(dailyArtBanner(theme, 1600));
  const full = local(dailyArtBanner(theme, 3840));
  const mail = local(dailyArtMail(theme));
  const srcset = dailyArtSrcSet(theme).replaceAll("/media/", "../../../apps/web/public/media/");
  const swatches = (["paper", "ink", "accent"] as const).map(key =>
    `        <span style="--color:${theme[key]}">${key} ${theme[key]}</span>`,
  ).join("\n");
  return `    <article id="${theme.id}" aria-labelledby="${theme.id}-title" style="--paper:${theme.paper};--ink:${theme.ink};--accent:${theme.accent};--focus:${theme.focus}%">
      <h2 id="${theme.id}-title">${name}</h2>
      <p class="id">${theme.id} · focus ${theme.focus}%</p>
      <div class="swatches" aria-label="配色 / Palette">
${swatches}
      </div>
      <div class="views">
        <figure class="wide">
          <figcaption>桌面 · Desktop</figcaption>
          <img src="${banner}" srcset="${srcset}" sizes="(max-width:650px) calc(100vw - 60px), (max-width:1280px) calc(100vw - 336px), 944px" alt="${name}" width="1600" height="533" loading="lazy">
        </figure>
        <figure class="narrow">
          <figcaption>手机取景 · Mobile crop</figcaption>
          <img src="${banner}" srcset="${srcset}" sizes="220px" alt="${name}" width="220" height="240" loading="lazy">
        </figure>
      </div>
      <p class="links">
        <a href="originals/${theme.id}.png">原画 PNG / Original</a>
        <a href="${full}">完整 4K WebP / Full 4K</a>
        <a href="${mail}">邮件 JPEG / Mail header</a>
      </p>
      <figure class="mail">
        <figcaption>邮件头图 · Mail header (1200 × 560)</figcaption>
        <img src="${mail}" alt="${name} · 邮件头图 / Mail header" width="1200" height="560" loading="lazy">
      </figure>
      <p><a href="#top">返回目录 · Back to index</a></p>
    </article>`;
}).join("\n");

writeFileSync(new URL("reserve-review.html", import.meta.url), `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>备用每日风格 · Reserve daily art</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #172024; color: #f4f3ec; font: 16px/1.5 system-ui, sans-serif; }
    header, main { max-width: 1280px; margin: auto; padding: 24px; }
    h1 { font-size: 28px; }
    h2, figure { margin: 0; }
    a { color: inherit; }
    a:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
    nav, .links, .swatches { display: flex; flex-wrap: wrap; gap: 12px; }
    article { margin-bottom: 32px; padding: 24px; border-radius: 12px; background: var(--paper); color: var(--ink); }
    .id { font-family: monospace; }
    .views { display: grid; grid-template-columns: minmax(0, 1fr) 220px; gap: 20px; margin: 20px 0; }
    figcaption { margin-bottom: 8px; }
    img { display: block; width: 100%; height: auto; }
    .wide img { aspect-ratio: 3 / 1; object-fit: cover; }
    .narrow img { height: 240px; object-fit: cover; object-position: var(--focus) 50%; }
    .mail { max-width: 600px; }
    .swatches span::before { content: ''; display: inline-block; width: 16px; height: 16px; background: var(--color); border: 1px solid #888; margin-right: 5px; vertical-align: middle; }
    @media (max-width: 650px) {
      header, main { padding: 14px; }
      article { padding: 16px; }
      .views { grid-template-columns: 1fr; }
      .narrow { max-width: 220px; }
    }
  </style>
</head>
<body>
  <header id="top">
    <h1>备用每日风格 · Reserve daily art</h1>
    <p>仅供审图，未加入线上轮换。<br>Local review only. Not scheduled for publication.</p>
    <nav aria-label="风格目录 / Theme index">
${navigation}
    </nav>
  </header>
  <main>
${cards}
  </main>
</body>
</html>\n`);
console.log(`Built reserve-review.html with ${RESERVE_DAILY_ART_THEMES.length} reserve themes.`);
