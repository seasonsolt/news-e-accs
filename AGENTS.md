# 给 Agent 的说明

这是一个行业热点网站的框架：采集信源、用模型筛选和写作、归组事件、出日报周报月报，并通过网站、RSS、公开 API、Agent Markdown 和 MCP 对外提供。默认配置是一个 AI 行业的示例站。先读 README，再按任务读 `docs/` 里对应的文档。

## 长文配图

新增长文或更换配图时先读 [长文配图规范](docs/essay-art.md)。封面和氛围图采用克制的科学期刊与工业摄影风格，单一主体、哑光材质、低饱和色与柔和侧光，避免装饰性齿轮、强光晕和过度锐化。封面用 `tools/art/essay-cover.ts` 输出 3840 × 2160，原图与超分图按 75% 和 25% 混合。流程图用双语动态 SVG，提供同语言静态版供减少动效时使用。统计图用双语静态 SVG，混合图只动流程部分。中英文分别排版、核对数字、替代文字和移动端显示。带图表的文章走 `site/essays/<slug>/`，提交前跑 `node --test modules/essays/tests/essay-art.standalone.test.ts`。

## 界面改动

凡是读者看得见的界面改动，请人审阅前先按 [界面改动对照](docs/ui-compare.md) 更新改版前后对照页：在 `tools/ui-compare/review.ts` 写明受影响的每个页面和每处改动，跑 `npm run ui:compare`，没有 `✗` 并且自己逐页看过再交。只用这一套工具，不另写一次性的对照页。

## 最常见的任务：改成另一个行业

按 `docs/customize.md` 的顺序做。这个站自己的东西在 `site/`：站名文案（`site.ts`）、每一步的模型（`models.ts`）、品牌与 Logo（`brand/`）、条款页（`pages/`）、发布在网站根目录的固定文件（`public/`，替换占位符后发布）、更新日志（`changelog.json`）。行业知识在 `industry/`：分类标签（`taxonomy.ts`）、主题（`topics.json`）、示范信源（`sources.json`）、提示词（`prompts/`）、门槛（`selection.ts`）。通常不需要改 `apps/` 和 `packages/`；框架里没有、只有这个站要的功能，做成模块放进 `modules/`（`docs/architecture.md` 的“模块”）。

这些事要问使用者本人，不要替他决定：站名；要盯哪些信源；什么消息重要、什么是噪声；分类怎么分；条款和隐私说明的内容（`site/pages/` 是模板，上线前需要他本人确认）。

改评分标准时保留原有结构（内容类型、五个维度加权、噪声压制、安全边界），替换的是“什么算重要”“什么算噪声”的例子。门槛要用使用者标注的样本重新校准（`docs/selection.md`），不要凭感觉改数字。

## 运行与检查

- Node.js 24 直接运行 TypeScript，后端没有构建步骤。npm workspaces：`apps/*`、`packages/*`、`industry`、`site`、`modules/*`。
- 本机运行和 Docker 见 `docs/deploy.md`。
- 改完至少跑：
  ```bash
  npm run typecheck
  DATABASE_URL=postgres://127.0.0.1:5432/<名字>_test npm test   # 名字必须以 _test 或 _ci 结尾；没有会自动建好并迁移，账号要能建库
  npm run build -w @aihot/web && npm run test:web
  node scripts/smoke.ts --base http://localhost:3000             # 站点跑起来以后
  ```
- 我们自己的生产站（e-acc.ai）只用 `deploy/update.sh` 发布和回滚，见 `deploy/README.md`；不要在服务器上手动拉代码、构建或改 systemd 文件。入口 Worker 在 `deploy/edge/`，发布方法也在 `deploy/README.md`。
- 发布验证优先放到远程 Linux 机器上跑：`VERIFY_RUNNER=<维护者本机的验证命令> deploy/update.sh`，提交前预检也用同一个命令。远程机器连不上时才退回本机 Docker。机器的名字和地址不写进仓库。
- 模型活跑在另一台机器上（服务器 `WORKER_ROLE=core`）时，发布和回滚都加 `MODELS_UPDATE=<维护者本机换 models worker 的命令>`，让两台跑同一个版本；不设时脚本会拒绝发布。
- `tests/` 里部分测试用的是示例行业的分类、标签和公司，改了 `industry/taxonomy.ts` 后把这些例子换成新行业的对应项。

## 要守住的规则

