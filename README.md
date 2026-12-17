# Clarora 官网

Clarora 客户端的中文/西班牙语双语项目官网。纯 HTML、CSS 和 JavaScript，支持可选的 Cloudflare Web Analytics 或 Umami 访问统计。

> 定位说明：中文版聚焦「**开源免费 · 每日英语精听**」（零订阅、本地优先精听与闪卡）；西班牙语版聚焦「**用真实音视频练听力、免费开源无订阅（本地优先替代方案）**」。

## 本地预览

需要 Node.js 24：

```sh
npm run dev
```

打开 http://127.0.0.1:4173。可使用 `PORT=4174 npm run dev` 更改端口。

## 构建与部署

```sh
npm run check
npm run build
```

将 `dist/` 部署到任意静态托管平台即可。资源使用相对路径，支持部署在子路径下。不需要 SPA 路由回退。`dist/` 不提交到仓库。

## GitHub Pages

站点地址：<https://clarora.frostfall.cc/>。

首次设置：

1. 打开仓库 **Settings → Pages**。
2. 在 **Build and deployment → Source** 中选择 **GitHub Actions**。
3. 打开 **Actions → Deploy GitHub Pages → Run workflow**，选择 `master` 运行；如果首次推送的部署失败，也可在启用 Pages 后重跑。

以后推送到 `master` 或 `main` 会自动检查、构建并部署；Pull Request 只运行检查和构建（跳过约 586MB 的镜像校验与统计脚本），不部署。工作流还支持每日 04:00 UTC 定时构建、`repository_dispatch`（事件类型 `clarora-release`）和手动 `workflow_dispatch`，用于同步客户端最新 Release。工作流只上传 `dist/` 中的站点文件，不发布开发脚本或仓库文档；不需要单独的 `gh-pages` 分支或个人访问令牌。

