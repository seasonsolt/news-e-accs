// Seeds a fresh site from the industry pack: the demo sources (industry/sources.json, only the ones not
// there yet, so admin edits are never undone). Topics need no seeding: they are read from industry/topics.json.
// Also the budget rows of paid services added since release migrations stopped writing rows, again only
// where none is there, so the admin's limits stay.
// Re-runnable:  node --env-file=.env scripts/seed.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";

interface SeedSource {
  id: string;
  name: string;
  kind: "rss" | "web_list" | "json_list" | "x_search" | "mp_account" | "external";
  config: Record<string, unknown>;
  tier?: string;
  owner_entity_id?: string | null;
  participation_mode?: string;
  interval_minutes?: number;
  tags?: string[];
  site_fulltext?: boolean;
  syndicate_fulltext?: boolean;
  enabled?: boolean;
}

const { sources } = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as { sources: SeedSource[] };
let added = 0;
for (const s of sources) {
  assertSupportedConfig(s.kind, s.config);
  const tier = s.tier ?? "T2";
  // First-party means a T1 source, as the admin sets it.
  const inserted = await sql`
    INSERT INTO sources (id, name, kind, config, tier, first_party, owner_entity_id, participation_mode, interval_minutes, tags, site_fulltext, syndicate_fulltext, enabled, next_fetch_at)
    VALUES (${s.id}, ${s.name}, ${s.kind}, ${sql.json(s.config as never)}, ${tier}, ${tier === "T1"}, ${s.owner_entity_id ?? null},
            ${s.participation_mode ?? "editorial"}, ${s.interval_minutes ?? 60}, ${s.tags ?? []}, ${s.site_fulltext ?? false}, ${s.syndicate_fulltext ?? false},
            ${s.enabled ?? true}, now())
    ON CONFLICT (id) DO NOTHING RETURNING id`;
  added += inserted.length;
}
console.log(`sources: ${added} added, ${sources.length - added} already there`);

const budgets = await sql`
  INSERT INTO budgets (service, per_minute, per_hour, per_day, daily_usd_limit, note) VALUES
    ('codex', 2, 20, 60, NULL, '公众号配图（服务器上的 codex，按次消耗账号额度）'),
    ('codex-text', 20, 300, 3000, NULL, '文字步骤用 Codex 模型时（服务器上的 codex，按次消耗账号额度）'),
    ('agy-text', 10, 100, 500, NULL, '文字步骤用 agy 模型时（worker 机器上的 Antigravity CLI，按次消耗 Google 账号额度）'),
    ('xjjk-deepseek', 30, 600, 5000, 10.0000, 'agy 额度不足或异常时的 DeepSeek 备用通道（每日上限 $10）')
  ON CONFLICT (service) DO NOTHING RETURNING service`;
if (budgets.length) console.log(`budgets: ${budgets.map((b) => b.service).join(", ")} added`);
const sdCap = await sql`
  UPDATE budgets SET daily_usd_limit = 1.5000
  WHERE service = 'socialdata' AND daily_usd_limit IS NULL
  RETURNING service`;
if (sdCap.length) console.log("budgets: socialdata daily_usd_limit set to $1.50");
const prices = await sql`
  INSERT INTO service_prices (service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok, per_request, source_url, verified_on, note) VALUES
    ('xjjk-deepseek', 'deepseek-v4.1-flash', 'CNY', 2.0, 0.2, 8.0, NULL, 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing', '2026-12-19', 'DeepSeek V4.1 Flash 高峰标价（¥2/¥0.2/¥8 每百万 token），用于 daily_usd_limit 保守计费')
  ON CONFLICT (service, model) DO NOTHING RETURNING service, model`;
if (prices.length) console.log(`service_prices: ${prices.map((p) => `${p.service}/${p.model}`).join(", ")} added`);
await closeDb();
