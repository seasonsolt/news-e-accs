// The news just before an article, which its page leads on to: the front page's day, run backwards.
import type { EarlierItemResponse } from "@aihot/contracts/site";
import { sql } from "../db.ts";
import { seatedCondition } from "./scope.ts";

/** The latest selected news that broke before this article's, from another fact and another event; null when there is none. */
export async function loadEarlierItem(id: string, now = new Date()): Promise<EarlierItemResponse> {
  const [row] = await sql<{ id: string; title: string; timeline_at: Date }[]>`
    SELECT p.article_id AS id, p.title, p.timeline_at
    FROM publications here JOIN publications p ON p.sort_at < here.sort_at
    WHERE here.article_id = ${id} AND here.visibility = 'public' AND ${seatedCondition(now)}
      AND (here.fact_id IS NULL OR p.fact_id IS DISTINCT FROM here.fact_id)
      AND (here.story_id IS NULL OR p.story_id IS DISTINCT FROM here.story_id)
    ORDER BY p.sort_at DESC, p.article_id LIMIT 1`;
  return { item: row ? { id: row.id, title: row.title, timelineAt: row.timeline_at.toISOString() } : null };
}
