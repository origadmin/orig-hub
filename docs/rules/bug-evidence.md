---
status: decided
author: AI（2026-12-10 从 AGENTS.md §3.2 搬迁）
date: 2026-12-10
topic: governance
module: docs
decided-by: 用户 2026-11-04 / 2026-11-16
decided-at: 2026-11-16
landed-in: scripts/bug_create.py · scripts/check_bug_content.py · scripts/check-bugs.py
superseded-by: —
---

# 缺陷证据与脱敏（`AGENTS.md §4` 的细则）

> 本文是图片 / 截图证据的完整规格。**判据**（`.bugs/` 本地、现象必须转文字）在 `AGENTS.md §4`。

## 一、图片根与第一重保障

- 图片根**恒为仓内 `.bugs/BUG-NNN/`**（如 `.bugs/BUG-801/shot-01.png`）。
- 整个 `.bugs/` 已写入 `.gitignore`，**永不 `git add`、永不进 GitHub** —— 这是「脱敏」的第一重保障。
  git-bug 本身也是本地管理（`refs/bugs/*` 默认不随 `git push` 出门），两者一致。

## 二、图片必须当场转成文字（BUG-873 死 BUG 根因）

git-bug 实体里图片只是 `[imageN]` 占位符，无字节、无附件；消息原文一旦跨会话丢失就**永久不可追溯**。
因此看到用户发图，**必须在建号 / 追加时当场把图里内容逐项转成文字写进 `## 现象`**：

1. 圈中或指向的**具体控件名**（如「搜索框输入区」「排序下拉」「收藏按钮」）；
2. 控件上的**可见文字 / 数值**；
3. **异常状态**（无反应 / 报错文案 / 错位 / 缺失）；
4. **关联的历史编号**（用户说「提过 BUG / 严重」必须追问出编号，追问不到就写明「编号未提供」）。

**只写「见图 / 见截图 / [imageN] / 存在某缺陷」而不转述 = 现象描述缺失 = 建档失败。**
截图本体仍存 `.bugs/` 并在实体里写路径锚点：文字为主、图片为辅，二者缺一不可。

## 三、现象描述缺失即死 BUG

`## 现象` 只有占位 / 笼统指涉（「严重」「提过 BUG」「某控件」「待定位」）而无具体控件 + 状态 + 编号的条目，
无法追溯、无法解析、无前因无后续。发现此类**存量**条目必须当场回填可恢复信息并标注哪些永久丢失，
同时向用户索取缺失项；**不得挂起等待、不得当作正常待办流转**。
`scripts/bug_create.py` 的 `validate_body` 与 `scripts/check_bug_content.py` 对此有机器门禁。

## 四、第二重保障：内容脱敏

截图 / 证据图放入前必须擦除敏感信息：

- 账号 / 邮箱 / 手机号；
- token / 密钥 / Authorization 头；
- 含本机用户名或盘符的绝对路径；
- 内网 IP / 端口；
- 聊天 / 昵称 / 头像；
- 订单号 / 证件号等。

裁掉无关窗口区域优先于打码；**拿不准是否敏感＝不放**。

- 同原则适用于入库源码、公开协议文案与界面占位符：真实部署域名 / 内网地址 / 内部代号不得进入
  示例或用户可见文案（BUG-1398：两处 placeholder 曾照抄 EE 集成稿里的真实站点域名，且 20 条界面
  文案使用内部代号 `EE`）。示例统一 RFC 2606 `https://example.com`。
  授权能力是通用 OAuth 2.0 协议（用户 2026-12-22 追加裁定），术语与内部命名一律
  「OAuth 授权 / OAuth connection」与 `oauth.*` / `/api/oauth/*`，禁止 `EE` 或
  项目限定词回流；跨仓契约值（client_id、scope、对端端点）不随命名改动。
  **历史同样受管辖**：已推远的提交里若含真实域名，只修 HEAD 不清除历史仍可被 `git log -S` /
  GitHub code search 检索；须重写整条可达历史并 force push + 重建 tag/Release，
  由 `scripts/check-privacy.py`（pre-push + CI）把关。

## 五、引用格式

- `docs/bugs/BUG-801.md` 内写 `![说明](../../.bugs/BUG-801/shot-01.png)`（`docs/bugs/` 上两级到仓根），
  VS Code Markdown 预览可内联显示。GitHub 上显示为破图是**预期结果**（图片本就不该上 GitHub），
  不要为修破图把图片入库。
- git-bug issue 正文 / 评论只存**路径文本**做跳转锚点（如 `截图: ../../.bugs/BUG-801/shot-01.png`），
  纯文本零字节出仓；git-bug 无附件能力，**不得 base64 内嵌**。

## 六、禁止与门禁注意

- 禁止：① `git add -f .bugs/`；② 把 `.bugs/` 图片写进 `## 验收证据` 充当跨机器可核验证据
  （`check-bugs.py` 规则 8 要求入库路径或真实提交 hash，本地图片不算）；
  ③ 为在 git-bug web UI 内联而改 `http://` / `file://` 外链或起常驻图片服务 —— 看图统一走 VS Code 预览。
- `check-bugs.py` 的 `PATH_RE` 前缀集合不含 `.bugs`，上述相对路径**不会**被误判为缺失路径；
  但仍禁止把外部仓引用写成 `scripts/xxx.mjs` 这类连续路径。
- **提交前自检**：`git status --short` 不得出现 `.bugs/`；
  `git check-ignore -v .bugs/BUG-NNN/x.png` 必须命中 `.gitignore`。
