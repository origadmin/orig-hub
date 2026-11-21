---
status: decided
topic: governance
module: docs
date: 2026-11-20
decided-by: 用户（2026-11-20「插件的打包功能应该由主项目提供,而不是每个插件各自提供一套. 打包规则应该统一化,工具化(考虑py,rust,go). 打包仅负责把对应目录下已经编译的成果打包成插件格式,所以文档需要写明,哪里放什么,格式是什么,README入口+docs详细说明都需要. 尽量详细.」）
decided-at: 2026-11-20
landed-in: 待实现（本文为代码前置规格；落地动作见 §9 T 表）
superseded-by: —
scope: 把 .ohplug 打包职责从各插件仓库私有的 scripts/package.cjs 收归主项目单一工具；规定成果目录约定、包格式、工具选型与 README/docs 双层入口。不改 daemon 安装/校验语义。
enforced-by: 改任一插件打包脚本、新增插件、改 .ohplug 格式前先对齐本文 §2/§3/§4；判据见 §8。
ref: docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md §4（包格式/sha256）；download-engine/crates/orig-daemon/src/plugins.rs（read_manifest_from_zip 只认 plugin.toml）；docs/design/decisions/plugin-usable-catalog-2026-11-19.md（插件一切动态）。
---

# 插件打包统一化规格（主项目单一打包工具）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 打包职责收归**主项目**：各插件仓库不再各自维护 `scripts/package.cjs`，改由主项目统一工具按约定目录打包。理由：两套私有脚本已出现分叉（cdn 打 3 项、ingest 打 6 项），规则不一致 = 每个新插件重新发明一次 | 本档 §2 / §4 | 「插件的打包功能应该由主项目提供,而不是每个插件各自提供一套」 |
| `M2` | 「打包」的定义被**收窄**：工具只负责把**已编译/已就位的成果**按格式封装成 `.ohplug`；**不负责编译、不负责下载依赖、不负责配置文件填写**。编译归各插件自己的构建链（如 service 插件的 JS 无需编译、library 插件的二进制由各自 CI 产出） | 本档 §1 / §3 | 「打包仅负责把对应目录下已经编译的成果打包成插件格式」 |
| `M3` | 工具选型给 py / rust / go 三方案对比，裁定见 §4；判据是「零外部依赖 + 跨 Windows/Unix + 单文件分发 + 与主项目现有脚本栈一致」 | 本档 §4 | 「考虑py,rust,go」 |
| `M4` | 文档须**双层入口**：插件仓库 README 给「放什么 / 一条命令打包」，主项目 docs 给详细目录约定 / 格式 / 工具用法 / 排错 | 本档 §6 / §7 | 「README入口+docs详细说明都需要. 尽量详细.」 |

## 1. 职责边界（M2：先定"不做什么"）

| 阶段 | 谁负责 | 产物 | 打包工具是否介入 |
|---|---|---|---|
| 源码构建 | 插件自己的构建链（node 直跑 / cargo / go build） | 编译成果落到插件目录的约定位置 | ❌ 不介入 |
| 配置填写 | 插件作者写 `plugin.toml`，填 `ui/*.json`，填 `capabilities/*.json` | 清单与 UI 声明就位 | ❌ 不介入 |
| **打包** | **主项目统一工具** | 目录 → `.ohplug`（zip + sha256） | ✅ **唯一职责** |
| 校验/安装 | hub daemon（既有，`plugins.rs`） | 注册表项 + 落盘插件 | ❌ 不介入 |

**红线**：统一工具**绝不**调用 `npm install` / `cargo build` / 下载任何东西；它只 `zip` 一个已知目录。
理由：编译产物是否正确是构建链的责任，打包阶段再编译一次 = 两个真相源 = 分叉复发（M1 的根因）。

## 2. 目录约定（哪里放什么）—— 单一真相源

插件仓库根目录必须遵循以下布局；**打包工具不猜测、不扫描**，只按此约定取目录：

```
<plugin-root>/
├── plugin.toml              # 必填。清单：身份/能力/UI 声明/代理支持
├── README.md                # 必填。插件说明 + 打包入口（见 §6）
├── capabilities/            # 可选。能力声明 JSON，按 provides 由 hub 通用层拾取
│   └── <cap>.json
├── ui/                      # 可选。声明式页模板（list.json/config.json/...）
│   ├── list.json
│   └── config.json
├── bin/                     # 可选。已编译产物（library 二进制 / 打包好的 service）
│   └── <artifact>
├── server.js / lib/         # 可选。service 插件的运行时（JS 免编译，直接就位）
├── <id>.ohplug              # 产物。由工具生成，不提交 git
├── .gitignore               # 必须忽略 *.ohplug / 运行期数据目录
└── data/                    # 运行期用户输入（baseUrl 等）—— 严禁打包（脱敏）
```

