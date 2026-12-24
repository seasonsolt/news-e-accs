// What the current interface change does, page by page: rewrite this file for each change (docs/ui-compare.md).
// Every note is one short sentence and points at the same thing on both sides.
import { providerName } from "@aihot/leaderboard/backend/registry";
import type { Note, Review } from "./types.ts";

const section = (heading: string) => `xpath=(//h2[normalize-space()="${heading}"]/ancestor::section[1])[1]`;
const wheatHead = (text: string): Note => ({ text, before: "section.deck", after: ".deck.is-wheat" });
const plainHead = (text: string): Note => ({ text, before: "section.deck", after: ".deck.is-plain" });

export const REVIEW: Review = {
  title: "2026 圣诞特别版：一屏冬日麦田、全站报刊重塑、加速史新排与日报光带",
  figures: [
    { label: "首页开场高度", before: "约 10 屏漫步", after: "1 屏冬日麦田飘雪" },
    { label: "内页 WebGL 上下文", before: "27 页常驻", after: "0 个（仅首页）" },
    { label: "默认外观", before: "强锁浅色", after: "跟随系统 · 全站报刊化" },
  ],
  figuresNote: "保留首页 3D 麦田石碑并在圣诞期间（12/24–27）覆轻霜飘细雪、夜间石碑升星芒，全站顶边增 2px 圣诞丝带、天光页首轻飘纯 CSS 微雪与页脚暖心落款；加速史整体重构为日光报刊风格；日报新增 24 小时光带。",
  files: { "/leaderboard-sources/": "modules/leaderboard/assets/leaderboard-sources", "/model-providers/": "modules/leaderboard/assets/model-providers" },
  respond: (url, body) => url.includes("/leaderboard")
    ? JSON.parse(JSON.stringify(body), (key, value) => key === "provider" && typeof value === "string" ? providerName(value) : value)
    : body,
  // The news before a news page, which that page ends on (publication/earlier.ts): from another event.
  fill: (url, live) => {
    const id = /^\/api\/site\/items\/([^/]+)\/earlier/.exec(url)?.[1];
    return id ? (async () => {
      const [here, { cards }] = await Promise.all([live(`/api/site/items/${id}?lang=zh`), live("/api/site/timeline?limit=60&lang=zh")]);
      const event = here.story && JSON.stringify(await live(`/api/site/stories/${here.story.publicId}?lang=zh`));
      const before = cards.map((card: any) => card.item).filter((item: any) => item.timelineAt < here.timelineAt && !event?.includes(item.id))
        .sort((a: any, b: any) => b.timelineAt.localeCompare(a.timelineAt))[0];
      return { item: before ? { id: before.id, title: before.title, timelineAt: before.timelineAt } : null };
    })() : null;
  },
  pages: [
    { slug: "home", name: "首页", path: "/zh", notes: [
      { text: "收口为一屏麦田与黑石碑，首屏直给今日日报、精选快跳与智能成本，不再强迫滚十屏", before: "main >> nth=0", after: ".home-field" },
      { text: "一屏之下直接进入今日精选与侧栏长文，顶栏不再消失，底色跟随深浅主题", before: "main ol >> nth=0", after: 'section[aria-labelledby="home-picks-title"]' },
    ] },
    { slug: "item", name: "新闻详情", path: "/zh/items/ftsp96bdf4yl9u8kvvg6wt4xt", notes: [
      { text: "页首保留新闻发生时刻的夜空，浅色模式下正文用冷色纸面，跨页不再整屏闪黑", before: "main h1", after: ".item-sky" },
      { text: "先一句话说清发生了什么，只突出最关键的数字和首组对比", before: "main article section >> nth=0", after: ".item-lede" },
    ] },
    { slug: "item-foot", name: "新闻页尾", path: "/zh/items/ftsp96bdf4yl9u8kvvg6wt4xt", foot: true, notes: [
      { text: "读完以后，页尾衔接再往前一条新闻的天空，点它继续往回走", after: ".item-next" },
    ] },
    { slug: "daily", name: "日报", path: "/zh/daily", notes: [
      wheatHead("日报保留清晨麦田页首并收紧高度，让正文更早出现"),
      { text: "新增 24 小时光带，按真实发生时间标出当日要闻，悬浮/轻点直达对应条目", after: ".daily-strip" },
      { text: "正文使用晨光纸色与朱红序号，去掉深色底板", at: "#today ol >> nth=0" },
    ] },
    { slug: "weekly", name: "周报", path: "/zh/weekly", notes: [
      wheatHead("周报与日报同立清晨麦田，无内页 WebGL 负载"),
    ] },
    { slug: "archive", name: "日报合订本", path: "/zh/daily/archive", notes: [
      wheatHead("合订本保持清晨麦田页首"),
    ] },
    { slug: "all", name: "全部动态", path: "/zh/all", notes: [
      plainHead("列表页改为紧凑纯天光渐变页首（去掉重复麦田条），首屏多露出动态"),
      { text: "精选高亮去掉浮动白卡片，改用左侧强调细线与轻量时辰分隔", at: 'main a[href="/zh/hot"] >> nth=0' },
    ] },
    { slug: "category", name: "分类", path: "/zh?category=ai-models", notes: [
      plainHead("分类页采用紧凑纯天光页首，不再被麦田横幅压低内容"),
    ] },
    { slug: "hot", name: "热点榜", path: "/zh/hot", notes: [
      plainHead("紧凑白天纯天光页首，时光机直接落在天空里"),
      { text: "电报条与热度前三全部去卡片框，改为出版物细线分栏排版", at: 'section[aria-label="热度前三"]' },
      { text: "第 4–10 条保持干净细线列表", on: "desktop", at: 'section[aria-label="其余热点"]' },
    ] },
    { slug: "story", name: "事件页", path: "/zh/story/8189ef7d-a409-429b-a0c9-787baf05034c", notes: [
      wheatHead("事件页保留最近一篇报道时刻的麦田天色"),
      { text: "综述走出卡片，像文章一样直接读", at: section("先了解这件事") },
    ] },
    { slug: "topics", name: "主题", path: "/zh/topics", notes: [
      plainHead("紧凑纯天光页首，去掉多余麦田横幅"),
      { text: "38 张卡片变成清单", at: section("公司与模型") },
    ] },
    { slug: "essays", name: "长文", path: "/zh/essays", notes: [
      plainHead("紧凑纯天光页首，让长文封面更快进入首屏"),
    ] },
    { slug: "frontier", name: "前沿", path: "/zh/frontier", notes: [
      plainHead("金色午后纯天光页首，四个关键指标直接立在天色上"),
      { text: "模型榜、价格、智能成本、文明四块去掉重边框大卡片，改为细线章节", at: 'main a[href="/zh/leaderboard"]' },
    ] },
    { slug: "board", name: "模型榜", path: "/zh/leaderboard", notes: [
      plainHead("金色纯天光页首，首屏更高露出榜单"),
      { text: "前三名与整张榜单去掉卡片外框，分数下方新增 0–100 等比细条", at: 'section[aria-labelledby="lb-board-title"]' },
    ] },
    { slug: "model", name: "模型详情", path: "/zh/leaderboard/gemini-4-carbon", notes: [
      plainHead("总分立在金色天空里，去掉多余麦田横幅"),
      { text: "18 张成绩卡变成一份清单", at: section("每一项成绩，都有来处。") },
    ] },
    { slug: "cost", name: "智能成本", path: "/zh/index/cost-of-intelligence", notes: [
      { text: "黑底大标题换成紧凑金色纯天光页首", before: "main h1", after: ".deck.is-plain" },
      { text: "曲线换成浅底上的深色线", at: "main svg[preserveAspectRatio=none] >> nth=0" },
    ] },
    { slug: "subscribe", name: "订阅", path: "/zh/subscribe", notes: [
      { text: "保留清晨麦田，一句话加输入框直给转化", at: "[data-subscribe-page-form]" },
      { text: "你会收到的那封信立在麦田前", at: 'section[aria-labelledby="sample-title"]' },
    ] },
    { slug: "chronicle", name: "加速史", path: "/zh/chronicle", notes: [
      { text: "从暗黑科幻驾驶舱重构为全站统一的日光报刊风格：纯天光页首 + 装裱 3:2 时代画框 + 纸面发丝线读数与刻度轴", before: "#observatory", after: "#observatory" },
      { text: "桌面与手机端统一直接向下展开文明读数、此刻附近、能力进度与时代画卷，去掉隐藏暗色抽屉与卡片框", after: "#chronicle-layer" },
    ] },
    { slug: "about", name: "关于", path: "/zh/about", notes: [
      plainHead("紧凑白天纯天光页首"),
    ] },
    { slug: "more", name: "更多", path: "/zh/more", notes: [
      plainHead("紧凑清晨纯天光页首"),
      { text: "六张卡片变成一份清单", at: "main div:has(> section:nth-of-type(5))" },
    ] },
    { slug: "agent", name: "Agent 接入", path: "/zh/agent", notes: [
      plainHead("紧凑清晨纯天光页首，接口文档更早露头"),
    ] },
    { slug: "changelog", name: "更新日志", path: "/zh/changelog", notes: [
      plainHead("紧凑白天纯天光页首"),
      { text: "每天一张卡变成连续的清单", at: 'xpath=(//h2[contains(normalize-space(),"2026 年 11 月 18 日")]/ancestor::section[1])[1]' },
    ] },
  ],
};
