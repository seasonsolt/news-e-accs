import { Link } from "@aihot/web/lib/navigation";
import { localeFromMatches, Text, translate, useTranslate } from "@aihot/web/lib/i18n";
// Public method statement for the leaderboard (method v16, modules/leaderboard/README.md).
// The copy states how rankings are actually computed; it changes only together with the method.
import { SITE } from "@aihot/site";
import { useLoaderData } from "react-router";
import type { LbRunInfo } from "@aihot/leaderboard/contracts";
import { loadOr404 } from "@aihot/web/lib/api.server";
import { breadcrumbLd, pageMeta } from "@aihot/web/lib/seo";
import { pct } from "../features/format";
import { fullDateTime } from "@aihot/web/lib/format";
import { IconArrowLeft, IconChevronRight } from "@aihot/web/components/icons";
import { RailSection, ReadingLayout } from "@aihot/web/components/ui/Page";
import { Deck } from "@aihot/web/components/shell/Deck";

interface RulesData {
  run: LbRunInfo;
  budgets: Array<{ key: string; name: string; weight: number; sources: string[] }>;
  anchors: string[];
}

export async function loader({ request }: { request: Request }) {
  return loadOr404<RulesData>("/api/site/leaderboard/rules", { request, signal: request.signal });
}

export function meta({ matches }: { matches?: Array<{ id: string; data?: unknown }> } = {}) {
  const locale = localeFromMatches(matches ?? []);
  const tx = (message: string, ...values: unknown[]) => translate(locale, message, ...values);
  return pageMeta({
    title: tx("共识指数计算方法"),
    description: tx("查看 {0} 模型榜如何核验公开成绩、比较共同参评结果、处理缺失证据，并确定排名和 0—100 共识指数。", SITE.name),
    path: "/leaderboard/rules",
    jsonLd: breadcrumbLd([
      { name: tx("模型榜"), path: "/leaderboard" },
      { name: tx("排名怎么算"), path: "/leaderboard/rules" },
    ]),
  }, locale);
}

export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=3600" };
}

const STEPS = [
  {
    n: "01",
    title: "先确认，是同一个模型",
    body: "统一各家榜单的名称和版本。同一模型的不同推理档位只选一个代表配置，选择规则预先确定，不挑最高分。匿名测试代号和混用其他模型完成任务的成绩排除；已正式公开的 Preview 版本可以参加。",
  },
  {
    n: "02",
    title: "让真正测过的模型相互比较",
    body: "只比较同一评测中的真实成绩。双方都有公开误差时，误差范围内的微小差异更接近平局，不当成确定胜负。没有测到，就没有这一场比较。",
  },
  {
    n: "03",
    title: "先定票权，再汇总共同意见",
    body: "每项评测使用预先确定的预算。综合榜至少要求三家评测机构、三个证据家族与三个专项覆盖；同一来源重复抓取或展示切片，不会凭空增加票权。",
  },
  {
    n: "04",
    title: "寻找冲突最少的完整排名",
    body: "不同评测的意见可能冲突。我们选择违背共同证据净票权最少的一条顺序，再单独计算展示指数。缺测不补零分，也不猜测未公开的成绩。",
  },
];

