// What the current interface change does, page by page: rewrite this file for each change (docs/ui-compare.md).
// Every note is one short sentence and points at the same thing on both sides.
import type { Review } from "./types.ts";

export const REVIEW: Review = {
  title: "详情页底部续读导流：新闻页与事件页新增报刊风版面导览",
  fill: (url, live) => {
    if (!url.startsWith("/api/site/next-reads")) return null;
    const lang = new URL(url, "http://local").searchParams.get("lang") === "zh" ? "zh" : "en";
    return (async () => {
      const [base, essays] = await Promise.all([
        live(url),
        live(`/api/site/essays?lang=${lang}`).catch(() => ({ essays: [] })),
      ]);
      const latest = (essays as { essays?: Array<{ slug: string; title: string; kind?: string }> }).essays?.[0];
      return {
        ...base,
        ...(latest ? {
          essay: {
            path: `/essays/${latest.slug}`,
            title: latest.title,
            kicker: latest.kind === "contributed" ? (lang === "zh" ? "笔者来稿" : "Contributed") : (lang === "zh" ? "最新长文" : "Latest essay"),
          },
        } : {}),
      };
    })();
  },
  pages: [
    { slug: "item-foot", name: "新闻详情页尾", path: "/zh/items/ftsp96bdf4yl9u8kvvg6wt4xt", foot: true, notes: [
      { text: "新闻页底部新增报刊风「探索 e/acc」四柱导览，引导外来读者直达新版首页、今日日报、加速史与最新长文", before: ".item-onward", after: "[data-edition-guide]" },
    ] },
    { slug: "story-foot", name: "事件详情页尾", path: "/zh/story/8189ef7d-a409-429b-a0c9-787baf05034c", foot: true, notes: [
      { text: "事件页订阅区下方新增克制的细线版面导览，连接首页、今日日报、加速史与最新署名长文", before: '[data-subscribe-cta="story_inline"]:not([data-subscribe-place])', after: "[data-edition-guide]" },
    ] },
  ],
};
