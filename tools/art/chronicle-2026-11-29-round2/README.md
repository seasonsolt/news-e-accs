# 加速史插画更新 · 2026-11-29 第二轮

[打开十项双语新旧对照 / Open ten bilingual comparisons](review.html)。两个纪元与八个事件包含八张新绘和两张复用原画。工作页可直接本地打开，手机按上下顺序显示原版与新版，每项附4K、PNG、题材提示、来源和中英文时间轴链接。

全部旧公开图片和URL保留，供已打开的时间轴与缓存页面继续读取。当前数据使用新的 `-v2` 素材键。

| 类型 | 原素材键 | 新素材键 | 原画处理 | 题材依据 |
|---|---|---|---|---|
| epochs | `personal-computer` | `personal-computer-v2` | 复用 | [Apple II 馆藏](https://www.computerhistory.org/revolution/personal-computers/17/300/1047) |
| epochs | `kardashev-i-speculative` | `kardashev-i-speculative-v2` | 新绘 | [NASA 文明能量尺度](https://www.nasa.gov/wp-content/uploads/2023/03/sp-4802.pdf) |
| moments | `magnetic-compass` | `magnetic-compass-v2` | 新绘 | [《梦溪笔谈》卷二十四原文](https://zh.wikisource.org/zh-hant/夢溪筆談_(四部叢刊本)/卷二十四) |
| moments | `integrated-circuit` | `integrated-circuit-v2` | 新绘 | [TI 发明回顾](https://www.ti.com/en-us/about-ti/behind-chip/articles/from-idea-to-invention-the-origin-story-of-the-tiny-chip-that-changed-the-world) |
| moments | `wifi-80211b` | `wifi-80211b-v2` | 新绘 | [IEEE 802.11b-1999 标准](https://standards.ieee.org/ieee/802.11b/1166/) |
| moments | `when-ai-builds-itself` | `when-ai-builds-itself-v2` | 复用 | [Anthropic 原文](https://www.anthropic.com/institute/recursive-self-improvement) |
| moments | `instructgpt-paper` | `instructgpt-paper-v2` | 新绘 | [InstructGPT 论文](https://arxiv.org/abs/2203.02155) |
| moments | `deepseek-v3` | `deepseek-v3-v2` | 新绘 | [DeepSeek-V3 官方仓库](https://github.com/deepseek-ai/DeepSeek-V3) |
| moments | `react` | `react-v2` | 新绘 | [ReAct 论文](https://arxiv.org/abs/2210.03629) |
| moments | `qwen-3-8-27b` | `qwen-3-8-27b-v2` | 新绘 | [Qwen 官方模型卡](https://huggingface.co/Qwen/Qwen3.8-27B) |

## 两项复用

`personal-computer-v2` 沿用同卷 Apple II 原画。原文件为 `/Users/Thin/Desktop/eacc-art/moments/apple-ii.png`，SHA-256 为 `a9343cac5022191add23c0ac423d18f44f71c03a48bfb8e1e516d52778f295dd`。题材提示来自 [docs/art-prompts.md](../../../docs/art-prompts.md) 第178行的 `apple-ii` 条目。本批保存了 [PNG副本](plates/personal-computer-v2.png)和[题材提示](prompts/personal-computer-v2.txt)。

`when-ai-builds-itself-v2` 沿用主工作区年度回顾的 `tools/art/chronicle-year-review-2026/moments/ai-research-feedback.png` 及同前缀 `.prompt.txt`。原文件位于 `/Users/Thin/Source/git/seasonsolt/news-e-accs/`，SHA-256 为 `80d0b542c2a6ee7b9ad8843c30806bc37b61e6d1f9fd6aad641d31c6600c6552`。[本批PNG](plates/when-ai-builds-itself-v2.png)与原文件逐字节一致。

## 画面变化

- I型文明从轨道环改为地表采集、储能与输配电，仍标为推测情景。能源网络构图另参照 [IEA电网报告](https://www.iea.org/reports/electricity-grids-and-secure-energy-transitions/executive-summary)。
- 指南针以细丝、蜡点、悬针与磁石表现案头观察。集成电路以锗条、玻璃载片和细线表现微小原型。
- Wi-Fi让同期笔记本与独立碟形基站同框。设备形制另参照 [Apple同期iBook说明](https://www.apple.com/newsroom/2000/01/25PC-Data-Ranks-iBook-Number-One-Portable-in-U-S/)。
- AI参与研究保留人类核验者与未闭合铜环。InstructGPT呈现同题回答比较、偏好选择与示范答案。
- DeepSeek-V3用八个模块、两条亮起路径表现稀疏路由。图中数量是示意，不代表模型规格。
- ReAct最终稿为居中蓝色空柜、上层红杯和改道箭头。Qwen最终稿为桌边小车、对应的连续影片画格与本地小电脑。

The gallery describes each change in English beside the Chinese text. The Type I scene remains speculative, and the DeepSeek-V3 module counts are illustrative.

## 文件与实拍

八张新画和年度回顾原稿均从 1536 × 1024 PNG 经 Real-ESRGAN `realesrgan-x4plus` 放大四倍，再导出 3840 × 2560 WebP。Apple II 复用了上一版同一模型增强的 4K、预览与深度图，六个公开文件与原版逐字节一致。

原画在 [plates/](plates/)，完整提示词在 [prompts/](prompts/)。网站图位于 `apps/web/public/media/art/{epochs,moments}/<new-key>-{800,1600,hd-800,hd-1600,3840,depth}.webp`。完整4K为3840×2560，预览为800/1600像素宽。来源和输出SHA见[高清素材清单](../chronicle-upscale-2026-10-27/manifest.json)。

指南针和Wi-Fi的中文桌面Chromium、英文手机WebKit实拍保存在 `screenshots/{magnetic-compass,wifi-80211b}-{chromium-zh,webkit-en}.webp`，对照页提供对应链接。

[集成电路的中文iPhone WebKit实拍](screenshots/integrated-circuit-webkit-zh.webp)使用最终4K构图。窄锗条与金线已移到明亮的中央上方，位于日期读数之上。

上一批有[十二项对照](../chronicle-2026-11-29/review.html)与[制作说明](../chronicle-2026-11-29/README.md)。
