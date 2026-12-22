import { CATEGORIES } from "@aihot/industry/taxonomy";
import type { CategoryKey, ChannelKey } from "@aihot/contracts/taxonomy";

/** What a filtered feed is called and what it takes in (zh); null when only a tag, or nothing, narrows it. */
export function feedHeading({ category, channel }: { category: CategoryKey | null; channel: ChannelKey }): { title: string; note: string } | null {
  const meta = CATEGORIES.find((c) => c.key === category);
  if (meta) return { title: meta.label, note: meta.note };
  if (channel === "firstParty") return { title: "一手", note: "模型厂商、公司和研究机构自己发布的消息：官网、官方博客和官方账号。" };
  return null;
}