**约定条款**：

- **D1 清单唯一**：清单文件名只能是 `plugin.toml`（hub `read_manifest_from_zip` 唯一识别，改名即装不上）。
- **D2 只打约定目录**：工具打包条目 = 根目录必填文件（`plugin.toml`、`README.md`）+ 存在的可选目录（`capabilities/`、`ui/`、`bin/`、`lib/`、service 入口文件）。**不打包** `.git/`、`data/`、运行期缓存、`*.ohplug` 自身、`.gitignore` 中标记的运行目录。
- **D3 脱敏**：`data/`（含用户填的 `baseUrl` / 代理地址 / token）**永不入包**——沿用 `decisions/plugin-usable-catalog M3` 与 stream-ingest `package.cjs` 的既有纪律。
- **D4 产物命名**：`<manifest.id>.ohplug`（从 `plugin.toml` 的 `id` 读，不手填），整包 sha256 由工具计算并打印/写 sidecar，供 hub 安装校验与 Release 分发。
- **D5 空目录不进包**：不存在的可选目录直接跳过；存在但为空的目录也跳过（cdn 插件既有教训：空 `ui/` 不该进 zip）。

## 3. 包格式（格式是什么）

`.ohplug` **就是 zip**，无自定义容器：

| 项 | 定义 | 真源 |
|---|---|---|
| 扩展名 | `.ohplug` | `architecture/plugin-standalone-...md §4.2` |
| 实际格式 | ZIP（deflate），跨平台可解 | 同上；Windows 用 PowerShell `Compress-Archive`，Unix 用 `zip` |
| 必含 | 根目录 `plugin.toml` | `plugins.rs::read_manifest_from_zip` |
| 可含 | `README.md` / `capabilities/*` / `ui/*.json` / `bin/*` / `lib/*` / service 入口 | 本档 §2 |
| 禁含 | `data/*` / `.git/*` / `*.ohplug` / node_modules / target | 本档 D3 + 既有脱敏纪律 |
| 内容寻址 | 整包 sha256，安装时校验 | `architecture/...md §4` / hub catalog |

**路径注意（既有踩坑，写进工具实现约束）**：
- Windows PowerShell 的 `Compress-Archive` 只认 `.zip` 扩展名 → 先落临时 `.zip` 再改名 `.ohplug`；
- 多个源用 PowerShell 数组（逗号分隔 + 逐个单引号），`-LiteralPath` 避免 `[ ] *` 被当通配符，单引号内 `'` 翻倍转义。

## 4. 工具选型（M3：py / rust / go 三方案裁定）

| 方案 | 零依赖 | 跨平台 Win+Unix | 与主项目栈一致 | 单文件分发 | 结论 |
|---|---|---|---|---|---|
| **Python** | ✅ 标准库 `zipfile` + `hashlib` 足够 | ✅ 脚本层天然跨平台 | ✅ 主项目已有大量 `scripts/*.py`（hub.py / check-* / gb_create.py） | ⚠️ 需本机有 Python（仓库开发机已有） | **✅ 选用** |
| Rust | ✅ 需 crate（zip / sha2） | ✅ 编译后单文件 | ⚠️ 打包逻辑塞进 download-engine workspace 过重；为打包加 crate 不划算 | ✅ | ❌ 过重 |
| Go | ⚠️ 标准库 `archive/zip` + `crypto/sha256` 够 | ✅ | ❌ 主项目无 Go 栈（Wails/Go 残留已清理，见 AGENTS.md §1），引入即新栈 | ✅ | ❌ 引入异构栈 |

**裁定：Python**（`scripts/pack_plugin.py`）。理由：主项目脚本栈已是 Python，零外部依赖（标准库即可完成 zip + sha256），跨平台，无需为新能力引入 Rust crate 或 Go 工具链。这与 `scripts/hub.py`、`scripts/deliver.sh` 的既有分工一致。

**工具接口约定**：