const FAQ = [
  {
    q: "为什么有的模型证据较少，也能上榜？",
    a: "评测数量与能力是两件事。综合榜至少需要三家机构与跨能力证据。多数分类要求两家机构，知识采用同一机构的两项评测并明确说明。缺测不记零分，但仍可能造成偏差。",
  },
  {
    q: "“证据敏感”是什么意思？",
    a: "删去一项评测或一家机构、将单项权重上下调整 20%、或改变误差处理后，名次范围达到三名或以上、某些情景失去参评资格，或有对照未完成，就会提示证据敏感。详情页的情景范围不是 95% 置信区间，不包含未知成绩。",
  },
  {
    q: "前面的模型一定在两两比较中获胜吗？",
    a: "不一定。A 可能胜 B，B 胜 C，C 又胜 A。完整榜单要权衡这些冲突；非相邻名次可能与单独比较不同。数学最优表示按当前规则的总冲突最少，不表示已证明所有真实工作中的能力顺序。",
  },
  {
    q: "为什么排名可能和我的体验不同？",
    a: "榜单汇集公开评测，反映这些证据支持的综合能力。实际体验还受产品版本、推理档位、工具环境和长任务稳定性影响。我们会用新评测检验旧排名；分数接近时，不应把一两名之差理解成明显强弱。",
  },
  {
    q: "新模型什么时候会出现？",
    a: "{0} 每天检查四次上游结果。只有评测方实际发布了新模型的成绩，才能用于排名；网页刷新、价格更新或我们的抓取时间，都不算重新评测。",
  },
  {
    q: "某家榜单暂时打不开，会怎样？",
    a: "仍有效的来源快照可继续使用。相同评测版本内，临时漏行最多沿用最近七天已核验的记录；仍在公开榜中保留的有效成绩，不因数值长期不变被删除。官方撤回、更正、换版会相应失效或替换，不保留历史最高分。整轮计算失败时保留上一轮有效榜及原时间。",
  },
  {
    q: "综合指数会和专项评测重复计分吗？",
    a: "我们根据公开的题库与方法说明检查重叠，并限制相关来源的总份额；无法确认的相关性仍是局限。当前 AA 指数占 30%；Arena 整体文本与创作专项共享原有 10% 真人偏好份额，各占 5%。两项有重叠投票，因此仍算同一个证据家族，不假装是两家独立评测。",
  },
  {
    q: "为什么某个评测被标为“接近饱和”？",
    a: "它的前 10 名相差不到 3 个百分点，已经很难区分强模型。这一轮它按一半权重计分；以后分数重新拉开，会自动恢复。标记只看分数分布，不代表评测质量差。",
  },
  {
    q: "价格或速度会影响排名吗？",
    a: "都不会。价格只供你了解 API 的使用成本，统一按每百万 Token 展示，并附价格来源。它不代表订阅费用。",
  },
];

const SECTIONS = [
  ["#rules-steps", "四步得出排名"],
  ["#rules-budgets", "证据怎么分配"],
  ["#rules-succession", "评测也会老化"],
  ["#rules-faq", "常见问题"],
  ["#rules-details", "计算细节"],
] as const;

/** One question or detail block: a hairline row that opens in place. */
function Disclosure({ summary, children, defaultOpen = false }: { summary: React.ReactNode; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <details className="disclosure group border-b border-line" open={defaultOpen}>
      <summary className="flex min-h-11 items-center justify-between gap-3 py-4 text-[14px] font-semibold text-ink transition-colors hover:text-accent">
        {summary}
        <span className="shrink-0 text-[18px] font-normal leading-none text-ink-4 transition-transform duration-200 group-open:rotate-45" aria-hidden="true">
          +
        </span>
      </summary>
      <div className="max-w-[64em] pb-5 text-[13px] leading-[1.8] text-ink-3">{children}</div>
    </details>
  );
}

function Eyebrow({ children }: { children: React.ReactNode }) {
  return <span className="mono text-[12px] font-semibold tracking-[0.14em] text-accent">{children}</span>;
}

