# 每日视觉风格

[查看六种代表风格的静态对照图](selected-styles.jpg)，或[在浏览器中打开风格工作页](review.html)。可切换 40 组风格，查看 Essays 横幅的桌面和手机示例，以及用正式日报模板渲染的示例邮件。[选图与配色](../../../site/daily-art.ts)同时供 Web 和邮件使用。

首页、Essays、前沿、产品等公共栏目和分类横幅按 `REPORT_TIME_ZONE` 的日期轮换，默认是 Asia/Shanghai。同一天的中英文页面共用原画。日报邮件按刊期取同组的 JPEG、纸色、字色和强调色。从旧邮件打开对应日报详情时，头图也按该刊期显示。图片地址含风格名，历史邮件可继续加载发行时的画面。2026-11-29 起，每个完整的 40 天周期打乱一次顺序，组内每种风格出现一次，相邻两天使用不同风格。

## 素材与导出

[originals/](originals/) 保存逐幅生成的三比一全景 PNG，[prompts/](prompts/) 保存各自的原始提示词。网站使用 800 和 1600 像素宽的 WebP。邮件 JPEG 为 1200 × 560，在 600 像素宽的信纸中显示。横向裁切采用每组的 `focus` 取景值，左上角沿用站点标识。线上网站与邮件沿用同域名的图片地址，入口 Worker 从 R2 的 `daily-editions/` 读取静态图。原始 PNG 存在私有的 `daily-art-sources/`，工作页使用仓库内的副本。

在仓库安装依赖后用 Node 24 运行这些命令。

```sh
node tools/art/daily-editions/export.ts
node tools/art/daily-editions/build-review.ts
```

## 扩充下一轮

将新图和提示词以相同的标识加入对应目录，在风格表末尾追加配色与取景位置，并向 `DAILY_ART_ROTATIONS` 追加生效日期和新的总组数。保留既有风格的顺序和已经发行的文件名、图片与配色。这样过去刊期仍会选择最初的样式。需要为旧主题出新版时使用新标识。扩充时可用 `node tools/art/daily-editions/export.ts <新风格 ID> ...` 单独导出新增组。更新工作页后，在浏览器里核对手机取景、邮件标识和正文可读性。
