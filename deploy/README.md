# e-acc.ai 生产部署

本仓库是开源模板，通用部署方式见 `docs/deploy.md`；这里只记录我们自己的生产站。

## 架构

```
读者 ─▶ e-acc.ai（Cloudflare Worker eacc-edge，代码在 deploy/edge/）
          └─▶ news.e-accs.com ─ Cloudflare Tunnel ─▶ DMIT 服务器 127.0.0.1:3000（本仓库）
```

- Worker 把所有请求带上 `EDGE_SECRET` 转给新闻站，匿名请求的公开响应（源站给了 `public` 和 `s-maxage`）放进边缘缓存，响应头 `x-eacc-edge-cache: HIT|MISS|STALE`；源站返回 5xx 或连接失败且缓存未命中时，回退到最多保留 1 小时的陈旧副本（`STALE`，带 `public, max-age=0, must-revalidate`）。带后台或登录 cookie 的请求、`/api`（`/api/site/*` 和图片代理除外）、`/admin`、`/starred`、`/feedback` 不进缓存。
- 加速史场景文件（`/media/scenes/<场景>/<名字>.<哈希>.<webp|glb|hdr>`）和每日风格图（`/media/art/daily-editions/<风格>-800.webp`、`-1600.webp`、`-3840.webp`、`-mail.jpg` / `-mail-v<n>.jpg`）由 Worker 的 R2 绑定 `MEDIA` 直接读取桶 `e-acc`，分别映射到 `scenes/` 与 `daily-editions/`，带 `immutable` 长缓存和 `x-eacc-edge-cache`。公开路径只接受这两类文件，`wallpapers/`、`scene-sources/`、`daily-art-sources/` 保持私有。每日图使用独立的 Cache API 命名空间，已有场景保留原缓存键。
- 根域名 e-acc.ai 的 DNS 是一条代理开启的占位记录 `AAAA 100::`，只用来让 Worker 路由 `e-acc.ai/*` 生效，不能删，也不能关代理（MX、TXT 记录照常）。
- 2026-10 以前，e-acc.ai 的价格、计算器、时间线等工具页由另一个仓库 seasonsolt/e-acc.ai 的 Cloudflare Pages 静态站提供。2026-10-18 下线：仓库已归档，Pages 项目已删除；价格页由模型榜模块接管（`/pricing`），其余旧地址的跳转写在 `site/site.ts` 的 `REDIRECTS`。

- news.e-accs.com 只接受带 `EDGE_SECRET` 的请求（也就是经过 Worker 的），其余请求重定向到 e-acc.ai。
- 服务器的 443 端口给 sing-box 用了，所以走 Tunnel（只出站，不开端口）。
- Cloudflare Web Analytics 的信标由 Cloudflare 在边缘自动插入所有 HTML 页面（包括后台），网页自己不再写这段脚本，否则访问会被计两次。
- 服务器上不用 Docker：PostgreSQL 17（Debian 自带）、Node 24（`/opt/node24`）、systemd。

一次发布可能涉及两个地方：

| 发布什么 | 怎么发布 | 怎么回滚 |
|---|---|---|
| 新闻站（本仓库） | `deploy/update.sh` | `deploy/update.sh --rollback` |
| 入口 Worker（`deploy/edge/`） | 见下面“入口 Worker 发布” | Cloudflare 后台 Workers → eacc-edge → Deployments，或 `npx wrangler rollback <版本 ID>` |

新增顶层路由不用改 Worker：所有路径都会转给新闻站。

### 入口 Worker 发布

只有改了 `deploy/edge/` 才需要发布。发布前必须带上 `EDGE_SECRET`：漏掉它，新闻站会把每个请求重定向回 e-acc.ai，整站不可用。
它的值是服务器 `/srv/eacc/.env` 里的 `EDGE_SECRET=`，写进权限 600 的临时文件，发布后删掉：

```bash
cd deploy/edge && npm ci && npm test
npx cf deploy --dry-run --secrets-file <临时文件>   # 确认 bindings 里有 env.EDGE_SECRET、env.MEDIA 和 env.NOTIFY_EMAIL
npx cf deploy --secrets-file <临时文件>
```

发布后几秒内仍可能有请求落到旧版本。

### 每日风格图发布到 R2

上传工具复用应用的 `OBJECT_STORE_*` 凭证和 S3 签名，必须配置远程桶。默认逐个读取本地文件与 R2 做字节比较，列出缺失项。`--apply` 在全部预检通过后创建缺失对象，每个对象写入后重新 GET 并比较字节，同时输出 SHA-256。每组包含 800、1600、3840 三份 WebP、一份 1200 × 560 邮件 JPEG 和一份私有 PNG 原图。3840 × 1280 使用新的文件名，已发布的 800/1600 WebP、邮件 JPEG 与原图保持原字节。

