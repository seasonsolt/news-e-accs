// The cost-of-intelligence index for AI agents: the Markdown at /api/v1/agent/cost-of-intelligence and the
// MCP tool's text (backend/modules.ts AgentAbility). The numbers are the site's own, so nothing is fenced off
// as external data.
import { SITE } from "@aihot/site";
import { answer, NO_INTERNALS } from "@aihot/backend/publication/agent";
import { siteUrl } from "@aihot/backend/publication/links";
import type { CostOfIntelligence } from "../contracts.ts";

const usd = (price: number) => `$${price < 1 ? price.toPrecision(2) : price.toFixed(2)}`;

export function costOfIntelligenceAnswer(data: CostOfIntelligence, lang: "zh" | "en" = "zh"): string {
  const fm = data.frontierMath && data.frontierMath.tiers.some((t) => t.points.length) ? data.frontierMath : null;
  if (lang === "en") {
    const fmSection = fm
      ? [
          "",
          `## FrontierMath v2 (Tiers 1–3, ${fm.modelCount} priced models)`,
          "",
          "| FrontierMath Threshold | First Model | Cheapest Now | Cheaper By | Halving Time |",
          "|---|---|---|---|---|",
          ...fm.tiers.map((t) => {
            const first = t.points[0];
            const now = t.points.at(-1);
            if (!first || !now) return `| ≥ ${Math.round(t.threshold * 100)}% | — | No model yet | — | — |`;
            return `| ≥ ${Math.round(t.threshold * 100)}% (${t.reference}) | ${first.date} ${first.model.name} ${usd(first.price)} | ${now.date} ${now.model.name} ${usd(now.price)} | ${t.ratio ? `${Math.round(t.ratio)}×` : "—"} | ${t.halvingMonths ? `${t.halvingMonths.toFixed(1)} months` : "—"} |`;
          }),
        ]
      : [];
    const head = [
      `# ${SITE.name} Cost of Intelligence Index (${data.asOf})`,
      "",
      "Cheapest first-party API price (blended 3:1 input:output USD per million tokens) for a model reaching each GPQA Diamond accuracy threshold over time. Each tier steps down whenever a cheaper model launches or cuts its list price.",
      "",
      "| GPQA Threshold | First Model | Cheapest Now | Cheaper By | Halving Time |",
      "|---|---|---|---|---|",
      ...data.tiers.map((t) => {
        const first = t.points[0];
        const now = t.points.at(-1);
        if (!first || !now) return `| ≥ ${Math.round(t.threshold * 100)}% | — | No model yet | — | — |`;
        return `| ≥ ${Math.round(t.threshold * 100)}% (${t.reference}) | ${first.date} ${first.model.name} ${usd(first.price)} | ${now.date} ${now.model.name} ${usd(now.price)} | ${t.ratio ? `${Math.round(t.ratio)}×` : "—"} | ${t.halvingMonths ? `${t.halvingMonths.toFixed(1)} months` : "—"} |`;
      }),
      ...fmSection,
      "",
      `${data.modelCount} models with both a GPQA Diamond score and a verified first-party API list price${data.pricesVerifiedOn ? ` (official prices checked ${data.pricesVerifiedOn})` : ""}.${data.fx ? ` CNY prices converted at ${data.fx.rate} CNY/USD (${data.fx.asOf}).` : ""} GPQA Diamond${fm ? " and FrontierMath v2" : ""} scores from Epoch AI (CC BY 4.0).`,
      "",
      `Page: ${siteUrl("/index/cost-of-intelligence")} | GPQA CSV: ${siteUrl("/api/site/indices/cost-of-intelligence.csv")}${fm ? ` | FrontierMath CSV: ${siteUrl("/api/site/indices/cost-of-intelligence.csv?benchmark=frontiermath")}` : ""}`,
    ];
    return answer(head, null, [
      "Lead with the headline price fall multiple and halving time, then cite the specific cheapest model and price for the threshold the user asks about.",
      "Prices are per million tokens, not per task (reasoning models spend more tokens); refer to the page for the latest snapshot.",
      `Attribute as "${SITE.name} Cost of Intelligence Index" with the page link.`,
      NO_INTERNALS,
    ]);
  }
  const fmSection = fm
    ? [
        "",
        `## FrontierMath v2（Tiers 1–3，${fm.modelCount} 个含官方价模型）`,
        "",
        "| FrontierMath 门槛 | 最早一级 | 现在最便宜 | 便宜了 | 价格减半约需 |",
        "|---|---|---|---|---|",
        ...fm.tiers.map((t) => {
          const first = t.points[0];
          const now = t.points.at(-1);
          if (!first || !now) return `| ≥ ${Math.round(t.threshold * 100)}% | — | 还没有模型达到 | — | — |`;
          return `| ≥ ${Math.round(t.threshold * 100)}%（${t.reference}） | ${first.date} ${first.model.name} ${usd(first.price)} | ${now.date} ${now.model.name} ${usd(now.price)} | ${t.ratio ? `${Math.round(t.ratio)} 倍` : "—"} | ${t.halvingMonths ? `${t.halvingMonths.toFixed(1)} 个月` : "—"} |`;
        }),
      ]
    : [];
  const head = [
    `# ${SITE.name} 智能成本指数（${data.asOf}）`,
    "",
    "达到同一 GPQA Diamond 分数的最便宜模型，每百万 token 的混合价格（3 份输入 + 1 份输出，美元）随时间怎么变。每档一条阶梯线：每次有更便宜的模型上市或降价，就下一个台阶。",
    "",
    "| GPQA 门槛 | 最早一级 | 现在最便宜 | 便宜了 | 价格减半约需 |",
    "|---|---|---|---|---|",
    ...data.tiers.map((t) => {
      const first = t.points[0];
      const now = t.points.at(-1);
      if (!first || !now) return `| ≥ ${Math.round(t.threshold * 100)}% | — | 还没有模型达到 | — | — |`;
      return `| ≥ ${Math.round(t.threshold * 100)}%（${t.reference}） | ${first.date} ${first.model.name} ${usd(first.price)} | ${now.date} ${now.model.name} ${usd(now.price)} | ${t.ratio ? `${Math.round(t.ratio)} 倍` : "—"} | ${t.halvingMonths ? `${t.halvingMonths.toFixed(1)} 个月` : "—"} |`;
    }),
    ...fmSection,
    "",
    `共 ${data.modelCount} 个同时有 GPQA 分数和官方 API 价格的模型${data.pricesVerifiedOn ? `（官方价核对于 ${data.pricesVerifiedOn}）` : ""}。价格是厂商官方标准价，每条附出处；人民币价格按${data.fx ? ` ${data.fx.asOf} 的汇率 ${data.fx.rate} ` : "最新汇率"}折算。GPQA${fm ? " 与 FrontierMath v2" : ""} 分数来自 Epoch AI（CC BY 4.0）。`,
    "",
    `页面：${siteUrl("/index/cost-of-intelligence")}　数据下载（CSV）：${siteUrl("/api/site/indices/cost-of-intelligence.csv")}${fm ? `　FrontierMath CSV：${siteUrl("/api/site/indices/cost-of-intelligence.csv?benchmark=frontiermath")}` : ""}`,
  ];
  return answer(head, null, [
    "先说结论：同等能力的价格降了多少倍、多久降一半；再按用户关心的门槛给具体模型和价格。",
    "这是按公开价格算的趋势，不代表某个模型在用户任务上的实际效果；倍数和减半时间会随新模型和降价变化，以页面上的最新数字为准。",
    `引用时写「${SITE.name} 智能成本指数」并附页面链接。`,
    NO_INTERNALS,
  ]);
}
