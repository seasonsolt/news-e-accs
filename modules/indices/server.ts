import { costReading } from "@aihot/contracts/chronicle";
import { COST_OF_INTELLIGENCE_TOOL } from "./contracts.ts";
import { z } from "zod";
import { defineServerModule } from "@aihot/backend/modules";
import { siteUrl } from "@aihot/backend/publication/links";
import { registerIndices } from "./api/indices.ts";
import { costOfIntelligenceAnswer } from "./backend/agent.ts";
import { findPriceGaps } from "./backend/cost-of-intelligence.ts";
import { loadCostOfIntelligence } from "./backend/publication.ts";

const PRICE_STALE_DAYS = 30;

export default defineServerModule({
  name: "indices",
  http: registerIndices,
  newsletter: { cost: async () => costReading(await loadCostOfIntelligence()) },
  async alerts(now) {
    const { verifiedOn, missing } = await findPriceGaps();
    const ageDays = verifiedOn ? Math.floor((now - Date.parse(`${verifiedOn}T00:00:00Z`)) / 86_400_000) : null;
    const stale = ageDays !== null && ageDays > PRICE_STALE_DAYS;
    if (!missing.length && !stale) return [];
    const parts: string[] = [];
    if (missing.length) parts.push(`${missing.length} 个 GPQA ≥ 75% 的在售模型尚未录入官方价：${missing.slice(0, 6).map((m) => `${m.name} (${Math.round(m.score * 100)}%)`).join("、")}`);
    if (stale) parts.push(`官方价种子文件上次核对于 ${verifiedOn}（已过 ${ageDays} 天）`);
    return [{
      key: "indices.prices",
      level: "later",
      title: "智能成本指数需要补录官方价格",
      detail: parts.join("；"),
    }];
  },
  agent: {
    abilities: [{
      path: "/cost-of-intelligence",
      title: "智能成本指数",
      ask: "同等能力的 AI 模型便宜了多少、多久便宜一半",
      answer: async () => costOfIntelligenceAnswer(await loadCostOfIntelligence()),
      etagPrefix: "agent-cost-of-intelligence",
      cacheControl: "public, max-age=300, s-maxage=600, stale-while-revalidate=3600",
      mcp: {
        tool: COST_OF_INTELLIGENCE_TOOL,
        use: "for how fast the price of a fixed AI capability falls",
        description: "The cost-of-intelligence index: for each GPQA Diamond and FrontierMath v2 accuracy threshold, the cheapest first-party API price (blended USD per million tokens) at which a model at or above it could be bought, how many times cheaper it has become, and how many months the price takes to halve.",
        input: z.object({
          lang: z.enum(["en", "zh"]).default("zh").describe("Response language: 'en' or 'zh' (defaults to 'zh')."),
        }),
        run: async (args) => {
          const lang = args.lang === "en" ? "en" : "zh";
          const data = await loadCostOfIntelligence();
          const mapTiers = (tiers: typeof data.tiers) =>
            tiers.map((t) => ({ threshold: t.threshold, reference: t.reference, ratio: t.ratio, halvingMonths: t.halvingMonths, first: t.points[0] ?? null, current: t.points.at(-1) ?? null }));
          return {
            text: costOfIntelligenceAnswer(data, lang),
            structured: {
              asOf: data.asOf,
              pricesVerifiedOn: data.pricesVerifiedOn ?? null,
              modelCount: data.modelCount,
              page: siteUrl(lang === "en" ? "/index/cost-of-intelligence" : "/zh/index/cost-of-intelligence"),
              csv: siteUrl("/api/site/indices/cost-of-intelligence.csv"),
              tiers: mapTiers(data.tiers),
              ...(data.frontierMath ? {
                frontierMath: {
                  modelCount: data.frontierMath.modelCount,
                  csv: siteUrl("/api/site/indices/cost-of-intelligence.csv?benchmark=frontiermath"),
                  tiers: mapTiers(data.frontierMath.tiers),
                },
              } : {}),
            },
          };
        },
      },
    }],
  },
  async llms() {
    return { pages: [`- [Cost of intelligence](${siteUrl("/index/cost-of-intelligence")}): how fast the price of a fixed GPQA Diamond or FrontierMath v2 score falls; CSV at ${siteUrl("/api/site/indices/cost-of-intelligence.csv")} (add ?benchmark=frontiermath for FrontierMath v2)`] };
  },
  sitemap: { pages: [{ loc: "/index/cost-of-intelligence", changefreq: "weekly", priority: 0.8 }] },
});
