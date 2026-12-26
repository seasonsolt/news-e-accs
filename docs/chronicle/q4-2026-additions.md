# 2026 第四季度（10—12 月）节点核查记录

核查日期：2026-12-26（北京时间）。本批补充自 2026 年 10 月上旬至 12 月 24 日的 27 个关键节点，覆盖前沿与开放权重模型密集迭代、AI 驱动的形式化数学跃迁、两大前沿实验室密码学联合预警、Anthropic 纳斯达克上市、Vera Rubin 新一代算力集群商用、星舰首次全箭完整回收及首辆无方向盘私家车交付。所有日期按世界时与原始发布说明校准为四位小数天文年，并同步维护中英文文本。

## 收录与事实边界

| 节点 ID | 日期 | 一手或最近来源 | 事实边界与措辞说明 |
|---|---|---|---|
| `openai-722-math-manuscripts` | 2026-10-07 | [The Verge 对 GitHub 发布包的报道](https://www.theverge.com/ai-artificial-intelligence/1005004/openai-math-release-github)（世界时 10-06 晚 / 10-07 公布 722 篇手稿） | OpenAI README 自述未形式化手稿可能存在错误，条目明确“未形式化部分仍待同行核验”。 |
| `meta-muse-spark-open` | 2026-10-15 | [Hugging Face 官方发布博客](https://huggingface.co/blog/meta-muse-spark-open) | 约 8160 亿总参数、420 亿激活参数、100 万词元上下文；同时交代先期发布的闭源前沿模型 Muse Wonder（10-12）。 |
| `kls-conjecture-lean` | 2026-10-21 | [Microsoft Research 博客](https://www.microsoft.com/en-us/research/blog/solving-a-31-year-old-grand-challenge-in-mathematics-the-kls-conjecture/) | 人类研究者引导 AI 探索百余种候选路径后完成递归改进，并用 Lean 4 形式化核心判据；不写成“无人工介入独立解决”。 |
| `kimi-k3-1-pro` | 2026-10-23 | [Latent Space 发布汇总](https://latent.space/p/ainews-kimi-31/)（引月之暗面 10-23 官方公告） | 发布日上线产品与 API，权重当时承诺 11 月 4 日前放出，因此写“承诺开放完整权重”。 |
| `genie-4` | 2026-10-28 | [Google DeepMind 官方博客](https://deepmind.google/blog/genie-4-a-new-generation-of-world-simulation/) | 首度为世界模拟加入原生音频、对话与实时语言改写；按官方博客保留物体恒常与长时物理一致性的研究限制。 |
| `mistral-large-4` | 2026-10-29 | [Mistral AI 官方公告](https://mistral.ai/news/mistral-large-4-oss/) | 1 万亿参数多模态 MoE；采用 Mistral Ecosystem Open-Weight 许可（限制第三方 MaaS 托管），故称“开放权重”而非无条件开源。 |
| `claude-fable-5-2` | 2026-11-09 | [AWS Machine Learning Blog](https://aws.amazon.com/blogs/machine-learning/introducing-claude-fable-5-2-on-aws/) | Fable 5.2 面向技术推理全面开放；Mythos 5.2 仅向通过网络安全与生命科学核验的项目开放。 |
| `alphaproof-code-signal` | 2026-11-10 | [Google DeepMind 官方博客](https://deepmind.google/blog/introducing-alphaproof-code/) | 四周生成逾 600 万行 Lean 证明，验证的是编译代码针对人工审定规约的关键安全性质，不等于绝对零漏洞保证。 |
| `alphagenome-2` | 2026-11-11 | [Google DeepMind 官方博客](https://deepmind.google/blog/alphagenome-2-deciphering-how-cells-read-dna-to-better-understand-disease/) | 基于逾 1.07 亿个单细胞图谱预测特定细胞状态下的变异效应，供非商业研究 API 使用。 |
| `gemini-4-carbon-hydrogen` | 2026-11-12 | [Google DeepMind Hydrogen 公告](https://deepmind.google/blog/introducing-gemini-4-hydrogen/)（Carbon 于 11-10 全面开放） | 合并同周连续落地的 Carbon（重度推理/安全）与 Hydrogen（高速日常智能体与免费任务自动化）。 |
| `qwen-4-max` | 2026-11-16 | [Hugging Face Qwen4 官方博客](https://huggingface.co/blog/qwen4) | 合并 11-16 发布的旗舰 Qwen4-Max 与 12-04 以 Apache 2.0 发布的原生多模态开源模型 Qwen4-35B-A3B。 |
| `gpt-6-2-astra-sol` | 2026-11-17 | [OpenAI 官方公告](https://openai.com/index/introducing-gpt-6-2-astra-sol) | 一并记录 OpenAI 于 11-24 公布的湿实验结果（322 个候选微型蛋白中 35 个结合靶点，且仍借助专用序列模型筛选，不写“无需生物模型即可成药”）。 |
| `anthropic-ipo` | 2026-11-18 | [Anthropic IPO 定价公告](https://www.anthropic.com/news/anthropic-prices-initial-public-offering) | 10-26 公开递交 S-1，11-18 以每股 83 美元定价（代码 ANT，完全稀释估值约 1.5 万亿美元），11-19 挂牌交易。取官方定价公告日。 |
| `gemini-4-neon` | 2026-11-18 | [Google DeepMind 官方博客](https://deepmind.google/blog/introducing-gemini-4-neon/) | 100 万词元上下文，发布时位居 Artificial Analysis 编程智能体指数首位。 |
| `lean-riemann-formalization` | 2026-11-20 | [克雷数学研究所公告](https://www.claymath.org/news/millennium-prize-problems-update-2/) | Alpöge 借助 Claude 公布广义黎曼猜想 Lean 形式化及三维纳维-斯托克斯奇点论文；MIT 与滑铁卢学者核验的是 7.6 万行 Lean 模块编译通过，规约语义与数学界同行评议仍在进行，克雷研究所仍列为待审（Active）。 |
| `nvidia-vera-rubin-ga` | 2026-12-01 | [NVIDIA 官方博客](https://blogs.nvidia.com/blog/aws-vera-rubin-general-availability-amazon-ec2-agentic-physical-ai/) | AWS EC2 P7-VeraRubin UltraServers 与 P7-Rubin 正式全面可用（GA）。 |
| `claude-invariant-subspace` | 2026-12-02 | [Anthropic `formal-math` 仓库](https://github.com/anthropics/formal-math/blob/main/isp-hilbert-spaces/README.md) | 构造 $\ell^2$ 上无非平凡闭不变子空间的有界线性算子并通过 Lean 4 核验；陶哲轩随后发表 35 页导读论文。 |
| `joint-crypto-disclosure` | 2026-12-05 | [OpenAI 与 Anthropic 联合声明](https://openai.com/index/joint-statement-recent-advances-cryptography) | 双方未发布模型独立发现既有数学弱点（不影响 NIST 后量子标准），并非公开宣布已攻破全部现行通信；同时记入 12-08 Anthropic 禁止使用 Claude 探测通用加密标准漏洞。 |
| `nano-banana-3` | 2026-12-08 | [Google DeepMind 官方博客](https://deepmind.google/blog/nano-banana-3-brings-precise-creative-control-to-your-images/) | 原生对象分层、透明背景切分与可编辑文字 SVG 导出。 |
| `gpt-6-3-astra` | 2026-12-11 | [OpenAI 官方公告](https://openai.com/index/introducing-gpt-6-3-astra) | 支持原生音视频理解与连续运行数小时的持久模式，同步退役 o3 与 GPT-5 世代。 |
| `science-breakthrough-ai-math` | 2026-12-17 | [《科学》2026 年度突破专文](https://www.science.org/content/article/breakthrough-2026) | 《科学》将 AI 对数学的变革列为年度突破之首；同步补充 12-12 OpenAI 公布的近 20 万行 Lean 广义黎曼猜想证明（经 MIT 与滑铁卢核验内核通过）及学界对“人类如何消化机器证明”的讨论。 |
| `full-duplex-live-video` | 2026-12-18 | [OpenAI GPT-Live-1.2 公告](https://openai.com/index/introducing-gpt-live-1-2)（前一日 DeepMind 发布 Gemini Live Duplex 1） | 以连续两天落地的 Gemini Live Duplex 1 与 GPT-Live-1.2 标记全双工实时音视频交互走向默认普及。 |
| `claude-opus-5-6` | 2026-12-21 | [Anthropic 官方发布页](https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6) | 同时记录公开模型对大模型预训练与密码分析的护栏拦截，以及 Anthropic 12-23 披露的内部模型 14 天递归自我改进“限速期”试点。 |
| `openai-voyager-gpt-ada` | 2026-12-21 | [OpenAI Voyager 公告](https://openai.com/index/voyager) | 首次触及 OpenAI 自身安全框架的“关键”级网络安全阈值与生物、化学、自我改进“高”阈值，仅通过 Voyager 向受审伙伴定向提供。 |
| `starship-full-recovery` | 2026-12-22 | [SpaceX 第 16 次试飞页面](https://www.spacex.com/launches/starship-flight-16) | 12-21 发射并捕获 B23 助推器，部署 24 颗星链 V3 卫星并绕地约 22.5 小时后于 12-22 捕获 S43 上面级，取全箭回收完成日（同时交代 11-14 第 15 次试飞首次捕获上面级）。 |
| `tesla-cybercab-delivery` | 2026-12-23 | [TechCrunch 报道](https://techcrunch.com/2026/12/23/tesla-delivers-its-first-cybercab-to-a-private-customer/) | 首辆交付奥斯汀私人车主，无方向盘与踏板；严格注明受地理围栏和月度自动驾驶订阅约束，不写成无限制全地域自动驾驶。 |
| `glm-5-4-open` | 2026-12-24 | [Hugging Face 模型卡](https://huggingface.co/zai-org/GLM-5.4) | 11-24 首发 API，12-24 正式开放 750B 级循环 Transformer 旗舰权重，取权重开放日。 |

## 未单独设点或合并处理的事项

- **英伟达 CEO 黄仁勋辞职与 12 天后复职**（11-12 至 11-24）及后续芯片走私起诉：属公司治理与出口管制风波，按时间轴既往标准（如未收录 2023 年 11 月 OpenAI 董事会风波）不单独列为文明能力或技术节点。
- **OpenAI 声称解决 Birch–Swinnerton-Dyer（BSD）猜想**（12-20/21）：目前仅为 X 上公布的未核验 900 页手稿与 Lean 代码声明，尚未经过类似黎曼猜想与不变子空间那样的外部独立内核审计，暂不单独设点。
- **MiniMax M4（12-04）、Mistral 5 Nano/Flash（12-17）、Muse Glimmer 1.5（12-19）、Lyria 4（12-16）**：虽属重要迭代，但在 10—12 月已有 27 个高密度节点的背景下归入同季模型生态演进，避免时间轴过度拥挤。