部署流程见 [pages.yml](.github/workflows/pages.yml)，配置参考 [GitHub Pages 官方文档](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。

## 访问统计

默认关闭。支持 **Cloudflare Web Analytics**（推荐，无 Cookie，直接使用已有 Cloudflare 账号）或可选 **Umami**。

### 方式一：Cloudflare Web Analytics（推荐）

在 Cloudflare Dashboard → **Analytics & Logs → Web Analytics** 添加站点 `clarora.frostfall.cc`，复制跟踪代码里 `data-cf-beacon` 中的 32 位十六进制 `token`，在 GitHub 仓库 **Settings → Secrets and variables → Actions → Variables** 添加：

| 变量 | 取值 |
| --- | --- |
| `CLARORA_CF_ANALYTICS_TOKEN` | Cloudflare Web Analytics 的 32 位十六进制 token |

重新运行 **Deploy GitHub Pages** 即可生效；Pull Request 预览自动省略统计脚本，删除该变量后重新部署即关闭。

### 方式二：Umami（可选，支持下载按钮点击计数）

在 [Umami](https://umami.is/) 添加域名为 `clarora.frostfall.cc` 的站点，从 Tracking code 复制网站 ID 和脚本地址，添加到仓库 Variables：

| 变量 | 取值 |
| --- | --- |
| `CLARORA_UMAMI_WEBSITE_ID` | 跟踪代码中的网站 UUID |
| `CLARORA_UMAMI_SCRIPT_URL` | 跟踪代码中 script 标签的 HTTPS src |

重新运行 **Deploy GitHub Pages** 后，Umami 后台会显示首页和手册的浏览量、访客趋势、来源和设备。Events 中的 `download-macos`、`download-windows`、`download-windows-installer`、`download-android` 和 `download-ios` 按入口点击计数。待发布平台的构建指南入口不计入下载点击。

统计脚本只上报官网域名的访问。页面路径排除查询参数和锚点，并尊重浏览器的 Do Not Track 信号。Pull Request 预览省略统计脚本。删除网站 ID 变量后重新部署即可关闭。

## 更新下载入口

下载信息唯一来源是根目录的 `release-metadata.json`（`dist/config.js` 与页面令牌都是
构建产物，不要手改）。CI 在线构建会先从 GitHub Releases API 拉取最新版本合并到
这份元数据上，桌面默认使用主版本；本地无网络时使用本地快照。主版本尚未发布时，
本地桌面入口保留待发布状态，不使用旧 RN 桌面安装包；RN 的 macOS / Windows 桌面构建已弃用，主版本使用 GPUI。在线拉取需要 `CLARORA_GITHUB_TOKEN`（工作流使用 `github.token`）。CI 中移动端元数据读取失败会直接报错，避免把已发行的 Android 包静默降级为待发布；本地构建失败时会告警并回退到本地快照。客户端发布不会自动触发本仓库 Pages：需要发布流程发送 `clarora-release` 的 `repository_dispatch`、手动运行工作流，或等待每日定时构建。

本地开发预览使用与部署完全相同的渲染管线：

```sh
npm run dev        # 先构建 dist/ 再启动 http://127.0.0.1:4173
```

需要固定某个版本的元数据时（如直接消费客户端 Release 随包发布的
`release-metadata.json`，同一 schema）：

```sh
CLARORA_RELEASE_METADATA=/path/to/release-metadata.json npm run build
```

`repository` 指向客户端源码仓库。尚未发布的平台保持 `planned`，页面会提供构建指南。

## 页面内容

首页与完整手册均提供中文和西班牙语版本，页头可在 `index.html` / `index.es.html` 与 `guide.html` / `guide.es.html` 之间切换；两种语言共用同一套发布元数据、构建令牌和下载状态。

- 客户端功能介绍：独立的音频学习、视频学习及手册入口，另有句型搜索、闪卡、口语、写作、阅读、AI 和专注模式。
- 自备与能力说明：首页与手册双语明确区分「需要用户自备」（学习资料、翻译／AI 模型服务、S3／OSS 云存储等）和「Clarora 客户端提供」（本地精听、字幕、闪卡、阅读、语音模型下载管理、AI 请求编排及备份同步客户端），说明不提供内容库、模型额度或官方云空间。
- 桌面客户端实拍：音频盲听与逐句重听、视频四遍精听。入门样例提供短音频、短视频、中英和英西 SRT。
- 首屏演示后提供四平台下载及对应安装说明，桌面与 Android 的首次精听从各自安装说明进入。
- 完整中西双语使用手册：13 个主题（核对版本与日期由 `guide-meta.json` 生成），覆盖首次使用、安装、AI／本地模型、音频、字幕、视频、闪卡、写作、电子书、口语题库、专注与备份排错。支持目录、搜索结果直达小节、示例复制，禁用 JavaScript 仍可阅读全文；首页保留四个核心练习并链接到具体章节。

手册以桌面主版本为主，RN 与近期新增功能分别注明适用范围。手册中的 Android RN 版本来自发布元数据的 `mobile_release` 构建令牌（`__MOBILE_VERSION__`），不手写固定版本号。下载版本仍由发布元数据生成，不因教程更新而修改发布状态。补充教程时要核对客户端实际按钮、数据恢复和联网行为，不把最新源码能力写成旧安装包已经包含。每次核对后更新 `guide-meta.json` 的 `version` 和 `reviewed`，构建会显示“核对于 vX · 日期”，并与下载页当前版本并列展示。

验证页面与构建：

```sh
npm run check
npm run build
npm run test:build
CLARORA_BROWSER_EVIDENCE=/absolute/path/to/evidence npm run check:browser
```

浏览器检查包含双语下载到首次练习、样例实际下载、搜索结果与目录、剪贴板回退、320–1440px 布局、无 JS 安装指引和项目子路径导航，并在指定目录保存 JSON 与截图。`guide.css`、`guide.js` 和手册页面由正常构建一起部署。

视频演示使用实际客户端画面，搭配合成语音样例；页面不发送 AI 请求或保存学习资料。主要内容在禁用 JavaScript 时仍可阅读。发布状态在构建时从配置与 GitHub 解析；离线预览使用本地快照，访客浏览时不查询 GitHub。

文案基于 Clarora 客户端 README 与平台、同步文档；客户端能力变化时同步更新官网，避免把源码支持描述为已完成安装包或真机验收。

## 移动端发布元数据

`mobile_release` 显式固定移动端的 RN tag、版本与来源 SHA，当前为 `v0.2.1`；历史 `vX.Y.Z` 和未来 `rn-vX.Y.Z` 均可指定。在线构建核对该 RN Release 的真实 APK 与元数据，主版本没有 APK 不会撤掉独立 RN 移动入口。移动卡片显示自己的版本与 RN 标记，桌面使用主版本，不显示实现框架标记。

iOS 从指定 RN Release 附带的 `release-metadata.json` 读取渠道，要求 version/tag/source_sha 对应；仅接受明确 released 的 TestFlight 或 App Store URL，不提供普通 IPA 下载。没有渠道或 URL 不合法时显示构建指南。显式元数据文件可携带同结构 `mobile_release`，否则使用本地固定的移动快照；不会从主版误取 APK。

渠道信息放在 `mobile_release.platforms` 内。例如 iOS：`"ios": {"status": "released", "channel": "testflight", "url": "https://testflight.apple.com/join/AbCd1234"}`（示例地址不能用于生产）。当前 Android APK 固定在 RN `v0.2.1`，不能拼接主版本的资产目录。只有确认渠道已开放后才能设置 released。

客户端发布不会自动触发本仓库 Pages：需要发布流程发送 `clarora-release` 的 `repository_dispatch`、手动运行工作流，或等待每日定时构建。

## 大陆加速与校验信息

`download-mirrors.json` 是加速来源清单，支持前缀模板（`prefix`）或逐平台显式配置（`platform`、`tag`、`asset`、`url`）。构建会并行校验候选镜像（并发度 4，受总下载字节预算限制），按 GitHub 正式发行资产的大小和 SHA-256 比对副本：校验通过时，中文首页主下载入口优先使用并明确标注为「第三方大陆加速镜像」，同时在卡片内直接外露 GitHub 官方下载链接、在「校验信息（SHA-256）」中展示文件大小、SHA-256 与第三方来源提示；缺少、过期或校验失败时自动回退为 GitHub 官方直链。西语首页始终使用 GitHub 官方直链。Pull Request 构建通过 `CLARORA_SKIP_MIRRORS=1` 跳过镜像下载校验。

## 构建环境变量

| 变量 | 作用 |
| --- | --- |
| `CLARORA_RELEASE_METADATA` | 使用指定 JSON 文件固定发布元数据,跳过 GitHub API 拉取 |
| `CLARORA_FETCH_RELEASE` / `CI` | 从 GitHub Releases API 拉取最新版本；`CI` 下移动端元数据读取失败会使构建失败 |
| `CLARORA_GITHUB_TOKEN` | GitHub API Bearer token（CI 使用 `github.token`），用于发布元数据与镜像资产查询 |
| `CLARORA_SKIP_MIRRORS` | 设为 `1` 跳过镜像下载校验；Pull Request 构建自动启用 |
| `CLARORA_PREVIEW_MIRRORS` | 本地开发预览显式启用镜像校验；不设置时若存在校验缓存则自动启用，否则跳过 |
| `CLARORA_MIRROR_CACHE` | 覆盖镜像校验缓存文件路径，默认仓库根目录 `.clarora-web-mirror-cache.json` |
| `CLARORA_MIRROR_FETCH_BUDGET_BYTES` | 单次构建镜像校验的下载总字节预算，默认 2 GiB |
| `CLARORA_CF_ANALYTICS_TOKEN` | Cloudflare Web Analytics 的 32 位十六进制 token |
| `CLARORA_UMAMI_WEBSITE_ID` / `CLARORA_UMAMI_SCRIPT_URL` | Umami 站点 UUID 与 HTTPS 跟踪脚本地址 |
| `CLARORA_BROWSER_EVIDENCE` | `npm run check:browser` 的 JSON/截图证据输出目录 |
