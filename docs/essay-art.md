# 长文配图规范

适用于新增长文和重绘。先确定每个图位要回答的问题，再选择图种。只换图时保留两版正文、标题、导语和图注，更新图片引用和与新画面相符的替代文字。

| 图种 | 交付物 | 中英文处理 |
| --- | --- | --- |
| 封面 | 16:9 无字插画，超分增强后 3840 × 2160，Git 稿件用 WebP。分享卡片另存轻量 JPG | 共用原画，分别写 alt |
| 氛围插画 `illustration` | 无字静态图，适合满幅叙事。需要全屏细节时走同一 4K 流程 | 共用图，分别写 alt |
| 流程、反馈环、架构演进 `flow` | 每种语言各一份动态 SVG 和内容完整的静态 SVG | 分别排版图内文字、图注与 alt |
| 比例、趋势、对照等统计图 `chart` | 每种语言各一份静态 SVG，不配置 motion | 同一数据源和量纲，分别本地化标注 |

带图表的文章使用 Git 稿件。参考 [Second Loop](../site/essays/the-second-loop/essay.json) 和 [FDE](../site/essays/the-fde-detour/essay.json)。后台写作台只接收中英文共用的位图，适合无字配图。搜图、画图可供选题或初稿使用，首发前将增强成品上传为封面。后台按 JPEG 存储，网页封面保留 4K，分享卡另行缩小。不把图片生成、超分或翻译放在读者请求中。

## 封面与氛围图的视觉基准

优先参考科学期刊的概念摄影和工业设计静物。封面给标题留暗部，正文插画可以铺满画幅。每篇从论点选主体，不复用同一套装饰。下面四张分享卡可作为构图、光线与材质参考。

| 主题 | 画面关系 |
| --- | --- |
| [双环](../apps/web/public/media/essays/the-second-loop/card-matte.jpg) | 两环共轴，表达执行和反馈 |
| [斜拉桥](../apps/web/public/media/essays/the-fde-detour/card-matte.jpg) | 桥索与桥面共同承力，表达平台支撑 |
| [铜制龙虾](../apps/web/public/media/essays/autumn-comes-for-openclaw/card-matte.jpg) | 封面的退潮与正文的春潮形成对照 |
| [纸雕](../apps/web/public/media/essays/when-intelligence-stops-speaking-human/card-matte.jpg) | 平面书页展开成立体曲面，表达语言和思维的维度差异 |

## 封面制作

1. 用一个清楚的结构关系表达文章的核心问题。例如《Second Loop》用共轴双环区分执行和反馈。科技感来自结构、材质与比例。优先使用低饱和石墨灰、蓝灰、哑光表面与柔和侧光，黄铜只作局部点缀。避免堆叠齿轮、发光轨迹、戏剧性天际线和高反差描边。主体放在右侧约三分之一处，左侧 40%–45% 保持暗、静，给网页标题留空间。不要把中英文标题、数字或水印画进图里。
2. 从未压缩的原图开始，先确定 16:9 构图。使用 Real-ESRGAN x4plus 做四倍超分。将原图和超分图分别缩放到 3840 × 2160，按原图 75%、超分图 25% 混合，再用 cwebp 以质量 90 编码。这个比例是起点，仍需逐图检查。保留原图供复做。避免将列表缩略图、分享卡或截图直接拉伸到 4K。
3. 本地工具需要 Node 24、cwebp、Real-ESRGAN 可执行文件和旁边的 `models/realesrgan-x4plus.bin`、`.param`。以下命令写入一个新文件。替换已发布的图请换文件名并同步更新元数据，以免命中旧缓存。

```bash
slug=my-essay
dir="apps/web/public/media/essays/$slug"
mkdir -p "$dir"
node tools/art/essay-cover.ts /path/to/original.png "$dir/cover-4k.webp" /path/to/realesrgan-ncnn-vulkan
```

4. 在 100% 比例对照原图和成品的同一区域，检查轮廓白边、重复刻线、金属高光和暗部颗粒。发现伪细节时回到原图减少增强，不再叠加锐化。桌面检查中英文标题叠加。960 像素及以下，封面按原比例完整显示，标题和导语排在图下。用 320、390、430 和 768 像素宽度复查长标题换行和列表缩略图，另查分享卡。核对图源授权及署名。增强模型无法补足缺失的事实细节。

## 图表制作

使用可编辑 SVG，默认 2400 × 1350、`viewBox="0 0 1200 675"`。参考[静态图](../apps/web/public/media/essays/the-second-loop/figure-2.zh.svg)与[双环动图](../apps/web/public/media/essays/the-second-loop/figure-1.motion.zh.svg)。深蓝底、象牙白文字、金色与浅蓝强调。让正文里的一个问题成为图的标题，删去无关装饰。

- 先完成静态图，再在副本里用 CSS 动画表现真实方向或步骤。只移动箭头、轨迹、节点高亮。双环可用内环 12 秒、外环 24 秒，控制面保持静止。静止时也要能看懂顺序。使用独立 SVG，不嵌脚本、外部资源或 GIF。
- 混合图归为 `flow`，只动流程部分。数字、文字、坐标、刻度、条长、扇区和统计面板保持静止。核对原始分母、日期、单位、舍入和数据出处。例如“有返修的需求占总消耗”包含首次执行，不能标成“返修成本占比”。
- 中文页用简体中文，可保留必要术语。英文页重排长标签，核对万、百万、百分比与百分点。不要将整张中文图缩小后塞入英文。两版的图意、数据和箭头方向必须一致。替代文字要说清关键关系或数值，不能只写“见下图”。

## 接入和验收

中英文 Markdown 在对应段落各用同一个独立图位，例如 `[[figure-1]]`。图片放在 `apps/web/public/media/essays/<slug>/`。在 `site/essays/<slug>/essay.json` 中按下例配置，示例仅展示配图字段。无字插画的 `file` 为共享文件名，图表则用语言映射。

```json
{
  "cover": {
    "file": "cover-4k.webp", "card": "card.jpg", "width": 3840, "height": 2160,
    "alt": {"zh": "工程师仰望黄铜双环中的恒星。", "en": "An engineer looks up at a star inside brass rings."}
  },
  "figures": {
    "figure-1": {
      "kind": "flow", "width": 2400, "height": 1350,
      "file": {"zh": "figure-1.zh.svg", "en": "figure-1.en.svg"},
      "motion": {"zh": "figure-1.motion.zh.svg", "en": "figure-1.motion.en.svg"},
      "alt": {"zh": "内环执行任务，外环改进规则。", "en": "The inner loop executes tasks. The outer loop revises the rules."}
    },
    "figure-2": {
      "kind": "chart", "width": 2400, "height": 1350,
      "file": {"zh": "figure-2.zh.svg", "en": "figure-2.en.svg"},
      "alt": {"zh": "有返修的需求占总消耗的 81.7%。", "en": "Issues with rework accounted for 81.7% of total spend."}
    }
  }
}
```

运行 `node --test modules/essays/tests/essay-art.standalone.test.ts`。该检查也包含在 `npm test` 中，逐篇核对封面实际尺寸、图位、文件、语言、动静版本和替代文字。它无法证明超分来源、翻译质量和图表数据正确，仍需人工核对。

上线前后打开 `/essays/<slug>` 和 `/zh/essays/<slug>`，各看桌面及手机宽度。普通模式检查流程图播放、统计图静止，开启系统“减少动态效果”后检查 `img.currentSrc` 切回同语言静态图。检查封面 `naturalWidth` 为 3840，标题不挡主体，文字不越界，无错图、空白或断链。按 [发布说明](../deploy/README.md) 操作。
