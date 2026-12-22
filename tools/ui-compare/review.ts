// What the current interface change does, page by page: rewrite this file for each change (docs/ui-compare.md).
// Every note is one short sentence and points at the same thing on both sides.
import { providerName } from "@aihot/leaderboard/backend/registry";
import type { Note, Review } from "./types.ts";

const section = (heading: string) => `xpath=(//h2[normalize-space()="${heading}"]/ancestor::section[1])[1]`;
const art: Note = { text: "大图只留给首页和日报，这里换成干净的标题", at: "section.deck" };
const rail: Note = { text: "右栏的小卡片变成一列短节", on: "desktop", at: "main aside >> nth=0" };

export const REVIEW: Review = {
  title: "全站界面修整",
  figures: [
    { label: "对比度不达标的文字", before: "3,979 处", after: "0 处" },
    { label: "小于 12px 的文字", before: "1,342 处", after: "54 处" },
    { label: "字号种类", before: "53 种", after: "26 种" },
  ],
  figuresNote: "30 种页面实测。对比度按电脑和手机、深浅两种系统设置累计；剩下的 54 处里，48 处是图标里的首字母，其余是角标数字和行内代码。",
  files: { "/leaderboard-sources/": "modules/leaderboard/assets/leaderboard-sources", "/model-providers/": "modules/leaderboard/assets/model-providers" },
  respond: (url, body) => url.includes("/leaderboard")
    ? JSON.parse(JSON.stringify(body), (key, value) => key === "provider" && typeof value === "string" ? providerName(value) : value)
    : body,
  pages: [
    { slug: "home", name: "首页", path: "/zh", notes: [
      { text: "来源、时间、分数从半透明灰改成实色，看得清了", at: "article footer >> nth=1" },
      { text: "收藏按钮留在来源那一行，每条少一行空白", on: "phone", at: "article footer >> nth=2" },
    ] },
    { slug: "item", name: "新闻详情", path: "/zh/items/ug7c377zieasp5lnuzysa1c40", notes: [
      { text: "默认深色：不再从深色页眉突然跳到米白正文", at: 'main p:has-text("Baoyu 详细介绍了") >> nth=0' },
      { text: "表格、数据块、订阅框跟着统一成一套颜色", at: "main table >> nth=0" },
    ] },
    { slug: "hot", name: "热点榜", path: "/zh/hot", notes: [
      art,
      { text: "第 4–10 条去掉大外框，改成细线分隔的列表", on: "desktop", at: 'section[aria-label="其余热点"]' },
      { text: "「最新进展」不再露出被切掉的半行字", on: "phone", at: 'p:has-text("最新进展") >> nth=0' },
    ] },
    { slug: "story", name: "事件页", path: "/zh/story/8189ef7d-a409-429b-a0c9-787baf05034c", notes: [
      { text: "综述走出卡片，像文章一样直接读", at: section("先了解这件事") },
      rail,
      { text: "长标题按词断行", on: "phone", at: "section.deck h1" },
    ] },
    { slug: "daily", name: "日报", path: "/zh/daily", notes: [
      { text: "「Asia/Shanghai」写成「北京时间」", at: ".deck-kicker" },
      { text: "条目里的来源小字加深加大", at: "#today ol >> nth=0" },
    ] },
    { slug: "archive", name: "日报合订本", path: "/zh/daily/archive", notes: [
      { text: "默认深色，和日报、首页连成一套", at: "section.deck" },
      { text: "左侧目录去掉白色卡片", on: "desktop", at: "main aside >> nth=0" },
    ] },
    { slug: "topics", name: "主题", path: "/zh/topics", notes: [
      art,
      { text: "38 张卡片变成三列清单", on: "desktop", at: section("公司与模型") },
      { text: "清单去掉外框，焦点新闻从一行放宽到两行", on: "phone", at: section("公司与模型") },
    ] },
    { slug: "frontier", name: "前沿", path: "/zh/frontier", notes: [
      art,
      { text: "补上缺失的第 02 项：前沿的价格", at: 'xpath=(//*[contains(text(),"01 · 第一名")]/../..)[1]' },
    ] },
    { slug: "board", name: "模型榜", path: "/zh/leaderboard", notes: [
      art,
      { text: "公司名统一写法：google → Google", at: 'tr:has-text("Gemini 4 Carbon")' },
      { text: "没有的数据直接不写，不再是一串横杠", on: "phone", at: 'tr:has-text("Claude Opus 5.6")' },
    ] },
    { slug: "model", name: "模型详情", path: "/zh/leaderboard/gemini-4-carbon", notes: [
      { text: "默认深色，总分不再压在图片上看不清", at: "section.deck" },
      { text: "去掉中文标题上方的英文小标", before: 'text="CAPABILITY PROFILE"', after: 'h2:text-is("各有所长，看得更清楚。")' },
      { text: "18 张成绩卡变成一份清单", at: section("每一项成绩，都有来处。") },
    ] },
    { slug: "cost", name: "智能成本", path: "/zh/index/cost-of-intelligence", notes: [
      { text: "标题收到统一的最大一档", on: "desktop", at: "main h1" },
      { text: "四档购买力去掉卡片，数字自己说话", at: section("一美元能买多少思考") },
    ] },
    { slug: "wallpaper", name: "壁纸", path: "/zh/products/wallpaper", notes: [
      { text: "邮箱输入框有了边界，看得出能填", at: "main form" },
      { text: "往期图库去掉每张图外面的卡片", at: "main article >> nth=0" },
    ] },
    { slug: "subscribe", name: "订阅", path: "/zh/subscribe", notes: [
      { text: "表单和按钮不再被屏幕右边切掉", on: "phone", at: "[data-subscribe-page-form]" },
      { text: "说明小字加深", on: "desktop", at: "[data-subscribe-page-form] p >> nth=-1" },
    ] },
    { slug: "about", name: "关于", path: "/zh/about", notes: [
      art,
      { text: "版权说明去掉灰底框", at: 'main p:has-text("商务合作")' },
      { text: "去掉和页脚重复的一行链接", before: "main footer", after: "footer.site-footer" },
    ] },
    { slug: "more", name: "更多", path: "/zh/more", notes: [
      art,
      { text: "六张卡片变成一份清单，电脑上三列", at: "main div:has(> section:nth-of-type(5))" },
      { text: "底部重复的链接只留页脚一份", before: 'main a:text-is("隐私说明")', after: "footer.site-footer" },
    ] },
    { slug: "agent", name: "Agent 接入", path: "/zh/agent", notes: [
      art,
      { text: "三种接入方式排成一行，第三个不再单独掉下来", on: "desktop", at: "[role=tablist] >> nth=0" },
      rail,
      { text: "工具表去掉外框", on: "desktop", at: "main table >> nth=0" },
    ] },
    { slug: "feedback", name: "反馈", path: "/zh/feedback", notes: [
      art,
      { text: "表单去掉外层卡片，只留输入框本身", at: "main form" },
      rail,
    ] },
    { slug: "changelog", name: "更新日志", path: "/zh/changelog", notes: [
      art,
      { text: "每天一张卡变成连续的清单", at: 'xpath=(//h2[contains(normalize-space(),"2026 年 11 月 18 日")]/ancestor::section[1])[1]' },
      rail,
    ] },
  ],
};