- 前端（`apps/web`）只通过 HTTP 读 `apps/api`，数据库、模型调用和密钥只在后端。
- 所有公开出口都从 `packages/backend/src/publication/` 这一个读取层读，新增公开出口也一样。
- 读者打开页面不触发模型调用；模型只在 worker 的任务里调用。
- 付费请求都经过回执（`providers/receipts.ts`）和预算熔断，不要绕开。
- 安全阀只有设成 `true` 才打开。开发时保持关闭：`COLLECT_ENABLED`、`MODEL_CALLS_ENABLED`、`FEISHU_*_ENABLED`、`INDEXNOW_SUBMIT_ENABLED`、`WECHAT_DRAFT_ENABLED`、`BAIDU_PUSH_ENABLED`。测试里推送一直关着，采集和模型调用只连本地假服务，不访问任何外部服务。
- 信源默认只展示摘要和原文链接（`site_fulltext` 关）；只有来源明确允许时才打开全文。
- 公开内容匿名，管理员和访客看到的一样；后台只允许管理员。例外：壁纸模块的 4K 原图和订阅者专属链接按 credit 发放；预览、图库和产品页仍然公开匿名。
- 停用或替换一个功能、机制时，同一个改动删掉它的代码、测试、文档和存下的状态（库表与列、定时任务、settings、环境变量和 `.env.example` 里的项）；会删掉使用者已有数据的，在 `docs/deploy.md` 的更新说明里写明。加锁、重试、兼容旧格式、开关和兜底，先要有证据：真实部署里发生过，或平台的语义决定它会发生。
- 数据库迁移放在 `database/migrations/`（只属于某个模块的表放在它的 `migrations/`），按完整文件名排序执行和记账；编号相同的不同文件分别执行，新增迁移使用新的文件名，已经发布的迁移不改。从 `0055` 起，每个文件只放一条允许在线执行的语句，发布前本地验证会检查；索引使用 `CONCURRENTLY IF NOT EXISTS`，大批数据回填不放进发布迁移。约束验证和破坏性变更先按 [迁移约定](docs/architecture.md#数据库迁移) 设计，不能修改历史文件或关闭检查绕过。
- 新增、改名或下线公开页面，或者改变页面能不能被收录（noindex、canonical、加中文版）时，同一个改动更新发现清单：框架页面在 `publication/sitemap.ts` 的 `loadDiscoveryEntries`，模块页面在模块的 `sitemap.pages/entries`。站点地图和 IndexNow 都从这份清单读，规则见 [对外出口](docs/architecture.md#对外出口)。
- 不要提交 `.env`、密钥和 `.data/`。
- 不要使用 AIHOT 的名字和 Logo。
- 结构化数据（JSON-LD）里每个带 `@type` 的对象，包括嵌套在 `isBasedOn`、`about`、`distribution` 等字段里的，搜索引擎都会按这个类型单独校验，必须填齐该类型的必填和推荐字段（例如 `Dataset` 至少要有 `name`、`description`、`creator`），字段的值也不能为空。只是想引用另一份资料时，直接写它的网址，不要写成一个不完整的带类型对象。新增或修改结构化数据时，测试里要断言这些字段存在且不为空，上线后再用 Google 富媒体搜索结果测试核对一遍。

## 写代码

匹配周围代码的写法、命名和注释密度。选能清楚解决问题的简单方案，只定义正在使用的抽象。验证改动涉及的重要行为，不为简单的样式改动写测试。

## 给本仓库提 PR

要把改动提回 `KKKKhazix/AIHOT` 时，先读 `CONTRIBUTING.md`。下面是评审里最常被退回或返工的情况：

- **只收对所有站都成立的改进。** 新开关、新的配置入口和新功能再小也算产品行为，先开 Issue 讲清场景：每个开关所有站都要长期维护，没讨论就提交的这类 PR 大多没有收。你们站自己的规定、数字和例子留在自己的 `industry/`、`site/`，不写进共享的提示词模板、注释和测试。
- **先找现有的。** 加函数、插口或配置前先搜一遍，常见能力多半已有一份：模块发自己的文件用 `apps/api/src/routes/static.ts` 的 `sendFile`，接中转站填 `LLM_BASE_URL`。再写一份，两处迟早不一致。
- **测试只证明你想到的情况。** 动了采集、日期、正文清洗、精选或归组的，拿一批公开的真实订阅和网页跑改动前后，在 PR 里写有多少条结果变了、变的是否都对。中文网页的时间常不带时区，按信源时区读（默认 `+08:00`），上面的 “CST” 一般指北京时间；测试结果不能取决于运行机器的时区。
- **测试守行为，不守写法。** 复现问题的测试并进这个功能已有的测试文件，不为一次修复新开文件；不断言私有常量、CSS 类名、像素位置或浏览器自己的行为，不把重构前的输出钉成永久测试。合并前会按这个标准删减测试。
- **这几类文件不收外部 PR 的修改：** 依赖与锁文件（版本升级由 dependabot 提）、`AGENTS.md`、`CLAUDE.md`、`CONTRIBUTING.md`、`SECURITY.md` 和 `.agents/`、`.claude/` 下的规则、二进制文件（测试要的样本请用代码生成）。需要改的先开 Issue 说明，由维护者来改：规则文件决定之后的 Agent 怎么做事，依赖和二进制没法逐行审。
- **改全。** 新的环境变量写进 `.env.example`，新的站点配置写进 `site/`；改了配置字段的意思，示例配置跟着改，让已部署的站升级后行为不变（比如改成只给声明了 `vision` 的模型附图，本来就能看图的预设要补上声明）；改一个读者看到的名字或入口，出现它的地方一起改。新增或更改导航配置时，分别核对默认配置与非默认配置的电脑侧栏、手机底栏、返回和“我的”入口，入口变少时的标签布局也要在浏览器里看；默认值不变只能证明原行为，不能证明配置可用。
