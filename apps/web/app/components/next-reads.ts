import type { NextReads } from "@aihot/contracts/site";

export interface ReadingLink { to: string; title: string; label: string }

export interface EditionGuideLink {
  to: string;
  kicker: string;
  title: string;
  /** True when `title` is already localized content (e.g. a report or essay title) rather than a UI key. */
  literal?: boolean;
}

const DISCOVERY_SHOWN = 3;

/**
 * Editorial relationships come first, all of them (the API bounds how many). Then the daily for discovery,
 * or a few hot stories when no daily exists.
 */
export function readingLinks(reads: NextReads | null, related: ReadingLink[], currentStory: string | null): ReadingLink[] {
  const discovery: ReadingLink[] = reads?.daily
    ? [{ to: `/daily/${reads.daily.key}`, title: reads.daily.title || reads.daily.key, label: "今日还有哪些重要变化" }]
    : (reads?.hot ?? []).map((h) => ({ to: `/story/${h.storyPublicId}`, title: h.title, label: "正在热议" }));
  const seen = new Set(currentStory ? [`/story/${currentStory}`] : []);
  const titles = new Set<string>();
  const unseen = (link: ReadingLink) => {
    const title = link.title.trim().toLowerCase();
    if (seen.has(link.to) || titles.has(title)) return false;
    titles.add(title);
    seen.add(link.to);
    return true;
  };
  return [...related.filter(unseen), ...discovery.filter(unseen).slice(0, DISCOVERY_SHOWN)];
}

/**
 * Restrained broadsheet recirculation links for visitors who land directly on /items/:id or /story/:id:
 * routes them onward to the front page, today's 24-hour daily edition, the Chronicle, and the latest essay.
 */
export function editionGuideLinks(
  reads: NextReads | null,
  opts: { hasDaily: boolean; hasChronicle: boolean; hasEssays: boolean },
): EditionGuideLink[] {
  const links: EditionGuideLink[] = [
    { to: "/", kicker: "新版首页", title: "今日精选与 24 小时快报" },
  ];
  if (opts.hasDaily) {
    links.push({
      to: reads?.daily ? `/daily/${reads.daily.key}` : "/daily",
      kicker: "今日日报",
      title: reads?.daily?.title || "今日 24 小时 AI 日报",
      literal: Boolean(reads?.daily?.title),
    });
  }
  if (opts.hasChronicle) {
    links.push({ to: "/chronicle", kicker: "加速史", title: "从火种到智能体的文明曲线" });
  }
  if (reads?.essay?.path && reads.essay.title) {
    links.push({
      to: reads.essay.path,
      kicker: "最新长文",
      title: reads.essay.title,
      literal: true,
    });
  } else if (opts.hasEssays) {
    links.push({ to: "/essays", kicker: "署名长文", title: "深度长文与年度回顾" });
  }
  return links;
}
