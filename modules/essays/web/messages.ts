/** The essays' interface copy: Chinese keys, as the pages are written, with their English. */
export const ENGLISH: Readonly<Record<string, string>> = {
  "长文": "Essays",
  "长文与笔者来稿": "Essays & Dispatches",
  "主线长文": "Core essays",
  "笔者来稿": "Contributed",
  "{0} 的署名长文": "Essays by {0}",
  "{0} 的署名长文：根据作者笔记由 AI 起草，作者修改并审定。": "Signed essays & contributed dispatches on e/acc: drafted with AI from the author's notes, edited and approved by the author.",
  "收录 e/acc 主线长文，以及一线实践者的署名来稿与行业观察，中英两版同时发布。": "Core e/acc essays on intelligence and acceleration alongside signed contributed dispatches from builders, published in English and Chinese.",
  "主线长文阐述本站视角，笔者来稿仅代表作者本人观点。": "Core essays argue the site's founding view; contributed dispatches reflect the writer's own perspective.",
  "还没有发布的长文。": "No essays published yet.",
  "第一篇发布后会出现在这里；可以先订阅 RSS。": "The first one will appear here. You can subscribe to the RSS feed now.",
  "RSS 订阅": "RSS feed",
  "根据作者笔记由 AI 起草，作者修改并审定。": "Drafted with AI from the author's notes; edited and approved by the author.",
  "笔者来稿，仅代表作者本人观点；根据笔者笔记由 AI 协助整理，笔者本人修改并审定。": "Contributed dispatch reflecting the author's own views; drafted with AI from the author's notes, edited and approved by the author.",
  "本文由 {0} 供稿，代表笔者个人工程实践与观察视角，不代表 e/acc 门户立场。": "Contributed by {0}. Views reflect the author's own engineering practice and perspective, not an editorial position of e/acc.",
  "essays.byline": "By",
  "essays.contributedBy": "Contributed by",
  "更新于 {0}": "Updated {0}",
  "图片来源：": "Image: ",
  "全部长文": "All essays",
  "系列": "Series",
  "第 {0} 篇 · 持续更新中": "Part {0} · Ongoing series",
  "共 {0} 篇": "{0} essays",
  "当前篇": "Current",
  "上一篇": "Previous",
  "下一篇": "Next",
  "这个系列还没有已发布的长文。": "No published essays in this series yet.",
  "这个栏目还没有已发布的文章。": "No published pieces in this section yet.",
  "这篇长文已撤下": "This essay was withdrawn",
  "作者撤下了这篇文章，它不再公开。": "The author has taken this essay down. It is no longer public.",
};

/** Keys that would read the same as another page's copy carry the module's prefix. */
export const CHINESE: Readonly<Record<string, string>> = {
  "essays.byline": "作者",
  "essays.contributedBy": "来稿作者",
};
