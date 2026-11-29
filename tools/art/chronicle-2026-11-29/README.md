# 加速史插画重绘 · 2026-11-29

[下一批十项对照 / Next ten comparisons](../chronicle-2026-11-29-round2/review.html) · [第二轮制作说明](../chronicle-2026-11-29-round2/README.md)。

[打开十二项新旧对照工作页 / Open the twelve-item comparison gallery](review.html)。页面可直接本地打开，不需要运行服务器或 JavaScript，手机按上下顺序对照原版与本批重绘。

本批包括两个时代与十个里程碑。每项提供旧 1600 图、新 800 增强预览、完整 4K、原始 PNG 和独立提示词。选图理由直接写在各项下方。页面使用实际文件路径，不嵌入大图或副本。

| 纪元或事件 | 新素材键 | 题材参考 |
|---|---|---|
| Transformer | `transformer-attention-v2` | [论文](https://arxiv.org/abs/1706.03762) |
| 少样本学习 | `few-shot-learning-v2` | [GPT-3 论文](https://arxiv.org/abs/2005.14165) |
| 伽利略观天 | `sidereus-nuncius-v2` | [《星际信使》1610 年原书](https://www.loc.gov/resource/rbc.2010gen67904/) |
| TCP/IP 切换 | `tcp-ip-v2` | [ARPANET 切换计划 RFC 801](https://www.rfc-editor.org/rfc/rfc801.html) |
| App Store 开张 | `app-store-v2` | [苹果十周年回顾](https://www.apple.com/newsroom/2018/07/app-store-turns-10/) |
| ResNet | `resnet-v2` | [残差学习论文](https://arxiv.org/abs/1512.03385) |
| 检索增强生成 | `rag-v2` | [RAG 论文](https://arxiv.org/abs/2005.11401) |
| Gemini | `gemini-v2` | [多模态模型技术报告](https://arxiv.org/abs/2312.11805) |
| DeepSeek-R1 | `deepseek-r1-v2` | [模型发布仓库](https://github.com/deepseek-ai/DeepSeek-R1) |
| Claude 4 | `claude-4-v2` | [Anthropic 发布说明](https://www.anthropic.com/news/claude-4) |
| IMO 金牌水平 | `imo-gold-v2` | [DeepMind 竞赛结果](https://deepmind.google/discover/blog/advanced-version-of-gemini-with-deep-think-officially-achieves-gold-medal-standard-at-the-international-mathematical-olympiad/) |
| Astra 数学里程碑 | `openai-astra-math-v2` | [当前时间轴条目](https://e-acc.ai/zh/chronicle?t=2026.5808) |

原始 PNG 在 [plates/](plates/)，每张图的生成提示词在 [prompts/](prompts/)。每幅原画为 1536 × 1024，使用 Real-ESRGAN x4plus 增强后导出 3840 × 2560 WebP，再生成 800 和 1600 像素宽的增强版。每张深度图都从新画面重新估计。校验和见[加速史高清素材清单](../chronicle-upscale-2026-10-27/manifest.json)。

工作页直接读取网站中的旧版 1600 像素插图和新版增强图。已经打开的旧版时间轴仍会按需请求旧地址，故保留这些公开文件。新时间轴的数据使用表中的新版素材键。

Gemini 和 Claude 4 采用纪实风格的原创场景。数学插画中的几何图形、笔记和批改痕迹用来表现读题与核验过程。

工作页中的“桌面实拍”和“手机实拍”链接来自本次生产构建的本地浏览器验收。伽利略和 RAG 各有一张中文桌面 Chromium 截图与一张英文 iPhone WebKit 截图，见 [screenshots/](screenshots/)。

此前批次见 [2026-11-28 工作页](../chronicle-2026-11-28/review.html)与[说明](../chronicle-2026-11-28/README.md)。
