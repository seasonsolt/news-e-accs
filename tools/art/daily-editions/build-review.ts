// Run with Node 24 from any directory. The catalogue and the production mail template own the data.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DAILY_ART_ROTATIONS,
  DAILY_ART_THEMES,
  dailyArtBanner,
  dailyArtForDate,
  dailyArtMail,
  dailyArtSrcSet,
} from "../../../site/daily-art.ts";
import { dailyIssueMail } from "../../../packages/backend/src/newsletter/mail.ts";
import type { ReportDetail } from "../../../packages/contracts/src/site.ts";

const dates = new Map<string, string>();
const rotation = DAILY_ART_ROTATIONS.at(-1)!;
const rotationStart = Date.parse(`${rotation.from}T00:00:00Z`);
for (let offset = 0; offset < rotation.count; offset++) {
  const date = new Date(rotationStart + offset * 86_400_000)
    .toISOString()
    .slice(0, 10);
  dates.set(dailyArtForDate(date).id, date);
}

const localMedia = (path: string) => `../../../apps/web/public${path}`;
const examples = DAILY_ART_THEMES.map((theme) => {
  const date = dates.get(theme.id);
  if (!date) throw new Error(`${theme.id} is outside the latest rotation`);
  const report = {
    kind: "daily",
    key: date,
    title: "示例日报",
    issueNumber: 128,
    readingMinutes: 5,
    leadItemId: null,
    windowStart: `${date}T00:00:00Z`,
    windowEnd: `${date}T08:00:00Z`,
    generatedAt: `${date}T08:00:00Z`,
    overview: null,
    highlights: [],
    cover: null,
    prev: null,
    next: null,
    mentions: [],
    lead: {
      title: "示例 · 从工具走向协作，智能体如何进入日常",
      leadParagraph:
        "这是一封用于检查版式与配色的示例日报。今天把目光放在模型能力、真实应用与可验证的研究进展，所有新闻标题和内容均为演示文字。",
    },
    metrics: { sourcesCount: 8, firstPartyEvents: 2 },
    flashes: [],
    sections: [
      {
        label: "研究与产品",
        summary: null,
        items: [
          {
            available: true,
            itemId: "sample-research",
            title: "示例 · 研究团队公开一套新的评测方法",
            summary:
              "演示摘要用于检查中文行距、链接与长段落的阅读节奏，不代表真实新闻。",
            sourceName: "示例研究来源",
            sourceUrl: "https://example.com/research",
            sourceIconUrl: null,
            publishedAt: null,
            firstParty: true,
          },
          {
            available: true,
            itemId: "sample-product",
            title: "示例 · 一款协作工具公布产品更新",
            summary: "这一段演示同组纸色、字色与强调色在邮件正文中的配合。",
            sourceName: "示例产品来源",
            sourceUrl: "https://example.com/product",
            sourceIconUrl: null,
            publishedAt: null,
            firstParty: false,
          },
        ],
      },
    ],
  } satisfies ReportDetail;
  const mail = dailyIssueMail(report, "zh");
  return {
    ...theme,
    date: report.key,
    original: `originals/${theme.id}.png`,
    web: localMedia(dailyArtBanner(theme, 1600)),
    web800: localMedia(dailyArtBanner(theme, 800)),
    web3840: localMedia(dailyArtBanner(theme, 3840)),
    webSrcSet: dailyArtSrcSet(theme).replaceAll("/media/", "../../../apps/web/public/media/"),
    jpeg: localMedia(dailyArtMail(theme)),
    mail: mail.html.replace(
      /https?:\/\/[^/"')]+\/media\//g,
      "../../../apps/web/public/media/",
    ),
  };
});

const template = readFileSync(
  new URL("review-template.html", import.meta.url),
  "utf8",
);
writeFileSync(
  new URL("review.html", import.meta.url),
  template.replace(
    /\/\* DAILY_ART_DATA \*\/\s*\[\]/,
    JSON.stringify(examples).replaceAll("<", "\\u003c"),
  ),
);
console.log(
  `Built review.html with ${examples.length} themes and production-template mail examples.`,
);

// An optional shareable contact sheet uses the same catalogue, without a separate image list.
const contactFlag = process.argv.indexOf("--contact-sheet");
if (contactFlag !== -1) {
  const destination = process.argv[contactFlag + 1];
  if (!destination)
    throw new Error("Pass an output PNG path after --contact-sheet");
  mkdirSync(dirname(destination), { recursive: true });
  const result = spawnSync(
    "python3",
    [
      "-c",
      `
import json, math, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
items=json.load(sys.stdin)
root=Path(sys.argv[1])
columns=4 if len(items)>15 else 3
width,height=560,265
canvas=Image.new('RGB',(columns*width,math.ceil(len(items)/columns)*height),'#111619')
draw=ImageDraw.Draw(canvas)
font_path=next((p for p in ['/System/Library/Fonts/PingFang.ttc','/System/Library/Fonts/STHeiti Medium.ttc','/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'] if Path(p).exists()),None)
font=ImageFont.truetype(font_path,23) if font_path else ImageFont.load_default()
small=ImageFont.truetype(font_path,14) if font_path else ImageFont.load_default()
for i,item in enumerate(items):
    x,y=(i%columns)*width,(i//columns)*height
    image=Image.open(root/'originals'/f"{item['id']}.png").convert('RGB')
    image.thumbnail((width-20,180))
    canvas.paste(image,(x+10,y+10))
    draw.text((x+12,y+193),item['nameZh'],font=font,fill='#eeefe9')
    draw.text((x+12,y+226),item['id'],font=small,fill='#b6c5bc')
    for j,key in enumerate(['paper','ink','accent']):
        draw.rounded_rectangle((x+width-103+j*29,y+201,x+width-81+j*29,y+223),3,fill=item[key])
canvas.save(sys.argv[2])
`,
      fileURLToPath(new URL(".", import.meta.url)),
      destination,
    ],
    {
      input: JSON.stringify(DAILY_ART_THEMES),
      encoding: "utf8",
    },
  );
  if (result.status !== 0)
    throw new Error(result.stderr || "Contact sheet generation failed");
  console.log(`Saved contact sheet to ${destination}`);
}