在含源码和依赖的发布目录执行。服务器上的原图与导出图可先放入独立暂存目录，目录结构与 checkout 一致，例如 `<暂存目录>/apps/web/public/media/art/daily-editions/` 与 `<暂存目录>/tools/art/daily-editions/originals/`。`--root` 指向该目录，省略时使用脚本所在仓库根目录。省略 `--some` 检查整个风格表。

给已发布图集追加 4K 时，在原暂存树的公开目录加入新的 `*-3840.webp`，复用原有的 800/1600 WebP、邮件 JPEG 和 PNG。新版工具每组检查五份，仅创建缺失的 3840 变体，逐字节确认其余四份与 R2 一致。

```bash
node --env-file=/srv/eacc/.env tools/art/daily-editions/publish-r2.ts --root <暂存目录>
node --env-file=/srv/eacc/.env tools/art/daily-editions/publish-r2.ts --root <暂存目录> --some signal-garden,ceramic-relief --apply
```

已有对象的字节不同时整个批次在写入前失败。缺失对象使用 `If-None-Match: *` 原子创建，重复运行会跳过完全相同的内容。改图应使用新风格标识，保留历史邮件使用的 URL。R2 支持此条件写入语义，首次实际上传时应核对签名请求和回读结果。[Cloudflare 条件操作说明](https://developers.cloudflare.com/r2/api/s3/conditional-operations/)

先完成全部图片上传并回读，再按上节发布 Worker，最后发布引用新风格的站点。Worker 发布后逐个下载公开 URL 比较字节，检查 JPEG/WebP MIME、GET/HEAD、ETag 和缓存命中，并确认 PNG 原图前缀没有公开 R2 路由。

相关本地检查使用本地假服务。

```bash
npm test --prefix deploy/edge
node --import ./tests/standalone.ts --test tests/s3.standalone.test.ts
```

## 新闻站发布

```bash
git push origin HEAD:main     # 低风险改动本地验证后直接推送 main
deploy/update.sh              # 部署 origin/main
deploy/update.sh <提交>        # 部署指定提交
VERIFY_RUNNER=<命令> deploy/update.sh  # 用别的命令做发布验证，参数和 deploy/verify.sh 相同
MODELS_UPDATE=<命令> deploy/update.sh  # 服务器的 worker 是 WORKER_ROLE=core 时必填：把另一台的 models worker 换到同一提交
deploy/update.sh --status     # 当前版本、服务状态、最近几次部署
deploy/update.sh --stats [7|30|90]  # 首方页面访问和互动次数（与后台统计页同一份汇总，只读，默认 30 天）
deploy/update.sh --rollback   # 切回上一个版本；--rollback <提交> 切到指定版本
```

当前源站是哪台、由什么承载，记在本机的 git 配置里（不进仓库，同一个仓库的各个 worktree 共用），上述命令都按它连：

```bash
git config eacc.deployTarget launchd    # 或 systemd
git config eacc.deployHost <当前源站的 SSH 别名>
```

只要设了环境变量 `HOST` 或 `DEPLOY_TARGET` 中的一个，就不读 git 配置，没设的那项用默认值；两处都没有时是原来的 `systemd` 和 `dmit`。换源站后先用 `--status` 核对服务和版本。launchd 模式沿用相同的本地验证步骤，远端由已安装的 `~/eacc-site/bin/update` 切换版本，不切换流量；`--stats` 在远端的 `~/eacc-site/current` 里用服务自己的 Node 和 `~/.config/eacc-site/env` 只读汇总。`--stats` 的天数只接受 7、30、90，在本机检查过才连服务器。systemd 主机上 `eacc-api` 没在运行时，`--stats` 不输出：那台不是当前源站，库里的数据停在迁走那天，脚本会说明怎么指定当前源站。

模型活拆到另一台机器上跑时（`docs/deploy.md` 的 `WORKER_ROLE`），两台必须跑同一个版本。服务器 `.env` 里是 `WORKER_ROLE=core` 的话，`--status` 会显示 `worker role: core`，发布和回滚都要求设 `MODELS_UPDATE`，没设就在验证前停下。服务器检查通过、切到新版本以后，脚本用新版本的 sha 调这个命令；回滚也一样，用回滚到的 sha。这个命令失败时，服务器已经是新版本，脚本以非零状态退出，并打印重跑的命令。

`update.sh` 在本机运行：确认提交在 origin/main 上，读取当前生产版本作为迁移检查基线，
调用 `deploy/verify.sh <目标提交> <当前生产提交>` 验证。全部通过后，才通过 ssh
（主机按上面的 git 配置或 `HOST`，都没有时是 `dmit`）把 `deploy/remote.sh` 交给服务器执行。检查不能跳过。

### 不消耗 GitHub Actions 分钟的本地验证

本机需要 Git、Docker Engine / Docker Desktop / OrbStack、Docker Compose v2；发布另需已有的 SSH 权限。
不需要购买 runner 或新增云服务器，使用现有电脑的 CPU、内存、磁盘和网络。GitHub 自动 Actions 工作流已移除。
首次会下载 Node 24、PostgreSQL 17 和浏览器依赖，后续复用 Docker 构建缓存。

```bash
# 提交后、推送前可以独立验证；第二个参数是上一个发布版本（不是目标自身）。
deploy/verify.sh HEAD <上一个发布提交>
# 推送后的正式发布仍自动验证精确提交，无需 GitHub CI 状态或 gh CLI。
deploy/update.sh
```

验证器在临时目录克隆精确提交，不读取工作区的 `.env`、未提交文件或个人模型凭证。
独立 PostgreSQL 容器不映射主机端口，结束后连同测试数据一起清理。依次执行迁移安全检查、
类型检查、生产构建、全部后端测试、Chromium/WebKit 前端测试，再启动 API、worker、web
执行全站 smoke 与 MCP 检查。测试只使用本地 stub；smoke 时采集、模型和推送均关闭。
验证失败不会触碰线上服务，也不会签发可复用或过期的“通过凭证”。

此流程验证 systemd 生产站的代码与服务行为；Docker 打包本身仍可按 `docs/deploy.md`
在本机执行 `docker compose up -d --build` 验证，不再为每次改字或换图重复跑容器部署测试。
升级 `@playwright/test` 时同步修改 `deploy/verify.Dockerfile` 中的浏览器版本。
旧 `SKIP_CI` 变量不再生效。此发布入口要求已有可识别的生产版本；没有基线时会停止，不会自行略过迁移检查。

服务器上的步骤：

1. 在新目录 `/srv/eacc/builds/<sha>` 里取代码、`npm ci`、构建网页。这一步失败不影响线上。
2. 把 `/srv/eacc/app` 这个链接原子地切到新目录，装上新版本的 systemd 文件，依次重启 api（启动前自动跑迁移和种子数据）、web、worker。
   worker 会等进行中的付费模型调用结束（最多 210 秒）。
3. 检查：`/api/health` 必须返回新版本的 sha，三个服务都在运行，`scripts/smoke.ts` 通过。
4. 检查不通过就自动切回上一个版本，并以非零状态退出。服务器保留最近 3 个版本，所以回滚只需要几秒。

重启 api 和 web 时会有几秒钟不可用（单机，没有做双实例）。

部署记录在服务器的 `/srv/eacc/builds/deploys.log`，每行一条（时间、deploy/failed/rollback、sha）。
有数据迁移、导入或需要人工核对的发布，另外在 `deploy/releases/` 里写一份记录（参照已有的文件）。

**迁移和回滚**：迁移只做向后兼容的增量（见 `AGENTS.md`），旧代码可以直接跑在新库上，所以回滚代码不需要回滚数据库。
如果某次发布确实需要改动已有数据，先备份：`ssh dmit 'sudo -u postgres pg_dump -Fc eacc > /srv/eacc/backups/eacc-before-<名字>.dump'`。

## 服务器布局

| 内容 | 位置 |
|---|---|
| 代码仓库 | `/srv/eacc/repo`（系统用户 `eacc`，用只读部署密钥从 GitHub 拉取，只 fetch 不改工作区） |
| 各个版本 | `/srv/eacc/builds/<sha>`，各自装好依赖并构建好网页 |
| 当前版本 | `/srv/eacc/app` → 指向其中一个版本的链接；systemd 从这里运行 |
| 配置 | `/srv/eacc/.env`（600 权限，不进仓库）；每个版本里的 `.env` 是指向它的链接 |
| 数据 | PostgreSQL 库 `eacc`；文件在 `/srv/eacc/data`；备份在 `/srv/eacc/backups` |
| 进程 | `eacc-api`（3001）、`eacc-worker`、`eacc-web`（3000），都只监听 127.0.0.1 |
| 入口 | `cloudflared-news`：Tunnel `news-e-accs` → `http://127.0.0.1:3000`；DNS `news` CNAME 到 Tunnel |

systemd 文件在 `deploy/systemd/`：三个服务共用的设置在 `eacc-.service.d/common.conf`（systemd 会把它用于所有
`eacc-*.service`），每次部署时随版本一起安装。

第一次运行新版 `update.sh` 时，会自动把旧的原地部署目录 `/srv/eacc/app` 改成 `/srv/eacc/repo`，`.env` 复制到
`/srv/eacc/.env`。旧目录本身依赖和构建都完整，如果第一次部署检查失败，就切回它。

## 日常操作

```bash
ssh dmit journalctl -u 'eacc-*' -f                 # 看日志
ssh dmit systemctl status eacc-api eacc-worker eacc-web cloudflared-news
```

看一个页面慢在哪：响应头 `Server-Timing` 里，网页的 `api` 是读 api 的耗时（几次读取相加）、`total` 是到发出响应头为止的总耗时，
api 自己的响应带 `app`。`x-eacc-edge-cache: HIT` 时这些是缓存那一次渲染的数字。在服务器上绕开 Cloudflare 直接看：
`ssh dmit 'curl -s -o /dev/null -D - http://127.0.0.1:3000/ | grep -i server-timing'`。

改配置：编辑服务器上的 `/srv/eacc/.env`，然后 `ssh dmit systemctl restart eacc-api eacc-worker eacc-web`。

### 登记到官方 MCP Registry

`/api/mcp` 以 `ai.e-acc/eacc` 登记在 [MCP Registry](https://registry.modelcontextprotocol.io)，Glama 等目录从那里收录。登记信息在 `mcp-registry/server.json`，
域名验证用 `site/public/.well-known/mcp-registry-auth` 里的公钥；私钥只在本机 `.data/mcp-registry/key.pem`，不进仓库。
改了说明或工具后，把 `version` 加一再发布（`mcp-publisher` 从 [registry 的 Releases](https://github.com/modelcontextprotocol/registry/releases) 下载）：

```bash
mcp-publisher login http --domain e-acc.ai --private-key "$(openssl pkey -in .data/mcp-registry/key.pem -noout -text | grep -A3 'priv:' | tail -n +2 | tr -d ' :\n')"
cd deploy/mcp-registry && mcp-publisher publish
```

Glama 从 Registry 收录后以 `ai.e-acc/eacc` 列出，已由 Cloudflare DNS 的 TXT 记录 `_glama-claim.e-acc.ai` 认领（Glama 的校验请求不带 User-Agent，会被 WAF 挡掉，所以不用 HTTP 文件）。这条记录要一直保留。

私钥丢了就重新生成一对，换掉 `mcp-registry-auth` 里的公钥并发布网站，再登录。

### 用外部推送代替 SocialData 采集 X

新闻站代码发布（`deploy/update.sh`，见上）之后，在服务器上改 `/srv/eacc/.env`，不需要新的数据库迁移：

1. 确认已有 `INGEST_TOKEN`（至少 16 位）。没有就生成一个写进去。外部程序请求 `POST /api/ingest/items`，头是 `Authorization: Bearer <INGEST_TOKEN>`。这是现有的 `/api/` 路径，入口 Worker 不用加新路由。载荷见 `docs/sources.md` 的“推送 X 帖子”。
2. 加上 `X_PUSH_ONLY=true`。
3. `ssh dmit systemctl restart eacc-api eacc-worker`。api 和 worker 都读这个开关：worker 不再对 X 账号调用 SocialData，RSS 照常；api 在帖子没带长文时不再去买长文。
4. 立刻让外部程序推一次，`checkedHandles` 带上全部仍启用的 X 账号（例如 `x-openai` 对应的 `OpenAI`）。这一步刷新每个账号的上次成功时间和健康状态。不推的话，停掉付费搜索之后后台会把这些账号报成抓取落后。
5. 之后按账号的抓取间隔持续推送新帖，并在每轮带上本轮看过的 `checkedHandles`。`SOCIALDATA_API_KEY` 先留着；只有后台“预览抓取”还会用它。不再预览后再从 `.env` 删掉。

回滚这个开关：把 `X_PUSH_ONLY` 改回不是 `true`（或删掉），重启 api 和 worker，付费搜索恢复。已经推入的帖子留在库里，不用迁数据。

### 打开模型调用

没有模型 key 时 `MODEL_CALLS_ENABLED=false`：只抓取不精选，首页是空的。在 `/srv/eacc/.env` 里填
`LLM_API_KEY`（需要时改 `LLM_BASE_URL`、`LLM_MODEL`），把 `MODEL_CALLS_ENABLED` 改成 `true`，然后重启 api 和 worker。
后台 `/admin` 用 Cloudflare Access 登录（Zero Trust 里保护 `e-acc.ai/api/auth/access` 的应用，只允许 `seasonsolt@gmail.com`），
同一个文件里的 `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`、`ADMIN_EMAILS` 是它的配置，`ADMIN_PASSWORD` 留空。步骤见 `docs/deploy.md` 的“用 Cloudflare Access 登录后台”。

### 邮件订阅（Resend）

首页第一次访问会看到订阅引导页（可以跳过），首页按钮和「更多」里的 `/subscribe` 仍在。日报、单条和加速史读完后也有同一个订阅表单；手机上滑过大约六成、且文末表单不在屏幕里时，底部会出现一条可关掉的订阅条，关掉与否只记在这台浏览器里。这些入口都把当前页面的语言（`/zh` 为中文，其余为英文）和邮箱一起提交。确认信按这次提交的页面语言发送。已经在收某一种语言的地址，要等点开确认信，保存的语言和 Resend 分组才会换成这次的语言；在此之前日报仍是原来的语言。流程仍是：填邮箱 → 确认邮件 → 点确认 → 每天日报生成后（08:00 起每 10 分钟检查一次）按语言各群发一封。某一语言的日报还没备好就跳过该语言并写日志，不改发另一种语言。退订由每封日报里 Resend 的链接处理。

订阅漏斗（看到、提交、接受、失败原因、确认、跳过，按入口和中/英文）在 `GET /api/admin/analytics/subscribe?days=7`（7、30 或 90；其他值按 30 天），和 `/api/admin/analytics` 同一套管理员登录，不返回邮箱。`deploy/update.sh --stats` 会打出同一份汇总。

开通步骤：
1. 在 Resend 注册并建一个 **Full access** 的 API key。
2. 在 Resend 添加发信域名 `news.e-accs.com`，把它给出的 DNS 记录（DKIM、SPF 的 MX 和 TXT）加到 Cloudflare 的
   e-accs.com 区域（都在 `news` 子域名下，不影响主域名收信），等验证通过。
3. 在 Resend 建两个 segment（中文、英文各一个），记下它们的 ID。两个 ID 不能相同。
4. 在 `/srv/eacc/.env` 里填 `RESEND_API_KEY`、`RESEND_SEGMENT_ID`（中文）、`RESEND_SEGMENT_ID_EN`（英文），把 `NEWSLETTER_ENABLED` 改成 `true`，
   然后重启 api 和 worker。英文分组缺失时不把英文读者并进中文分组。
5. 需要有读者完成订阅确认（或退订后重新确认）时给自己发提醒邮件，在 `/srv/eacc/.env` 中加 `SUBSCRIBE_NOTIFY_ENABLED=true`；后端会带 `EDGE_SECRET` 调用入口 Worker 的 `/_internal/notify-email`，经 Cloudflare `send_email` 绑定发送到已验证的站长邮箱，不消耗 Resend 额度。

告警也可以走这个入口：源站不用飞书（`FEISHU_INTERNAL_ENABLED` 关着）时，在源站的环境文件（systemd 是 `/srv/eacc/.env`，launchd 是 `~/.config/eacc-site/env`）里加 `ALERT_EMAIL_ENABLED=true`，重启 api 和 worker，告警、恢复通知和 09:00 的系统日报就发到站长邮箱。同一条告警在邮件里一天最多提醒一次。行为见 `docs/deploy.md` 更新说明里的 2026 年 12 月 16 日一节。

发送记录在表 `newsletter_sends`（每天一行）；状态是 `unknown` 的那天可能发出了也可能没有，去 Resend 后台核对，
不会自动重发。订阅者在表 `newsletter_subscribers`。

## 从零重建

1. `apt install postgresql`；Node 24 解压到 `/opt/node24`；建用户 `eacc`（home `/srv/eacc`），
   部署密钥放在 `~/.ssh/id_deploy`，克隆本仓库到 `/srv/eacc/repo`。
2. 建库和角色 `eacc`；在 repo 里运行 `node scripts/init-env.ts --llm-key …` 生成 `.env`，移到 `/srv/eacc/.env`（600），再加
   `SITE_URL=https://e-acc.ai`、`TRUST_PROXY=true`、`DATABASE_URL`、`API_BASE_URL=http://127.0.0.1:3001`。
3. `ln -s /srv/eacc/repo /srv/eacc/app`，再在本机运行 `deploy/update.sh`：它会构建第一个版本、装好 systemd 文件并启动服务。
   之后 `systemctl enable eacc-api eacc-worker eacc-web`。
4. 装 cloudflared（pkg.cloudflare.com 源），token 写进 `/etc/cloudflared/news-e-accs.token`（600），
   安装 `deploy/systemd/cloudflared-news.service` 并 enable。
