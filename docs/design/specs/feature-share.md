---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-15
decided-by: 用户（2026-11-15「1. 把共享模块做了 2. 共享的 NAVI 溢出了显示框」）
decided-at: 2026-11-15
landed-in: download-engine/crates/orig-daemon/src/{share,zip_stream,share_page.html,routes,state,main}.rs；tauri-shell/src/api/{daemon,share}.ts、domains/share/{SharePanel,ShareIcon,ShareConfirmDialog}.tsx、domains/share/useShare.ts、components/{SettingsPanel,ShareSettings}.tsx、shell/{MainLayout,Sidebar}.tsx、i18n/locales/{zh-CN,en-US}.json；docs/standards/ui-entries.md、docs/audit/module-surfaces.md
superseded-by: —
scope: M5 局域网只读共享服务（服务级两级启用）；不含 M6/BUG-303「共享目标」粒度（库/剧集/标签/条目集各自独立开关·令牌·二维码·有效期）
enforced-by: 改任何 /api/share/* 或 /s/* 端点前先对齐本文件 §4 / §6 / §7
ref: docs/design/decisions/module-restructure-2026-10-13/04-api-contracts.md §6；05-ui-wireframes.md §5 / §6；09-revision-2026-10-13-v2.md §4（两级启用）；review/module-restructure-decisions-2026-10-13.md D12=A / D15=A；docs/standards/module-spec.md；docs/standards/data-refresh.md；docs/standards/dialog.md；docs/standards/page-structure-standard.md；docs/design/decisions/share-core-boundary-2026-11-16.md（架构边界：不插件化）
---

# 局域网只读共享（M5 模块规格）

> **用户裁定（2026-11-15）**：共享域当前只有一张「即将推出」说明卡（M0 占位），
> 要求「把共享模块做了」。同批报「共享的 NAVI 溢出了显示框」＝侧栏最后一项被裁切
> （BUG-1012 复报，处置见 §6.3）。
>
> **规格前置依据**：本模块此前**没有** `specs/feature-share.md`。方案不是本次新裁，
> 而是收拢既有已拍板文档：`04-api-contracts.md §6`（端点契约）、
> `05-ui-wireframes.md §5`（关闭态/启用态线框）、`09-revision §4` 与 D12=A（两级启用）、
> D15=A（内容区 segmented，M6 才需要）。旧占位注释里「M0 只放说明卡」的约束随本规格落地而解除。

## 0. 一屏速查

| 层 | 落点 | 真源 / 判据 |
|---|---|---|
| 入口 | 侧栏「对外 → 共享」`nav-share`（`Sidebar.tsx:573-582`） | 一级域常驻；`view === 'share'` 点亮 |
| 一级（服务开关） | 设置 → 共享区块（`SettingsPanel.tsx` `data-sec="share"`） | **唯一控制面 = 一枚总开关 + 一个跳转出口**（BUG-1038）：开关本身即状态，禁止第二处状态徽标；不在此处放任何配置项 |
| 二级（全部配置） | 共享页（`domains/share/SharePanel.tsx`） | 除开关外的一切：网卡 / 端口 / 地址 / 访问链接 / 入站放行 / 令牌显隐与重置 / 访问记录都在这里设置与展示 |
| 二级（关闭态） | 共享页关闭态 onboarding 卡 →「去设置开启共享服务」 | 同 TG 未启用态范式（`09-revision §4`）；开关在设置页，本页不放假开关 |
| 前端 api | `tauri-shell/src/api/share.ts` | 唯一出口，经 `daemonBase()`；不硬编码端口 |
| 后端管理面 | `GET /api/share/status`、`GET/PUT /api/share/config`、`GET /api/share/token`、`POST /api/share/token/rotate`、`GET /api/share/access-events`、`POST /api/share/invite`、`POST /api/share/firewall/allow` | 环回 19786 + 主 token（`04-api-contracts §6.1`） |
| 后端只读面 | `GET /s/browse?view=&q=&page=&page_size=&series=&kind=`（JSON，剧集/散片分类 + `counts`）、`GET/HEAD /s/items/:id/raw`（就地预览字节） | **独立 listener**：只绑用户显式选择的网卡 IP —— **一个服务一个地址**（BUG-1026）；共享的对象是**剧集**，其余按文件类型分类（BUG-1029）。**不提供 zip / 下载端点**（BUG-1046） |
| 鉴权 | `Authorization: Bearer <share_token>` 或 `?token=` | 无/错令牌：**接口**一律 401，**浏览器**拿到令牌输入页（不是空白 401，BUG-1023）；均不泄露条目是否存在 |
| 局域网可达 | 端口监听 **且** Windows 入站放行 | 判决真源 `status.firewall`（`not_needed`/`allowed`/`denied`/`failed`/`unsupported`），不看「配置里写了什么」 |
| 投递 | 复用 `orig_media::routes::serve_local_file` | Range/206/ETag/MIME/背压全部同源（§5 代码层约束 D5） |
| 刷新 | 无轮询；进入页面读一次 + 写操作后读一次 | `data-refresh.md`：有变更才重取 |
| 验收 | `cargo check`（engine）+ `tsc --noEmit`（shell）+ dev 5180 真渲染 | 见 §7 |

## 1. 模块定位与边界

- **职责**：把本机媒体库以**只读**方式共享给局域网内设备；服务默认关闭，开启后
  仅在用户显式选定的网卡 IP 上监听，任何请求必须携带访问令牌。
- **两级启用（D12=A，`09-revision §4`）**：
  1. 设置 → 共享服务＝服务生命周期（总开关、网卡、端口、令牌根策略）；
  2. 共享域＝共享目标管理。**本轮只做第 1 级 + 第 2 级的服务状态呈现**；
     目标级（每个目标独立开关/令牌/二维码/有效期/访问记录）属 M6（BUG-303），
     不在本规格内，也不得在 UI 里画成可点的假控件。
- **不做什么**：不改播放器、不改下载/投递主链、不新增第二份媒体库真源、
  不写任何方法到 `/s/*`、不默认绑 `0.0.0.0`、不把管理面暴露到局域网。
- **架构边界（2026-11-16 用户拍板，BUG-1039，裁定档 `decisions/share-core-boundary-2026-11-16.md`）**：
  共享是 `orig-daemon` **内部核心能力，永不插件化**——不进 `plugins.toml`、不实现
  `PluginManifest`、不经 `PluginRegistry` 装载。**防火墙 UAC 放行 / 令牌签发轮换 /
  独立 listener 只绑显式网卡 / `allowed_roots` 守卫**四项禁止下沉到插件层或暴露给插件 API；
  插件层只可提供「被共享的内容来源」，不得接管共享的启停、监听、鉴权、放行。
  违反即为「模块侵占」，评审须回退并引用该裁定档。
- **单一真源**：共享配置的持久化真源是 `<data_dir>/share.json`；运行期真源是
  `ShareState`。`/api/share/status` 是二者合并后的唯一对外读数，前端不自行推导 enabled。

## 2. 状态显示清单（四要件之一）

| # | 显示项 | 数据来源 | 显示 / 隐藏条件 | 空 / 异常态 |
|---|---|---|---|---|
| 1 | 服务总开关 | `/api/share/status.enabled` | **唯一控制面在设置·共享**（Switch），开关本身即状态；**同区块禁止第二处状态徽标/文字**（BUG-1038：双状态即 FAIL）；共享页只展示启用态徽标，不渲染开关/停用/刷新 | daemon 不可达 → 禁用开关 + 明确错误提示，不假装「关」 |
| 2 | 服务地址 `url` | `status.url` | 仅 `enabled=true` 时显示 | `null` 时不渲染空串；指向**访客页面** `/s/`（打开即有画面，不是 JSON 接口）。**只有一个地址**：本机与局域网用同一个（BUG-1026） |
| 2c | 访问链接（含令牌） | `POST /api/share/invite` | 仅 `enabled=true` 时渲染「复制访问链接」；点击才取一次 | 未监听 → 409，按钮不得复制出空白地址 |
| 2d | 入站放行读数 | `status.firewall.state/rule/port` | 仅 `enabled=true` 时显示一行结论 | `denied`/`failed` 才给「放行入站」动作（会弹一次 UAC）；原始原因折叠在「详情」里 |
| 3 | 网卡 / 端口 | `status.listener` + `config.bind_interface/port` | 常显（未启用时显示待生效值）；未绑定时**默认选中 `is_default` 网卡**（无默认则第一张可用网卡），保证首次进入即可直接开启（BUG-1017） | 无网卡 → 显示「未选择」，不许默认 0.0.0.0；默认选中的是具体网卡 IP，不是通配地址 |
| 4 | 访问令牌 | `GET /api/share/token`（只读）+ `POST /api/share/token/rotate`（换新）；`status` 只给掩码 | 掩码常显；点「显示令牌」在同一元素里换成完整值，再点收起 | 读令牌**不改变**令牌；`status` 永不含完整值（防误渲染/误写日志）。BUG-1027：看不见自己的令牌只能靠重置，而重置会让已发出的令牌全部失效 |
| 5 | 访问记录 | `GET /api/share/access-events?limit=100` | 启用态表格；无记录显示空态文案 | 空数组 ≠ 报错 |
| 6 | 关闭态 onboarding | `enabled=false` | 共享域整页一张卡 + 「去设置开启」跳转 | 不渲染任何假开关 |
| 7 | 停用二次确认 | 用户在**设置·共享**关闭总开关 | 弹窗，遵循 `dialog.md`（禁止点击遮罩关闭） | 取消不改变状态；共享页不再提供停用入口（避免与设置开关重复控制同一布尔态） |
| 8 | 可达性结论 | `status.firewall` + `status.listener` | 启用态由**读数**给出结论：`not_needed`=系统防火墙已关；`allowed`=已放行；`denied`/`failed`=其他设备会连不上，附「放行入站」动作 | 不许只写一句「请检查防火墙」而不给动作（那是把问题丢回用户） |

## 3. 渲染规范（四要件之一）

- 区块沿用 `SettingsPanel` 既有 `SectionCard` / `SectionDesc` / 行控件（label 主 + 描述次行 + 右侧控件），
  不临场自拼一次性原子类组合（AGENTS.md §5 UI 一致性）。
- 开关/按钮/可点行必须有 hover 与 focus；按钮高度 ≥36px、正文 ≥13px、次级 ≥12px（BUG-327）。
- 行控件统一 switch 带状态标签；纯展示项不渲染保存按钮；危险操作（停用/重置令牌）二次确认。
- 全中文文案，zh-CN / en-US 双语同步；不写「即将推出 / 将在后续里程碑落地」这类占位文案
  （AGENTS.md §5 明令禁止）——不可用就不渲染。
- 新增 `data-testid` 必须登记 `docs/standards/ui-entries.md`（门禁 `check_ui_entries.py`）。

## 4. 数据来源与接口（四要件之一）

### 4.1 管理面（环回，主 router，随主 token 鉴权）

| 方法 / 路径 | 响应 / 语义 |
|---|---|
| `GET /api/share/status` | `{enabled, listener, url, firewall, last_enabled_at, token_last_rotated_at, token_mask, active_connections}`（`04-api-contracts §6.1`）；`firewall` 仅监听时有值；**只有一个 `url`**（BUG-1026） |
| `GET /api/share/config` | `{bind_interface, port, allowed_roots}` |
| `PUT /api/share/config` | 写入后不自动启用；`enabled:true` **必须同时**带 interface 与 port，缺失 → 400（杜绝默认 0.0.0.0）。停用 → 立即关闭监听 |
| `GET /api/share/token` | `{token}`：**只读**读取完整令牌（BUG-1027）。读它不改变令牌；管理面已在环回 + 主 token 鉴权之后 |
| `POST /api/share/token/rotate` | `{token}` 仅完整回显一次；旧令牌立即失效 |
| `GET /api/share/access-events?limit=100` | 时间 / IP / 路径 / 结果（200 或 401） |
| `POST /api/share/invite` | `{url}` = `http://<网卡IP>:<port>/s/?token=<令牌>`；未监听 → 409。**唯一**回显完整令牌的只读出口（status 永远只有掩码），且必须由用户主动索取 |
| `POST /api/share/firewall/allow` | 主动放行 Windows 入站（必要时提权执行 `netsh advfirewall firewall add rule`），返回写后 status；被拒/失败如实回 `denied`/`failed` |

### 4.2 只读面（独立 listener，绑定显式网卡 IP）

| 方法 / 路径 | 语义 |
|---|---|
| `GET /s`、`GET /s/` | ❌ **已移除（BUG-1045 B）**：daemon 恢复 UI-free，不再内嵌 HTML；访客站页面改由 WEB 前端独立静态站点提供（见 §4.4）。daemon 只读面只保留下方两个 JSON/字节 API。旧实现是自包含 HTML（无外链、无数据），未授权时令牌输入框、授权后页面自己拉 `/s/browse` 渲染 |
| `GET /s/browse?view=series&q=&page=&page_size=&sort=` | 剧集分页 + 按剧名搜索（默认分类）。`sort` ∈ `title`(默认) / `episodes` / `recent`。返回 `{view,category,counts,total,pages,page,page_size,sort,series[]}` |
| `GET /s/browse?view=items&series=<id>&q=&page=&page_size=&sort=` | 该剧的**分集**，`sort` ∈ `episode`(默认，季/集号) / `title` / `size` / `duration`，返回 `{...,series_title,sort,entries[]}` |
| `GET /s/browse?view=items&kind=video\|photo\|audio\|file&q=&page=&page_size=&sort=` | **散片**按文件分类分列（BUG-1029）：只含未归入任何剧集的内容；`file` = 「其他」= `kind NOT IN (video,photo,audio)`，历史脏 kind 也落这里，不丢。`sort` ∈ `recent`(默认) / `title` / `size` / `duration` / `oldest` |
| ⚠ 分类不重叠 | 剧集是**独立分类**（进去看分集）；四个文件分类只收 `unassigned` 内容，同一份内容只出现在一处。`series` 与 `kind` 同给 → 422；未知 `kind` → 422（静默忽略会变成「选了视频却看到全部」） |
| ⚠ `sort` 按读法白名单（BUG-1034） | 三套白名单互不混用：剧集墙没有「文件大小」、分集没有「集数最多」、散片没有「按集号」。跨读法或未知值一律 **422**，不落回默认序 —— 下拉框显示「文件最大」而接口按时间排，是**没有任何提示**的谎报。三处默认序恒等于白名单首项（`allowed_sorts[0]`），`sort` 缺省与 `sort=默认值` 必须同一结果 |
| ⚠ `counts` 同源 | 两种视图都回 `{series,video,photo,audio,file}`，恒为**全集**口径（不随 `q` 变）。`counts.<cat>` 必须等于该分类列表的 `total`（同一 `ZERO_CLAIM_SQL` + `file_path IS NOT NULL` 谓词），四类之和 = 散片总数 |
| ❌ `GET /s/series/:id/zip` | **已移除（BUG-1046）**：共享只读页不提供打包下载；带令牌直连该路径 → 404。原实现是流式 ZIP（store，无压缩、不落临时文件） |
| `GET` / `HEAD` `/s/items/:id/raw` | 就地预览字节，复用 `serve_local_file` 同一函数（Range / ETag / MIME 与主站一致）。**不是下载入口**（BUG-1046）：UI 不渲染指向它的下载锚点 |
| 其它方法 | 405；越出 `allowed_roots` → 404 |

**访客站的五件能力（BUG-1025 / BUG-1031；BUG-1046 删去打包下载）**：**自动加载**（滚到底续页，见下）、
搜索（剧名 / 条目标题）、按剧集浏览（剧集墙 → 分集）、**就地浏览**（点条目就地播放/放大，不离开列表）、
**只读边界**（页面零下载入口）。页面里不得再出现「前 N 项」这类自我免责文案 ——
那是分页缺失的产物。

**翻页是自动的，没有可点的按钮（BUG-1033）**：列表底部是一个哨兵，进入视口（提前 240px）
就续下一页并**追加**到现有列表（第一页的卡片/行不会被替换），直到 `page >= pages`。
页面不得出现「上一页 / 下一页」按钮 —— 分页是**服务端**的（`total`/`pages`），
但**交互**是连续的，用户只做一件事：往下滚。

为什么必须追加而不是替换：替换会闪、会丢滚动位置、会把浮层强制关掉（旧实现每次
`load()` 首行 `closeViewer()` 且整块重建 DOM），而且「已加载 197 条」这个事实在 DOM 上
根本不存在。追加之后，浮层的上一个/下一个自然跨页。

三个必须一起存在的细节，缺一个就会「看起来能用、实际在撒谎」：
- 哨兵读数 `已加载 N / 共 M 项` → 到底后 `已全部加载 · 共 M 项`（`data-done=true` 给机器读）；
- **一屏填不满时主动补**（`topUp()`）：否则哨兵一直在视口里，observer 不再回调第二次，
  表现为「只有 4 项，看起来到底了」；
- **到底后不再发请求**：`done` 之后滚动不得再拉同一页。

并发用 `reqSeq` 串行化：搜索防抖 300ms、切排序、滚到底可能在同一秒内各发一次请求，
晚到的响应整份丢弃（不写 DOM、不写 counts），否则就是「输入框是 A、列表是 B」。

**排序（BUG-1034）**：三处各一组选项，值直接进 `sort=`，**总是在服务端排**（下推到 SQL
或剧集的集合排序），不排当前页 —— 只排当前页会变成页内有序、页间乱序。
- 剧集墙：按名称（默认）/ 集数最多 / 最近更新（`media_series.updated_at`，不是条目的）；
- 散片：最近添加（默认）/ 按名称 / 文件最大 / 时长最长 / 最早添加；
- 分集：按集号（默认）/ 按名称 / 文件最大 / 时长最长。

`sortTouched` 决定「换分类要不要重置」：用户没动过排序 ⇒ 每个视图都用自己的默认值
（否则剧集墙的「按名称」会漂到散片分类 —— `title` 两边都有，值是合法的，语义却是错的）；
用户显式选过 ⇒ 同一组视图内保持（video → photo 保持「文件最大」），跨组不适用才回落默认。
搜索**不清掉**排序：同一分类内排序是用户的显式选择。

**就地浏览的判据（BUG-1031）**：条目名的元素类型本身就是契约 ——
能预览的（`video` / `photo` / `audio`）渲染成 `<button>`，点开在浮层里用对应的
`<video>` / `<img>` / `<audio>` 播放，浮层里只有上一个/下一个（范围 = **已加载的全部**
可预览条目 —— 自动加载之后可以跨页翻，不只是当前这一批；Esc / ← / → 生效）；
不能预览的（`file`）只显示标题/大小等元数据，不渲染成可点控件（BUG-1046）。
把名字一律写成 `<a href=raw>` 是错的：点一下整页导航到原始字节，列表、分类、页码、搜索词
全部丢失 —— 那不是「浏览」，是「离开」；同理，任何「下载」锚点都不属于只读共享页。
浮层依赖 `raw` 的 Range 语义（`206` + `Accept-Ranges: bytes` + `Content-Range`），
否则视频只能从头放、拖不动进度条。**重置类操作**（换分类 / 搜索 / 切排序 / 进剧 =
`load(true)`）时浮层必须收起，不允许出现「浮层是上一屏的内容、列表已经换了」。

**剧集卡片自己就是浏览入口（BUG-1032）**：卡片是两块，不是一个动作 ——
上半（`data-serie-play`，整卡可点的浏览区）点开**就地**打开浮层，**第一集直接播**（图片剧集是第一张），
左右翻集不离开这一页；下半（`data-serie-open`，写「N 集 · 查看分集」）进分集列表
（分页与就地浏览都在那一页，**没有任何打包/逐条下载入口**，BUG-1046）。浮层标题为「剧名 · 集标题」，meta 为
`SxEy · i/N · 时长 · 大小`，栏里另有一枚「N 集」直接落到这部的分集列表。
卡片点击**不得**只做「进分集列表」：散片点一次就播、剧集要点两次才播，
同一页里两条浏览路径的步数不一致，而剧集是这一页的第一等公民。
分集取全仍由后端负责（`view=items&series=` 按季/集号正序，`page_size=100` 逐页取至多 500 集），
页面不自己排序、不自己数集数。

**为什么不再提供打包下载（BUG-1046）**：共享的定义是「仅共享内容、只读浏览」，
不是把整库字节转交访客。原 ZIP 打包链路（store 模式、不落临时文件）连同
`/s/series/:id/zip` 与 `zip_stream.rs` 一并删除；`raw` 只保留给浮层就地渲染，
浏览器「另存为」是客户端行为，服务端不做下载门面。

- 认证 middleware：`Bearer` 或 `?token=`；失败时 `/s/*` **接口**一律 401（含不存在的
  id），不泄露条目是否存在。浏览器由同源静态站点的 `guest.html` 提供令牌门：
  手输 `/s/`（无 `?token=`）渲染卡片式登录页，带 `?token=` 的邀请链接直达列表；
  令牌错时前端 bail 回登录页并给出可读错误。daemon 不再按 `Accept` 分流 HTML（BUG-1045 B）。
- 浏览器地址栏访问 `/s/browse` 由 nginx `location /s/browse` 反代到只读面，返回 JSON；
  静态站链接统一指向 `/s/`，避免「打开是一屏 JSON」的歧义（BUG-1023 的静态站继承）。
- `allowed_roots` 默认 `["library"]`，路径解析走 `cache::resolve_managed_path`（BUG-323 边界守卫），
  绝不接收调用方传来的绝对路径。
- `status.url = http://<选定网卡IP>:<port>/s/`（**唯一**地址，本机与局域网共用）。
  它必须指向**页面**：指向 JSON 接口等于发给对方一个打开就报错的地址（BUG-1023 的成因）。
  BUG-1026：不再额外绑 `127.0.0.1` 并对外给第二地址 —— 192.168.x.x 对本机同样可达，
  两个地址不带来任何可达性，只制造「到底该把哪个发给别人」的歧义。
- 首次启动时 `ShareState::new()` 会在内存里生成令牌但不回显；用户随时可通过
  `GET /api/share/token` 读取完整值（BUG-1027，只读不换新），或点「复制访问链接」由
  `POST /api/share/invite` 现场拼出带令牌地址。「重置令牌」是另一件事：换新 + 旧值立即失效。
  UI 必须把「看」与「换」讲成两件事，否则用户只能在「看不见」和「让所有人失效」之间选。

### 4.3 持久化

- `<data_dir>/share.json`：`{bind_interface, port, allowed_roots, token, enabled}`；
  写失败如实报错，不静默吞掉（启动期依赖失败必须显式失败，AGENTS.md §5 D7）。
- 令牌是 **8 字符** `[A-Za-z0-9]` 密码学随机串（BUG-1046），大小写敏感；存量 32 位
  hex 令牌在 `ShareState::new()` 内存态换新、apply/restore 时落盘，旧邀请链接随之失效。
  `token_mask` 最多露末 2 位；rotate 后旧令牌立即失效（内存态即真源）。

### 4.4 独立前端静态站点（BUG-1045 B，2026-11-17 用户拍板）

**边界**：daemon 恢复 UI-free 原始定义（`docs/design/architecture/frontend-perf-modularization-2026-10-30.md:31/37`）。内嵌的 `share_page.html`（约 1054 行手写 HTML/CSS/JS）与 `share.rs:61 include_str!` 一并删除；访客页不再是 daemon 的返回值，而是 **WEB 前端同一套 React/TSX 构建产物**的一个只读视图。信任边界不动：防火墙 / 令牌 / 独立 listener / `allowed_roots` 四项仍在 daemon（BUG-1039、`decisions/share-core-boundary-2026-11-16.md §3`）。

**部署形态**（同源反代，无 CORS）：沿用 `tauri-shell/Dockerfile` 既有意图 —— 构建期注入 `VITE_DAEMON_URL`，nginx 同源反代 daemon 的只读面与 API，访客页与本机 WEB 应用共用同一 `dist`。同源 ⇒ `share_auth` 的 token 契约（Bearer / `?token=`，无 cookie）不变，不新增 CORS 层。部署从「一个 daemon 地址」变成「静态站点 + 反代规则」，代价是要维护一份 `nginx.conf`（本条补齐，此前缺失）。

**URL 与令牌**：邀请链接 `POST /api/share/invite` 仍回 `http://<host>/s/?token=<令牌>`，但 `/s/` 现在由静态站点提供（不再是 daemon）；页面脚本读 `?token=` → `localStorage['orighub-share-token']` → 后续请求带 `?token=` 或 `Authorization: Bearer`。`status.url`（掩码显示）指向同一静态站地址。**BUG-1046**：无 token 的手输地址必须渲染原版形态的令牌门（卡片 / 标题 / 说明 / 错误 / 只读声明），输入限 8 位字母数字；页面与后端都不得出现 zip / 下载入口。

**旧验收判据继承表**（不默默覆盖；判据精神继续有效，验收载体从 `share_page.html` 换成 WEB React 组件）：

| 旧档 | 判据精神（继续有效） | 新载体 |
|---|---|---|
| BUG-1025 | 分页 / 搜索 / 按剧集浏览三项能力齐备（**打包下载已由 BUG-1046 撤销**） | WEB 访客视图 |
| BUG-1026 | 一个地址、无双地址歧义 | 静态站单入口 |
| BUG-1027 | 令牌可只读查看、不只能重置 | 共享设置页（已有） |
| BUG-1029 | 剧集与四类文件分类不重叠、同内容只出现一处 | WEB 访客视图 + `/s/browse` 不变 |
| BUG-1030 | 可见性判据用 `getComputedStyle(el).display`，禁读 `element.hidden` | WEB React 组件（含 `[hidden]{display:none!important}` 兜底） |
| BUG-1031 | 媒体「能看」必须真解码（`readyState>=2 && videoWidth>0` / `naturalWidth>0`） | WEB 播放器（已有） |
| BUG-1032 | 剧集卡片本身就是浏览入口（上下半区两个动作） | WEB 访客视图 |
| BUG-1033 | 滚到底自动续且追加、不整块重建、`topUp()`、`reqSeq` | WEB 列表 hook（复用主应用同款） |
| BUG-1034 | 排序下推 SQL、按读法白名单、默认序 = 白名单首项 | `/s/browse` 不变 + WEB 排序控件 |

> BUG-1028（媒体库标签筛选）非共享域，不在此继承表内。

## 5. 更新频率与刷新模型（四要件之一）

- **零轮询**：共享状态是低频离散变更，不进 1s 轮询链（`data-refresh.md` 轮询三律）。
- 触发重取仅三处：进入共享域 / 进入设置·共享区块 / 任何写操作（启停、改配置、rotate）成功后。
- **跨实例同步（BUG-1018）**：共享页与设置·共享区块各挂一份 `useShare`，二者必须经模块级广播在任一写操作成功后**同时重取 `GET /api/share/status` 真源**；写操作自身不得把写入端点的返回值当作自家 status（enabled 只认 status 真源，规格 §6）。任一实例卸载即退订，无定时器、仍属零轮询。
- 访问记录仅在启用态且进入页面时取一次；写操作后按需补取。
- 被轮询的读端点不碰 DB（内存快照优先）；`status` 只读 `ShareState` 内存态。

## 6. 状态语义与判据

- **enabled 的判据**：`listener` 真的在 `netstat` 里 LISTENING 才算开；`PUT` 返回 200
  但 bind 失败 → 必须回滚为 `enabled=false` 并如实报错，禁止假绿（存在 ≠ 可用，BUG-714/327）。
- **关 = 端口立即不监听**：`PUT {enabled:false}` 后 `netstat -ano | findstr :<port>` 无 LISTENING。
- **无令牌 401**：`/s/*` 任意路径（含不存在的 id）无/错令牌一律 401，
  且响应不区分「不存在」与「无权限」，避免探测。
- **只读**：`/s/*` 只注册 GET / HEAD；POST/PUT/DELETE/PATCH → 405。
- **局域网可达 = 监听 ∧ 放行**：端口在网卡上 LISTENING 只是必要条件；Windows 防火墙没有
  该 TCP 端口的入站放行规则时，别的设备连握手都做不到。判决真源是 `status.firewall.state`：
  `not_needed`=三个 profile 的 `EnableFirewall` 全 0（防火墙没工作，加规则无意义）；
  `allowed`=同名规则存在；`denied`=需要提权而用户拒绝/超时；`failed`=命令跑完规则仍未落地。
  **没规则一律不许报 allowed**（判据 `firewall::decide`，单测钉死）。
- **6.3 侧栏溢出（BUG-1012 复报）**：侧栏新增「共享」一级项后导航总高超出可视区，
  最后一项被设置区 `border-t` 拦腰裁断。判据不是「可滚动」而是**当前激活项必须完整可见**：
  `Sidebar.tsx` 的 `nav` 在视图/展开态变化时把激活行滚入视口（`block:'nearest'`），
  并保留 `pb-2` 底部留白。反向证伪：把窗口压到内容超高时，激活的「共享」仍须完整可见。

## 7. 验收判据

1. `cargo check --workspace`（engine）与 `npx tsc --noEmit`（shell）零错误。
2. 默认 `GET /api/share/status` → `enabled=false`、`listener=null`、`url=null`。
3. `PUT /api/share/config {"enabled":true}` 缺 interface/port → 400，且不产生监听。
4. 完整配置启用 → `netstat` 可见 LISTENING 于所选网卡 IP（且**只有**这一个绑定）；停用 → 立即消失。`status` 只有一个 `url`，不含 `lan_url`/`local_url`（BUG-1026）。
5. 无/错令牌访问 `/s/browse` 与 `/s/items/1/raw` → 401；正确令牌 → 200 且 Range 206 语义正确。
6. `POST` 到 `/s/*` → 405；`path` 越出 allowed_roots → 404。
7. rotate 后旧令牌 401、新令牌 200；`status` 永不含完整令牌。
7b. `GET /api/share/token` 返回的完整值与 `share.json` 同源，且**读它不改变**令牌（读两次值相同、
    读前发出的链接仍然 200）；`status.token_mask` 仍是掩码（BUG-1027）。
7c. `/s/browse?view=series&page=2&page_size=10` 的 `total`/`pages` 与实际条目数一致；
    `view=items&series=<id>` 按集号正序且分页正确；`/s/series/<id>/zip` 带令牌也必须 **404**
    （BUG-1046：下载端点已移除），页面零下载锚点。
7d. 分类（BUG-1029）：`view=series` 与 `view=items&kind=<cat>` 都回 `counts`，且
    `counts.<cat>` == 该分类列表的 `total`；`video+photo+audio+file` == 散片总数（不重不漏）；
    剧集分集不出现在任何文件分类里；`series` 与 `kind` 同给、未知 `kind` → 422。
    真实页面：五枚分类（剧集/视频/图片/音频/其他）可切换、计数与接口同源、0 计数禁用、
    切到文件分类后是文件列表（无剧集面包屑/打包入口）且搜索占位随分类变化。
7e. 就地浏览（BUG-1031）：`/s/items/:id/raw` 对 `Range` 回 `206` + `Accept-Ranges` + `Content-Range`；
    能预览的条目名是 `<button>`，点开浮层里出现对应媒体且 `src` 指向该条目 raw，
    视频 `readyState ≥ 2` 且 `videoWidth > 0`、图片 `naturalWidth > 0`（不是破图）；
    浮层里**没有**「下载」（BUG-1046）；`Esc` 关闭并清空舞台（不留后台播放）；
    上一个/下一个切换标题与 `src`；换分类后浮层不残留；不能预览的 `file` 条目只是元数据行。
7f. 剧集卡片就地浏览（BUG-1032）：卡片有独立浏览区（`data-serie-play`）与独立列表区
    （`data-serie-open`）；点浏览区 → 浮层出现而 `#list`/`#crumb` 仍隐藏（没有先跳进列表）；
    标题以剧名开头、meta 带 `SxEy` 与 `i/N`、栏里有「N 集」；至少一项真解码
    （视频 `readyState ≥ 2 && videoWidth > 0`，图片 `naturalWidth > 0` —— 若首集编码不受
    浏览器支持就换下一集验，**一项都解不了**才 FAIL）；「下一个」的 `src`/标题/集序都跟随；
    浮层「N 集」与卡片底栏都能落到同一部剧的分集列表（列表入口没被「点开即看」吃掉）。
7g. 自动加载（BUG-1033）：页面里**不存在** `#prev` / `#next` / `#pager`（藏起来不算，必须不在 DOM 里）；
    滚到底自动续页且是**追加**（首屏第一条仍在 DOM、数量单调增加）；读数从
    `已加载 N / 共 M 项` 走到 `已全部加载 · 共 M 项` 且 `#sentinel[data-done=true]`；
    已加载数 == 总数；到底后再滚**不再发请求**（拦 fetch 计数不涨）；搜索把列表重置回第一屏。
    反向守门：把 `load(false)` 改回整块重置 ⇒「数量增加」必败；`topUp()` 缺失 ⇒ 一屏填不满时永远不续。
7h. 排序（BUG-1034）：三处各有 `#sort`，选项组随视图变化；**跨读法与未知 `sort` 一律 422**
    （剧集墙 `sort=size`、`sort=bogus` 都不许 200）；`sort=episodes` 的剧集首项集数 = 降序首项，
    `sort=size` 的散片/分集按大小降序（SQL 排序）；UI 切排序后**首项 == 接口同 `sort` 首项**
    （下拉框不是装饰）；从分集返回剧集墙时排序回落到该视图默认（不发非法值）；
    搜索不清掉排序（请求继续带 `sort=`）。
8. 浏览器（`Accept: text/html`）打开 `status.url`：**无令牌也有画面**（令牌输入框 + 可读文案），
   带令牌直接进列表，错令牌退回表单并提示——空白 401 即为 FAIL（BUG-1023）。
   浏览器式访问 `/s/browse` → 302 到 `/s/`；接口式（`Accept: application/json`）无令牌仍 401。
9. `POST /api/share/invite` 回的链接能直接打开条目列表；令牌为 32 位且与 `share.json` 同源。
10. `status.firewall.state` 必在受控集合内，且 `not_needed`/`allowed` 之外必须带可执行修复动作
    （`share-settings-firewall-allow`）；门禁 `verify/verify_share_open.cjs` 全绿。
11. 开/关控制**唯一**在设置·共享（Switch），且设置·共享区块内代表 enabled 的可见元素恰好一个（开关本身），无第二处状态徽标（BUG-1038）；除开关外的全部配置（网卡/端口/地址/访问链接/防火墙/令牌/记录）在共享页；共享页无开关/停用/刷新；关闭态无假控件；停用/令牌重置走二次确认。
12. dev 5180 真渲染：把窗口压短，激活「共享」仍完整可见（§6.3 反向证伪必须 FAIL+exit1）。
13. 门禁按 `gate-scope.md §1` 变更范围选择；新增 `data-testid` 已登记 `ui-entries.md`。

## 8. 变更记录

- 2026-11-17（BUG-1046，用户拍板）：共享只读边界再收敛 —— 访问令牌改 8 字符
  `[A-Za-z0-9]` 随机串（存量 32 hex 一次性换新、旧链接失效、`token_mask` 只露末 2 位）；
  访客页恢复原版卡片式令牌门（8 位输入 + 说明 / 错误 / 只读声明）；删除
  `/s/series/:id/zip` 与 `zip_stream.rs`、前端三处下载锚点、nginx zip 反代。
  只读面只剩 `/s/browse` + `/s/items/:id/raw`（raw 仅就地预览）；§4.2 / §4.4 / §7 同步。
- 2026-11-17：daemon 去 UI、访客页归 WEB 前端（BUG-1045 B，用户拍板）——推翻本节 §4.2
  原「自包含 HTML」裁定：删 `share.rs` 的 `include_str!("share_page.html")` 与 `/s`、`/s/` HTML
  路由，daemon 只读面只留 `/s/browse` / `/s/series/:id/zip` / `/s/items/:id/raw` 三个 API；
  访客页改由 WEB 前端同一 `dist` 提供，nginx 同源反代（补 `nginx.conf`）。信任边界不动
  （防火墙 / 令牌 / listener / allowed_roots 仍在 daemon）。新增 §4.4 与「旧验收判据继承表」，
  BUG-1025~1034 的判据精神由 WEB React 组件承接，不默默覆盖。
- 2026-11-16：信息层级重构（BUG-1038）——设置·共享收敛为「一枚开关 + 跳转出口」，
  删除双状态徽标（`share-settings-status`）；网卡/端口/地址/访问链接/防火墙/令牌/访问记录
  全部从设置页迁入共享页。验收判据：设置·共享内代表 enabled 的可见元素恰好一个。
- 2026-11-16：架构边界写死（BUG-1039）——共享为 daemon 内部核心能力、永不插件化，
  防火墙/令牌/独立 listener/allowed_roots 四项禁止下沉插件层；新增裁定档
  `decisions/share-core-boundary-2026-11-16.md`，§1「不做什么」同步硬约束。
- 2026-11-15（第六轮）：列表交互从「手点翻页」改为「滚到底自动续」，并给三处列表加排序。
  - **自动加载**（BUG-1033）：删掉 `#prev`/`#next`/`#pager`，换成哨兵 + 读数；续页**追加**
    （旧实现整块重建 DOM，翻页会闪、会丢滚动位置、会强制关浮层）；哨兵读数是
    `已加载 N / 共 M 项`，到底变 `已全部加载 · 共 M 项`；一屏填不满时 `topUp()` 主动补
    （否则 observer 不再回调 = 「只有 4 项，看似到底」）；`reqSeq` 丢弃晚到的旧响应
    （搜索防抖/切排序/滚到底可能同秒各发一次请求）。
  - **排序**（BUG-1034）：`/s/browse` 增 `sort`，**按读法白名单**（剧集 `title|episodes|recent`、
    分集 `episode|title|size|duration`、散片 `recent|title|size|duration|oldest`），
    跨读法与未知值 422；排序下推 SQL（`order_by` 显式写出 `recent` 分支，不再靠 `_` 兜底），
    剧集墙在集合上排（`episodes` / `updated_at`）；`media.rs` 的 `order_by` 增 `recent` 显式分支。
    页面侧 `sortTouched` 决定「换分类是否重置」：没动过就各用各的默认，动过则同组保持、跨组回落。
  - 同时暴露但**不在本轮修**：`has_bytes` 谓词是 `file_path IS NOT NULL`（缓存承诺），
    盘上文件被删后条目仍留在列表里、点开 404 一片黑（BUG-1035，待选修法）。
- 2026-11-15（第五轮）：剧集卡片从「只有进分集列表一个动作」改为**自己就是浏览入口** ——
  上半点开就地播第一集（浮层带「剧名 · 集标题」、`SxEy`、`i/N`、栏内「N 集」出口），
  下半「N 集 · 查看分集」仍进列表。旧实现里散片点一次就能看、剧集要点两次，
  两条路径步数不一致；而 `openViewer` 只吃 `state.entries`，剧集墙没有 entries，
  卡片在结构上根本进不了浮层（BUG-1032）。
- 2026-11-15（第四轮）：访客站从「只能下载」改为「能浏览」——点条目就地打开浮层
  （图片放大、视频/音频播放），带上一个/下一个与 `Esc`，下载是浮层内另一个入口；
  能预览的三类渲染成 `<button>`，`file` 仍走下载链接（名字的元素类型就是契约）。
  依赖 `raw` 的 Range 语义（`206`/`Accept-Ranges`/`Content-Range`），否则进度条拖不动。
  剧集卡封面**未做**：访客侧只有 `photo` 类型的封面条目能直接当 `<img>` 用，
  视频封面是抽帧缓存路径（访客拿不到），当前库 197 部里仅 4 部是图片封面 ——
  做出来会是 193 个占位方块，故不做，保持文字卡（BUG-1031）。
- 2026-11-15（第三轮）：共享的语义收敛为「**剧集是第一等公民，其余按文件分类**」——
  分类导航 = 剧集 + 视频/图片/音频/其他，文件分类只收未归入剧集的内容，`/s/browse` 增 `kind`
  与 `counts`（与列表同谓词，四类之和 = 散片总数），`ItemQuery` 增 `other_kinds`（「其他」=
  `kind NOT IN (video,photo,audio)`，脏 kind 也有入口）。删除「全部内容」这个混装视图（BUG-1029）。
- 2026-11-15（第二轮）：访客页从「一屏平铺列表」升级为可用站点 —— 分页 / 搜索 / 按剧集浏览 /
  整部剧打包下载（流式 ZIP，`zip_stream.rs`）；地址收敛为**一个** `url`（删 `lan_url`/`local_url`
  双地址与回环监听）；新增 `GET /api/share/token` 只读读取完整令牌（BUG-1025/1026/1027）。
- 2026-11-15：建档并落地 M5 服务级共享（规格前置）。依据 `04-api-contracts.md §6` /
  `05-ui-wireframes.md §5` / `09-revision §4` / D12=A。同批修 BUG-1012 侧栏复报（§6.3）。
  M6 目标级（每个目标独立令牌/二维码/有效期）仍归 BUG-303，不在本轮。