export default function LeaderboardRulesPage() {
  const tx = useTranslate();
  const { run, budgets, anchors } = useLoaderData<typeof loader>();
  const aside = (
    <>
      <RailSection title={tx("本页内容")} className="hidden lg:block">
        <nav aria-label={tx("本页内容")} className="-mx-2 -mb-1">
          {SECTIONS.map(([href, label]) => (
            <a key={href} href={href} className="block rounded-control px-2 py-2 text-[14px] text-ink-2 transition-colors hover:bg-bg-sunk hover:text-ink">
              {tx(label)}
            </a>
          ))}
        </nav>
      </RailSection>
      <RailSection title={tx("当前方法")}>
        <dl className="space-y-2 text-[13px]">
          <div className="flex gap-3">
            <dt className="w-14 shrink-0 text-ink-4"><Text value="方法版本" /></dt>
            <dd className="mono min-w-0 text-ink-2">{run.methodologyVersion}</dd>
          </div>
          <div className="flex gap-3">
            <dt className="w-14 shrink-0 text-ink-4"><Text value="本轮计算" /></dt>
            <dd className="mono min-w-0 text-ink-2">{fullDateTime(run.generatedAt)}</dd>
          </div>
        </dl>
      </RailSection>
      <RailSection title={tx("继续看")}>
        <nav aria-label={tx("继续看")} className="-mx-2 -mb-1">
          {[
            ["/leaderboard", tx("模型榜")],
            ["/leaderboard/sources", tx("每一份评测证据")],
          ].map(([to, label]) => (
            <Link key={to} to={to!} prefetch="intent" className="tap-row flex min-h-11 items-center justify-between rounded-control px-2 py-2 text-[14px] text-ink-2 transition-colors hover:bg-bg-sunk hover:text-ink lg:min-h-0">
              {label}
              <IconChevronRight size={14} className="text-ink-4" />
            </Link>
          ))}
        </nav>
      </RailSection>
    </>
  );
  return (
    <>
      <Deck light="gold"
        compact
        label={tx("排名怎么算")}
        kicker={<Link to="/leaderboard" className="inline-flex min-h-11 -my-2.5 items-center gap-1 hover:text-[var(--heat-hi)] lg:my-0 lg:min-h-0"><IconArrowLeft size={14} /><Text value="返回模型榜" /></Link>}
        title={tx("排名怎么算")}
        description={tx("综合多家公开评测，了解排名背后的证据与方法。")}
      />
      <ReadingLayout aside={aside}>
        <nav aria-label={tx("本页内容")} className="h-scroll-bleed scroll-fade-x scrollbar-none mb-5 flex gap-2 overflow-x-auto overscroll-x-contain pb-1 lg:hidden">
          {SECTIONS.map(([href, label]) => (
            <a key={href} href={href} className="tap-scale inline-flex h-11 shrink-0 items-center rounded-full border border-line bg-surface px-4 text-[13px] font-medium text-ink-2">
              {tx(label)}
            </a>
          ))}
        </nav>
        <section className="mt-2 grid items-center gap-5 rounded-panel border border-line-soft bg-bg-sunk px-4 py-5 dark:bg-bg-muted/40 sm:px-6 sm:py-7 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:px-10 md:py-9 lg:mt-6 lg:grid-cols-1 xl:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
          <p className="mono text-[48px] font-medium leading-none tracking-[-0.04em] text-accent md:text-center">0—100</p>
          <div>
            <h2 className="text-[18px] font-bold text-ink"><Text value="共同的证据，清楚的顺序。" /></h2>
            <p className="mt-2.5 text-[13px] leading-[1.8] text-ink-3"><Text value="综合多家公开评测，在完整排名中尽量减少与已知成绩的冲突。综合榜和四类榜单都最多展示前 30 名。" /></p>
            <p className="mt-1.5 text-[13px] leading-[1.8] text-ink-3"><Text value="共识指数把支持原排名的证据差异换算为 0—100，方便比较，不是正确率或能力差距的百分比。支持接近时可以同分，名次仍由完整证据决定。" /></p>
          </div>
        </section>

        <ol id="rules-steps" className="mt-8 grid scroll-mt-6 gap-x-10 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          {STEPS.map((s) => (
            <li key={s.n} className="border-b border-line py-5">
              <span className="mono text-[12px] text-ink-4">{s.n}</span>
              <h2 className="mt-2 text-[16px] font-bold text-ink"><Text value={s.title} /></h2>
              <p className="mt-1.5 text-[13px] leading-[1.8] text-ink-3"><Text value={s.body} /></p>
            </li>
          ))}
        </ol>

        <section id="rules-budgets" className="mt-12 scroll-mt-6">
          <Eyebrow>A BALANCED VIEW</Eyebrow>
          <h2 className="mt-2 text-[20px] font-bold text-ink"><Text value="综合测试、真人盲选、专项评测，一起看。" /></h2>
          <p className="mt-1.5 max-w-[64em] text-[13px] leading-[1.8] text-ink-3"><Text value="综合评测占 30%，真人盲选占 10%，各项专项评测合计占 60%。新增评测先核对公开说明中的重叠关系，再从对应份额中分配；缺失份额不转给其他评测。" /></p>
          <ul className="mt-6 grid gap-x-8 gap-y-7 sm:grid-cols-2 xl:grid-cols-3" aria-label={tx("证据预算分配")}>
            {budgets.map((b) => (
              <li key={b.key} className="flex flex-col border-t border-line pt-3">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-[14px] font-semibold text-ink">{b.name}</span>
                  <span className="mono text-[20px] font-medium text-ink">{pct(b.weight, 0)}</span>
                </span>
                <span className="mt-2.5 text-[12px] leading-[1.7] text-ink-4">{b.sources.join(" · ") || "—"}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 max-w-[64em] text-[13px] leading-[1.8] text-ink-3"><Text value="编程、推理、知识、专业办公分别寻找真实评测，分类分独立计算。视觉理解与多语言证据继续保留在综合榜；调整分类名称不会增加同一份成绩的投票权。综合分不等于分类分的算术平均。分类通常至少有两项有效评测、五个可比较型号才展示。知识目前由 Epoch 的两套评测支持，并明确说明同机构的局限。创作偏好、网页开发等证据继续用于综合榜，首版不单设审美和写作榜。" /></p>
        </section>

        <section id="rules-succession" className="mt-12 scroll-mt-6">
          <Eyebrow>BENCHMARKS AGE</Eyebrow>
          <h2 className="mt-2 text-[20px] font-bold text-ink"><Text value="评测也会老化，主力会换。" /></h2>
          <div className="mt-1.5 max-w-[64em] space-y-3 text-[13px] leading-[1.8] text-ink-3">
            <p><Text value="一份评测刚出来时能拉开强弱，几年后头部模型挤在一起、题目也进了训练数据，它就分不出谁更强了。编程就是这样：从 SWE-bench Verified，到 DeepSWE，再到现在由开源维护者亲自出题的 FrontierCode。我们会在新评测数据稳定、运行条件公开后，把份额交给它，旧评测降为交叉证据，而不是让它继续投满票。" /></p>
            <p><Text value="方法 v16 起，编程预算 12% 的分配是：FrontierCode 4.8%，TapTap Maker 2.4%，Arena WebDev 2.4%，DeepSWE 1.2%，LiveBench 编程 1.2%。换主力属于方法变更，会升方法版本并在这里写明。" /></p>
            <p><Text value="方法 v17 起，LiveBench 由已停止收录新模型的 1.0 切换至 LiveBench 2.0：编程采用 Coding + Long Agentic，推理采用 Reasoning + Data Analysis，写作与表达采用 Research + Design，各项预算占比不变。" /></p>
            <p><Text value="除了人工换代，每一轮还会自动检查饱和：对有满分上限的评测（通过率、百分制），如果前 10 名相差不到 3 个百分点，本轮按一半权重计分，并在评测页标出“接近饱和”。Elo 这类没有上限的分数不做这项检查。减掉的份额不转给其他评测。" /></p>
          </div>
        </section>

        <section id="rules-faq" className="mt-12 scroll-mt-6">
          <h2 className="text-[20px] font-bold text-ink"><Text value="你可能还想知道" /></h2>
          <div className="mt-3 border-t border-line">
            {FAQ.map((f) => (
              <Disclosure key={f.q} summary={tx(f.q)}>
                {tx(f.a, SITE.name)}
              </Disclosure>
            ))}
          </div>
        </section>

        <section id="rules-details" className="mt-10 scroll-mt-6 border-t border-line">
          <Disclosure summary={tx("查看计算细节与当前版本")}>
            <div className="space-y-3">
              <p><Text value="方法版本：" /><code className="mono rounded-mark bg-bg-sunk px-1.5 py-0.5 text-[12px] text-ink-2">{run.methodologyVersion}</code><Text value="。采用加权不完整 Kemeny 排序。每对共同参评模型汇总净支持 M；目标是最小化所有被排反的净支持之和。整数优化返回最优状态和目标上下界，只有完整通过验证的结果才用于正式发布。" /></p>
              <p><Text value="双方有明确标准误时，净支持取 2Φ(分差 / 合成标准误) − 1，默认零协方差；其他比较只取原始领先方向。未知误差并非零误差，小分差按序数处理仍是局限。票权针对潜在模型对，覆盖型号多的来源会使用更多比较位置，不能把名义预算解读为最终名次的精确贡献率。" /></p>
              <p><Text value="展示指数保留原排序：逐对反转相邻模型的先后，允许其余模型重排，计算最少增加的逆向净支持。沿原排名累加这些非负支持差，再相对固定参照组用 sigmoid 映射到 0—100。替代顺序同样最优时保留零间距，显示保留一位小数，不人为设置最低分差。指数不参与反向排序；入榜集合、参照型号与证据变化仍会影响指数，分差不等于真实能力距离。同代价求解固定型号 ID 次序；整数优化使用 HiGHS 求解器（highs 1.15.3），误差换算的正态分布函数与 SciPy norm.cdf 采用同一算法；来源、协议、参评资格和每轮计算输入均保存版本。未连接到共同证据网络时不发布跨分量的假精确顺序。" /></p>
              <p><Text value="固定参照型号：" /><span className="mono text-[12px] text-ink-2">{anchors.join(tx("、"))}</span><Text value="。参照组用于指数尺度，不指定任何厂商应排第几；不同分类的指数不直接比较。" /></p>
            </div>
          </Disclosure>
        </section>

        <Link to="/leaderboard/sources" className="mt-6 inline-flex min-h-11 items-center gap-1 text-[14px] font-medium text-accent hover:text-accent-ink lg:mt-8 lg:min-h-0"><Text value="查看每一份评测证据 →" /></Link>
      </ReadingLayout>
    </>
  );
}