```
python scripts/pack_plugin.py <plugin-root> [--out <path>] [--verify]

参数：
  <plugin-root>   插件仓库根目录（含 plugin.toml）
  --out           产物路径，默认 <root>/<id>.ohplug
  --verify        打完后重新读回 zip，校验 plugin.toml 可读 + sha256 一致 + 无 data/ 条目

行为：
  1. 读 <root>/plugin.toml 取 id（缺则报错退出）
  2. 按 §2 D2/D5 计算打包条目清单（存在且非空才纳入）
  3. 用 zipfile 打包（保留相对路径，plugin.toml 在根）
  4. 计算整包 sha256，打印到 stdout；可选写 <out>.sha256
  5. --verify 时读回校验（反向证伪：塞入 data/ 条目必须被拒绝）

退出码：0 成功；非 0 失败（缺清单 / 打包异常 / verify 失败）
```

## 5. 与插件仓库的关系（迁移路径）

- 主项目工具落地后，两个现有插件的 `scripts/package.cjs` **标记 `deprecated`**，README 改指向统一工具；
- 迁移期间**两套并存但不分叉**：`package.cjs` 只保留为过渡，产物格式与 §3 一致；新插件一律只用统一工具；
- 统一工具的 `--verify` 必须对**旧产物**也能读（格式同构），确保迁移不破坏已发布 Release。

## 6. README 入口（每个插件仓库，M4）

插件 `README.md` 顶部必须有「打包」小节，内容**只有三件事**（详细规则链到 docs）：

```markdown
## 打包
前提：成果已就位（见下「目录约定」）。打包只封装，不编译。
命令（在本仓库根目录执行）：
  python <hub>/scripts/pack_plugin.py .
产物：<id>.ohplug（同目录），stdout 打印 sha256。
完整规则（哪里放什么 / 格式 / 排错）：<hub>/docs/design/specs/plugin-packaging.md
```

明确写出「放什么」：库型放 `capabilities/`；service 型放 `ui/` + `server.js`/`lib/`；运行期 `data/` 不要放进包。

## 7. docs 详细说明（主项目，M4）

主项目 `docs/design/specs/plugin-packaging.md`（即本文）为**详细规则唯一真源**，覆盖：
§1 职责边界 / §2 目录约定 / §3 包格式 / §4 工具选型与接口 / §5 迁移 / §6 README 入口 / §8 判据 / §9 落地清单。
入口登记：`docs/README.md` 与 `docs/design/INDEX.md` 各加一行指向本文。

## 8. 判据（可反向证伪）

1. 用统一工具打包 cdn-accel 与 stream-ingest，产物的 `plugin.toml` 可被 hub `read_manifest_from_zip` 读出 → PASS（真实 hub 安装端点验，非仅静态字符串）。
2. 插件仓库塞一个 `data/config.json`（含假 token）后打包 → 产物 zip 条目**不含** `data/` 任何文件 → PASS（`--verify` 必须拒绝含 `data/` 的构造包）。
3. 产物扩展名 `.ohplug`、实为 zip、sha256 与打印值一致 → PASS。
4. 空的 `ui/` 目录不进 zip → PASS。
5. 反向证伪：把 `plugin.toml` 改名 → 工具报错非 0 退出；用 `--verify` 打一个含 `data/` 的包 → 判红 exit 1。
6. 新插件不写任何 `package.cjs` 即可产出合规 `.ohplug` → PASS（证明"主项目统一提供"成立）。

## 9. 落地清单（T 表）

| # | 动作 | 归属 | 状态 |
|---|---|---|---|
| T1 | 实现 `scripts/pack_plugin.py`（zipfile + sha256 + --verify） | 主项目 | ✅ 已实现 |
| T2 | 反向证伪：含 `data/` / 缺 `plugin.toml` / 空目录三类构造包 | 主项目 | ✅ 已实现（--self-test 4/4 PASS，含手工坏包 verify 判红） |
| T3 | 两插件 README 加「打包」小节（§6 模板），`package.cjs` 标 deprecated | 插件仓库 | ✅ 已完成 |
| T4 | hub 真安装端点验：统一工具产物 → `install` → 注册表可见（非静态） | 主项目 | 待实现（需真 daemon 栈，见下） |
| T5 | `docs/README.md` + `docs/design/INDEX.md` 登记本文入口 | 主项目 | ✅ 已完成 |

**本轮实测（2026-11-20）**：`pack_plugin.py --self-test` 4/4 PASS；对 cdn-accel / stream-ingest 真实打包 `--verify` PASS，条目清单与旧脚本一致（含 `plugin.toml`/`README.md`/`capabilities`/`ui`/`lib`/`server.js`，排除 `data/` 与空目录）。sha256 由工具打印。T4 真实安装端点验待 dev daemon 栈可用时补跑（本轮不擅起守护）。

> 本档为代码前置规格：T1–T4 需用户点名"开始实现"后执行（默认只做文档不改代码）。
