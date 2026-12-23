# 缺陷状态栈（机器生成，勿手改）

> 数据源：git-bug GraphQL 全量实体；规格 [`docs/rules/bug-flow-stack.md`](../rules/bug-flow-stack.md)；
> 生成：`python scripts/bug_flow_stack.py --sync`。本文件与 `FLOW_SNAPSHOT.json` 入库、禁止手改。

生成日期：2026-12-23　实体 1402 / OPEN 176 / CLOSED 1226　**P0 5**

## 本轮变化（实体一有更新即检出）

- 新增 2 / 状态或巡检码变化 0 / 从 P0 消解 0 / 新进 P0 0
- 巡检码计数：{"STALLED": 5, "LEGACY_NO_FRAME": 1050, "LEGACY_STALLED": 1}

## P0 待办栈（按复报优先、编号次之）

| BUG | 实体 | 状态 | 巡检码 | 排期 | 下一动作 |
|---|---|---|---|---|---|
| BUG-1398 | `b12635c` | OPEN / stage:完成 | STALLED | 2026-12-22 | 等待用户对 BUG-1398 / BUG-1390 按编号签收 OK/NG |
| BUG-1375 | `89f3c39` | OPEN / stage:完成 | STALLED | 2026-12-15 | 等待用户按编号确认，OK 后关闭 |
| BUG-1374 | `afa7684` | OPEN / stage:完成 | STALLED | 2026-12-15 | 等待用户按编号确认，OK 后关闭 |
| BUG-1373 | `49ec1dd` | OPEN / stage:完成 | STALLED | 2026-12-15 | 等待用户按编号确认，OK 后关闭 |
| BUG-1109 | `ac7303c` | OPEN / stage:完成 | STALLED | 2026-11-20 | 等待用户 WEB UAT 签收 |

## 存量无栈帧（显式计数，不静默跳过）

- `LEGACY_NO_FRAME` = 1050 条：新缺陷必须带 `## 栈帧`；存量按 §4 只计数、不硬失败。
- `LEGACY_STALLED` = 1 条：存量实体排期已过期，按批补帧后纳入 SLA 催办。

## 全量栈帧（编号 / 状态 / 排期 / 出口条件 / 巡检码）

| BUG | 状态 | 排期 | 出口条件 | 码 |
|---|---|---|---|---|
| BUG-1405 | OPEN / stage:完成 | 2026-12-23 | 上传到 OAuth 服务与剧集墙外层选择联动：弹窗无内部 checkbox/全选，只读展示外层已选剧集并以其 serie | OK |
| BUG-1404 | OPEN / stage:完成 | 2026-12-23 | 正常右栏宽（760px）下选择条 9 个动作单行排列、不再出现第二行只剩 2 个按钮；窄容器仍可换行且圆角有界；判据与牙 | OK |
| BUG-1403 | OPEN / stage:完成 | 2026-12-23 | `DialogShell` 关闭按钮 computed `position=absolute` 且位于模态右上角可见可点 | OK |
| BUG-1402 | OPEN / stage:完成 | 2026-12-23 | 选择条折成两行时圆角恒定有界 20–24px、不随高度膨胀成椭圆，单行仍近胶囊；判据与牙齿全绿、标准同步、出 bin P | OK |
| BUG-1401 | OPEN / stage:完成 | 2026-12-23 | 上传按剧/分集直连媒体库原始字节、与导出彻底解耦；导出退为独立「导出到本地」；上传独立入口与请求契约；判据全绿、出 bi | OK |
| BUG-1400 | OPEN / stage:完成 | 2026-12-23 | 决策档 §2/§3 与 oauth.openSettings 改为内置受保护客户端 + 零配置闭环，跨仓契约常量/跳转路 | OK |
| BUG-1399 | OPEN / stage:完成 | 2026-12-23 | ensure_valid_token 临近过期/401 用 refresh_token 轮换、凭据轮换回写、失败清理会话 | OK |
| BUG-1398 | OPEN / stage:完成 | 2026-12-22 | 用户按 BUG-1398 验收 OK 后关闭；NG 则退回 open 追加复报 | STALLED |
| BUG-1397 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1396 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1395 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1394 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1393 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1392 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1391 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1390 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1389 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1388 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1387 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1386 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1385 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1384 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1383 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1382 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1381 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1380 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1379 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1378 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1377 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1376 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1375 | OPEN / stage:完成 | 2026-12-15 | 用户按 CONFIRM.md 第五十一节 Z1–Z2 确认 OK | STALLED |
| BUG-1374 | OPEN / stage:完成 | 2026-12-15 | 用户按 CONFIRM.md 第五十节 Z1–Z3 确认 OK | STALLED |
| BUG-1373 | OPEN / stage:完成 | 2026-12-15 | 用户按 CONFIRM.md 第四十九节 Z1–Z3 确认 OK | STALLED |
| BUG-1372 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1371 | OPEN / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1370 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1369 | OPEN / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1368 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1367 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1366 | OPEN / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1365 | OPEN / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1364 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1363 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1362 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1361 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1360 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1359 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1358 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1357 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1356 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1355 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1354 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1353 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1352 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1351 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1350 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1349 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1348 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1347 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1346 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1345 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1344 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1343 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1342 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1341 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1340 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1339 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1338 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1337 | OPEN / stage:确定 | 2026-12-29 | 按已确认方案落地后推进 stage:执行 | OK |
| BUG-1336 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1335 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1334 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1333 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1332 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1331 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1330 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1329 | OPEN / stage:方案评审 | 2026-12-29 | 用户拍板方案后推进 stage:执行 | OK |
| BUG-1328 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1327 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1326 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1325 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1324 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1323 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1322 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1321 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1320 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1319 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1318 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1317 | CLOSED / stage:完成 | 2026-12-09 | 已关闭（终态） | OK |
| BUG-1316 | CLOSED / stage:完成 | 2026-12-09 | 已关闭（终态） | OK |
| BUG-1315 | CLOSED / stage:完成 | 2026-12-09 | 已关闭（终态） | OK |
| BUG-1314 | CLOSED / stage:完成 | 2026-12-09 | 已关闭（终态） | OK |
| BUG-1313 | CLOSED / stage:完成 | 2026-12-09 | 已关闭（终态） | OK |
| BUG-1312 | CLOSED / stage:完成 | 2026-12-09 | 已关闭（终态） | OK |
| BUG-1311 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1310 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1309 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1308 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1307 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1306 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1305 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1304 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1303 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1302 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1301 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1300 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1299 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1298 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1297 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1296 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1295 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1294 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1293 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1292 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1291 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1290 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1289 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1288 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1287 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1286 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1285 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1284 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1283 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1282 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1281 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1280 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1279 | CLOSED / stage:完成 | 2026-12-04 | 已关闭（终态） | OK |
| BUG-1278 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1277 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1276 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1275 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1274 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1273 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1272 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1271 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1270 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1269 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1268 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1267 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1266 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1265 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1264 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1263 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1262 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1261 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1260 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1259 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1258 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1257 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1256 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1255 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1254 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1253 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1252 | OPEN / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1251 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1250 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1249 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1248 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1247 | OPEN / stage:记录 | 2026-12-29 | 补齐现象与根因并推进 stage:分析 | OK |
| BUG-1246 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1245 | OPEN / stage:方案评审 | 2026-12-29 | 用户拍板方案后推进 stage:执行 | OK |
| BUG-1244 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1243 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1242 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1241 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1240 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1239 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1238 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1237 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1236 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1235 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1234 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1233 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1232 | OPEN / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1231 | OPEN / stage:完成 | 2026-12-29 | 用户按编号确认 OK 后关闭 | OK |
| BUG-1230 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1229 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1228 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1227 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1226 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1225 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1224 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1223 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1222 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1221 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1220 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1219 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1218 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1217 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1216 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1215 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1214 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1213 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1212 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1211 | CLOSED / stage:关闭 | 2026-12-05 | 已关闭（终态） | OK |
| BUG-1210 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1209 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1208 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1207 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1206 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1205 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1204 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1203 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1202 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1201 | CLOSED / stage:关闭 | 2026-11-30 | M6 三项真栈几何与标题判据全 PASS（含 C5 真栈测量）+ 用户按编号确认 | OK |
| BUG-1200 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1199 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1198 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1197 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1196 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1195 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1194 | OPEN / stage:验证 | 2026-12-29 | 真栈判据全绿并落验收证据后推进 stage:完成 | OK |
| BUG-1193 | OPEN / stage:分析 | — | — | LEGACY_NO_FRAME |
| BUG-1192 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1191 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1190 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1189 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1188 | CLOSED / stage:完成 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1187 | CLOSED / stage:完成 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1186 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1185 | CLOSED / stage:完成 | 2026-11-25 | 已关闭（终态） | OK |
| BUG-1184 | CLOSED / stage:完成 | 2026-11-25 | 已关闭（终态） | OK |
| BUG-1183 | CLOSED / stage:完成 | 2026-11-25 | 已关闭（终态） | OK |
| BUG-1182 | CLOSED / stage:验证 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1181 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1180 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1179 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1178 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1177 | OPEN / stage:分析 | 2026-12-29 | 根因与方案确认后推进 stage:执行 | OK |
| BUG-1176 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1175 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1174 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1173 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1172 | CLOSED / stage:完成 | 2026-11-25 | 已关闭（终态） | OK |
| BUG-1171 | CLOSED / stage:完成 | 2026-11-25 | 已关闭（终态） | OK |
| BUG-1170 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1169 | CLOSED / stage:完成 | 2026-11-25 | 已关闭（终态） | OK |
| BUG-1168 | CLOSED / stage:完成 | 2026-11-25 | 已关闭（终态） | OK |
| BUG-1167 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1166 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1165 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1165 | CLOSED / stage:作废 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1164 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1163 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1162 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1161 | CLOSED / stage:关闭 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1160 | CLOSED / stage:验证 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1159 | CLOSED / stage:关闭 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1158 | CLOSED / stage:关闭 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1157 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1156 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1155 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1154 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1153 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1152 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1151 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1150 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1149 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-1148 | CLOSED / stage:关闭 | 2026-12-05 | 已关闭（终态） | OK |
| BUG-1147 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1146 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-1146 | CLOSED / stage:验证 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1145 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1144 | CLOSED / stage:验证 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1143 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1142 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1141 | CLOSED / stage:执行 | — | — | LEGACY_NO_FRAME |
| BUG-1140 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1139 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1138 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1137 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1136 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1135 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1134 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1133 | CLOSED / stage:执行 | — | — | LEGACY_NO_FRAME |
| BUG-1132 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1131 | CLOSED / stage:完成 | 2026-11-21 | card 布局下分页控件可见且真点下一页发出 page=2、list.json 保留 desc 全字段、三个验收脚本迁到 | OK |
| BUG-1130 | CLOSED / stage:执行 | — | — | LEGACY_NO_FRAME |
| BUG-1129 | CLOSED / stage:执行 | — | — | LEGACY_NO_FRAME |
| BUG-1128 | CLOSED / stage:执行 | — | — | LEGACY_NO_FRAME |
| BUG-1127 | CLOSED / stage:执行 | — | — | LEGACY_NO_FRAME |
| BUG-1126 | CLOSED / stage:执行 | — | — | LEGACY_NO_FRAME |
| BUG-1125 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1124 | CLOSED / stage:记录 | — | — | LEGACY_NO_FRAME |
| BUG-1123 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1122 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1121 | CLOSED / stage:验证 | 2026-11-26 | 已关闭（终态） | OK |
| BUG-1120 | CLOSED / stage:完成 | 2026-11-20 | 设计文档定稿 + 合并/标题/集序/图片归属/冲突预览/事务回滚全部实现并有真栈证据 | OK |
| BUG-1119 | CLOSED / stage:完成 | 2026-11-20 | 在线流入库成功后，daemon 媒体库可按剧名搜索到全部条目；条目标题带剧名与真实集号；D18 便利剧合并为一部剧；分集 | OK |
| BUG-1118 | CLOSED / stage:完成 | 2026-11-20 | 真栈详情多集且每集 `title === 第N集`，远端标题只落 `remoteTitle`，反向变异必红 | OK |
| BUG-1117 | CLOSED / stage:完成 | 2026-11-20 | 真 UI 点击后 prepare <8s、播放列表 <10s 出现，随后首集真解码，静态与反向变异全绿 | OK |
| BUG-1116 | CLOSED / stage:完成 | 2026-11-20 | 真栈两页请求/响应/页码事实、全字段保留、两页图片真解码、静态与反向变异全绿 | OK |
| BUG-1115 | CLOSED / stage:完成 | 2026-11-19 | 在线流点「播放」打开整部剧集列表，右栏按 detail.episodes 展示全部集；切换后续集按需准备、主播放槽真实解 | OK |
| BUG-1114 | CLOSED / stage:完成 | 2026-11-20 | 15 个标题逐字恢复，自动写标题能力移除，真栈 UI 截图确认 | OK |
| BUG-1113 | CLOSED / stage:完成 | 2026-11-20 | 真栈点击钉子后窗口置顶状态可读可切，自动化断言状态与 UI 一致，反向变异可证伪 | OK |
| BUG-1112 | CLOSED / stage:完成 | 2026-11-20 | 真栈点击调试后 UI 无挂起、无崩溃，播放器继续解码；自动化 CDP 捕获真实点击与控制台错误，反向变异可证伪 | OK |
| BUG-1111 | CLOSED / stage:完成 | 2026-11-20 | 本轮复报项已在真栈复验，静态/反向变异/截图证据齐全 | OK |
| BUG-1110 | CLOSED / stage:完成 | 2026-11-20 | 本轮复报项已在真栈复验，静态/反向变异/截图证据齐全 | OK |
| BUG-1109 | OPEN / stage:完成 | 2026-11-20 | 本轮复报项已在真栈复验，静态/反向变异/截图证据齐全 | STALLED |
| BUG-1108 | CLOSED / stage:完成 | 2026-11-20 | 本轮复报项已在真栈复验，静态/反向变异/截图证据齐全 | OK |
| BUG-1107 | CLOSED / stage:完成 | 2026-11-20 | 真栈点击入库发出 POST 200、界面显示「已入库：1 集」、播放与入库互不禁锁、截图与证据落盘 | OK |
| BUG-1106 | CLOSED / stage:完成 | 2026-11-20 | 真栈点击播放发出 POST 200、播放器 readyState>=2 且 videoWidth>0、行级忙态不扩散、截 | OK |
| BUG-1105 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1104 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1103 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1102 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1101 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1100 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1099 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1098 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1097 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1096 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1095 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1094 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1093 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1092 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1091 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1090 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1089 | CLOSED / stage:验证 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1088 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1087 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1086 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1085 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1084 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1083 | CLOSED / stage:验证 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1082 | CLOSED / stage:验证 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1081 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1080 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1079 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1078 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1077 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1076 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1075 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1074 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1073 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1072 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1071 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1070 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1069 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1068 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1067 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1066 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1065 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1064 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1063 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1062 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1061 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1060 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1059 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1058 | CLOSED / stage:作废 | 2026-11-19 | 已关闭（终态） | OK |
| BUG-1057 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1056 | CLOSED / stage:验证 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1055 | CLOSED / stage:关闭 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1054 | CLOSED / stage:确定 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1053 | CLOSED / stage:确定 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1052 | CLOSED / stage:关闭 | 2026-12-02 | 已关闭（终态） | OK |
| BUG-1051 | CLOSED / stage:验证 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1050 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1049 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1048 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1047 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-1046 | CLOSED / stage:完成 | 2026-11-17 | 已关闭（终态） | OK |
| BUG-1045 | CLOSED / stage:完成 | 2026-11-17 | 已关闭（终态） | OK |
| BUG-1044 | CLOSED / stage:完成 | 2026-11-17 | 已关闭（终态） | OK |
| BUG-1043 | CLOSED / stage:完成 | 2026-11-18 | 已关闭（终态） | OK |
| BUG-1042 | CLOSED / stage:完成 | 2026-11-17 | 已关闭（终态） | OK |
| BUG-1041 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1040 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1039 | CLOSED / stage:验证 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1038 | CLOSED / stage:验证 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1037 | CLOSED / stage:验证 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1036 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1035 | CLOSED / stage:作废 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1034 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1033 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1032 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1031 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1030 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1029 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1028 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1027 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1026 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1025 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1024 | CLOSED / — | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1023 | CLOSED / — | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1022 | CLOSED / — | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1021 | CLOSED / — | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1020 | CLOSED / — | 2026-11-15 | 已关闭（终态） | OK |
| BUG-1018 | CLOSED / stage:验证 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1017 | CLOSED / stage:记录 | 2026-11-15 | 首次进入设置即有默认网卡与端口，可直接点总开关开启，无需先滚到下方 | LEGACY_NO_FRAME |
| BUG-1016 | CLOSED / stage:关闭 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1015 | CLOSED / stage:记录 | 2026-11-15 | 四角按裁定落位且互不重叠，整行可点、按钮 ≥36px，剧集标不与收藏争左上 | LEGACY_NO_FRAME |
| BUG-1014 | CLOSED / stage:记录 | 2026-11-15 | 任意筛选态（文字/#标签/标签 chip/收藏 TAB）都有可见清除入口，点击后三源同时归零且顶部输入框同步 | LEGACY_NO_FRAME |
| BUG-1013 | CLOSED / stage:记录 | 2026-11-15 | 显式删剧后重启 APP 不再出现；`media_series_removed` 有对应封禁行；单测反向证伪 FAIL | LEGACY_NO_FRAME |
| BUG-1012 | CLOSED / stage:验证 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-1011 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1010 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1009 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1008 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1007 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1006 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-1005 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1004 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1003 | CLOSED / stage:完成 | 2026-11-17 | 已关闭（终态） | OK |
| BUG-1002 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1001 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-1000 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-999 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-998 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-997 | CLOSED / stage:完成 | 2026-11-24 | 已关闭（终态） | OK |
| BUG-996 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-995 | CLOSED / stage:作废 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-994 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-993 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-992 | CLOSED / stage:作废 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-991 | CLOSED / stage:作废 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-990 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-989 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-988 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-987 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-986 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-985 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-984 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-983 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-982 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-981 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-980 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-979 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-978 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-977 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-976 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-975 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-974 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-973 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-972 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-971 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-970 | CLOSED / stage:完成 | 2026-11-18 | 已关闭（终态） | OK |
| BUG-969 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-968 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-967 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-966 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-965 | CLOSED / stage:完成 | 2026-11-18 | 已关闭（终态） | OK |
| BUG-964 | CLOSED / stage:作废 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-963 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-962 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-961 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-960 | CLOSED / stage:完成 | 2026-11-17 | 已关闭（终态） | OK |
| BUG-959 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-958 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-957 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-956 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-955 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-954 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-953 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-952 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-951 | CLOSED / stage:验证 | 2026-11-16 | 已关闭（终态） | OK |
| BUG-950 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-949 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-948 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-947 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-946 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-945 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-944 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-943 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-942 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-941 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-940 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-939 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-938 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-937 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-936 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-935 | CLOSED / stage:完成 | 2026-11-15 | 已关闭（终态） | OK |
| BUG-934 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-933 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-932 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-931 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-930 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-929 | CLOSED / stage:验证 | 2026-11-11 | 前端零转码路径/零写操作 query + 后端 body 真源 + 门禁与反向证伪全绿 + 真栈回读 | OK |
| BUG-928 | CLOSED / stage:验证 | 2026-11-11 | 三处 ? 点击后各有可见浮层，且 Esc / 点外面可关 | OK |
| BUG-927 | CLOSED / stage:验证 | 2026-11-11 | CDP 实测季号输入框与 `EP n` 徽标等高（差 ≤1px）、同字号、同内边距 | OK |
| BUG-926 | CLOSED / stage:验证 | 2026-11-11 | 上述真栈断言全绿（含 4 组反向变异） | OK |
| BUG-925 | CLOSED / stage:作废 | 2026-11-13 | `verify_bug327_sheet_selection.cjs` 迁移后 20/20 全绿，且反向变异（删 ind | OK |
| BUG-924 | CLOSED / stage:完成 | 2026-11-17 | 已关闭（终态） | OK |
| BUG-923 | CLOSED / stage:验证 | 2026-11-11 | 状态栈规格 + 脚本 + 快照入库、pre-push 与 CI 接线、自检 30/30、13 个关键实体 gate OK | OK |
| BUG-922 | CLOSED / stage:验证 | 2026-11-11 | 上述断言树在控制台可复跑且为 PASS；反向变异四组均判红；截图肉眼核对通过 | OK |
| BUG-921 | CLOSED / stage:验证 | 2026-11-11 | 上述断言树在控制台可复跑且为 PASS；反向变异四组均判红；截图肉眼核对通过 | OK |
| BUG-920 | CLOSED / stage:验证 | 2026-11-13 | 引擎任务行下发 proxy_mode / proxy_source，真 HTTP 回读一致，超时复现日志落 verify | OK |
| BUG-919 | CLOSED / stage:验证 | 2026-11-11 | 上述断言树在控制台可复跑且为 PASS；反向变异四组均判红；截图肉眼核对通过 | OK |
| BUG-918 | CLOSED / stage:验证 | 2026-11-12 | 相册入队 messageIds 数等于组内条数；装回单条兜底必判红 | OK |
| BUG-917 | CLOSED / stage:验证 | 2026-11-11 | 上述断言树在控制台可复跑且为 PASS；反向变异四组均判红；截图肉眼核对通过 | OK |
| BUG-916 | CLOSED / stage:验证 | 2026-11-11 | 上述真栈验收 PASS、反向变异判红、证据跨机器可核 | OK |
| BUG-915 | CLOSED / stage:验证 | 2026-11-11 | 复跑 `node tauri-shell/verify/verify_bug915_season_episode_row | OK |
| BUG-914 | CLOSED / stage:验证 | 2026-11-11 | 上述真栈验收 PASS、反向变异判红、证据跨机器可核 | OK |
| BUG-913 | CLOSED / stage:验证 | 2026-11-11 | 上述断言树 PASS、四组反向变异判红、截图肉眼核对无「第三种形式」 | OK |
| BUG-912 | CLOSED / stage:验证 | 2026-11-11 | 复跑 `node tauri-shell/verify/verify_bug912_token_multiselect. | OK |
| BUG-911 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-910 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-909 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-908 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-907 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-906 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-905 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-904 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-903 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-902 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-901 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-900 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-899 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-898 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-897 | CLOSED / stage:作废 | 2026-11-13 | 引擎任务行下发代理字段、90 秒零字节复现日志落 verify_shots | OK |
| BUG-896 | CLOSED / stage:完成 | — | — | LEGACY_NO_FRAME |
| BUG-895 | CLOSED / stage:方案评审 | — | — | LEGACY_NO_FRAME |
| BUG-894 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-893 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-891 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-883 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-882 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-881 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-880 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-879 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-878 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-877 | CLOSED / stage:作废 | 2026-11-12 | 详情常驻代理 / 速度 / 剩余三字段 + 真栈验收 | OK |
| BUG-876 | CLOSED / stage:验证 | 2026-11-13 | TG 代理来源在主 APP 成为一等公民可见设置 | OK |
| BUG-875 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-874 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-873 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-872 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-871 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-870 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-867 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-866 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-865 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-869 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-868 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-889 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-888 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-887 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-864 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-863 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-862 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-861 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-856 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-859 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-854 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-853 | CLOSED / stage:关闭 | 2026-12-06 | — | LEGACY_NO_FRAME |
| BUG-858 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-857 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-860 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-855 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-852 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-843 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-842 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-841 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-851 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-850 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-811 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-812 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-849 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-848 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-847 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-846 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-845 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-844 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-886 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-885 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-884 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-840 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-839 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-838 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-837 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-836 | CLOSED / stage:关闭 | 2026-11-19 | — | LEGACY_NO_FRAME |
| BUG-835 | CLOSED / stage:关闭 | 2026-11-19 | — | LEGACY_NO_FRAME |
| BUG-834 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-833 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-832 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-831 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-830 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-829 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-828 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-827 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-826 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-825 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-824 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-823 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-822 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-821 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-816 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-815 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-814 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-813 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-819 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-811 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-810 | CLOSED / stage:关闭 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-809 | CLOSED / stage:关闭 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-808 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-807 | CLOSED / stage:关闭 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-806 | CLOSED / stage:关闭 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-805 | CLOSED / stage:完成 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-804 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-803 | CLOSED / stage:完成 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-802 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-794 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-793 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-792 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-791 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-790 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-789 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-788 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-787 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-786 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-785 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-784 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-783 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-782 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-781 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-780 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-779 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-778 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-777 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-776 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-775 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-774 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-773 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-772 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-771 | CLOSED / stage:作废 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-770 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-769 | CLOSED / stage:作废 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-768 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-767 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-766 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-765 | OPEN / stage:分析 | 2026-11-04 | — | LEGACY_NO_FRAME, LEGACY_STALLED |
| BUG-764 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-763 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-762 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-761 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-760 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-759 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-758 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-757 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-756 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-755 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-754 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-753 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-752 | CLOSED / stage:关闭 | 2026-11-17 | — | LEGACY_NO_FRAME |
| BUG-751 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-750 | CLOSED / stage:关闭 | 2026-11-17 | — | LEGACY_NO_FRAME |
| BUG-749 | CLOSED / stage:关闭 | 2026-11-17 | — | LEGACY_NO_FRAME |
| BUG-748 | CLOSED / stage:关闭 | 2026-11-17 | — | LEGACY_NO_FRAME |
| BUG-747 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-746 | CLOSED / stage:关闭 | 2026-11-17 | — | LEGACY_NO_FRAME |
| BUG-745 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-744 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-743 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-742 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-741 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-740 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-739 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-738 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-737 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-736 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-735 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-734 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-733 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-732 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-731 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-730 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-729 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-728 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-727 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-726 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-725 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-724 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-723 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-722 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-721 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-720 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-719 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-718 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-717 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-716 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-715 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-714 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-713 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-712 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-711 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-710 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-709 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-708 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-707 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-706 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-705 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-704 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-703 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-702 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-701 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-700 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-699 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-698 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-697 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-696 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-695 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-694 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-693 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-692 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-691 | CLOSED / stage:作废 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-690 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-689 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-688 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-687 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-686 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-685 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-684 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-683 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-682 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-681 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-680 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-679 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-678 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-677 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-676 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-675 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-674 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-673 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-672 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-671 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-670 | CLOSED / stage:完成 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-669 | CLOSED / stage:作废 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-668 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-667 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-666 | CLOSED / stage:作废 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-665 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-664 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-663 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-662 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-661 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-660 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-659 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-658 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-657 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-656 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-655 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-654 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-653 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-652 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-651 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-650 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-649 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-648 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-647 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-646 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-645 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-644 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-643 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-642 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-641 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-640 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-639 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-638 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-637 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-636 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-635 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-634 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-633 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-632 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-631 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-630 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-629 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-628 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-627 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-626 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-625 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-624 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-623 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-622 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-621 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-620 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-619 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-618 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-617 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-616 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-615 | CLOSED / stage:关闭 | 2026-11-01 | — | LEGACY_NO_FRAME |
| BUG-614 | CLOSED / stage:关闭 | 2026-11-01 | — | LEGACY_NO_FRAME |
| BUG-613 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-612 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-611 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-610 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-609 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-608 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-607 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-606 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-605 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-604 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-603 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-602 | CLOSED / stage:关闭 | 2026-11-25 | — | LEGACY_NO_FRAME |
| BUG-601 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-600 | CLOSED / stage:关闭 | 2026-11-15 | — | LEGACY_NO_FRAME |
| BUG-599 | CLOSED / stage:关闭 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-598 | CLOSED / stage:关闭 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-597 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-596 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-595 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-594 | CLOSED / stage:作废 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-593 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-592 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-591 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-590 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-589 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-588 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-587 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-586 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-585 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-584 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-583 | CLOSED / stage:存疑 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-582 | CLOSED / stage:关闭 | 2026-11-06 | — | LEGACY_NO_FRAME |
| BUG-581 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-580 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-579 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-578 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-577 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-576 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-575 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-574 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-573 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-572 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-571 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-570 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-569 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-568 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-567 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-566 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-565 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-564 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-563 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-562 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-561 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-560 | CLOSED / stage:作废 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-559 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-558 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-557 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-556 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-555 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-554 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-553 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-552 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-551 | CLOSED / stage:作废 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-550 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-549 | CLOSED / stage:关闭 | 2026-10-31 | — | LEGACY_NO_FRAME |
| BUG-548 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-547 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-546 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-545 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-544 | CLOSED / stage:关闭 | 2026-11-02 | — | LEGACY_NO_FRAME |
| BUG-543 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-542 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-541 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-540 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-539 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-538 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-537 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-536 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-535 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-534 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-533 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-532 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-531 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-530 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-529 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-528 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-527 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-526 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-525 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-524 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-523 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-522 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-521 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-520 | CLOSED / stage:关闭 | 2026-11-28 | — | LEGACY_NO_FRAME |
| BUG-519 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-518 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-517 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-516 | CLOSED / stage:关闭 | 2026-11-12 | — | LEGACY_NO_FRAME |
| BUG-515 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-514 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-513 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-512 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-511 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-510 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-509 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-508 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-507 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-506 | CLOSED / stage:关闭 | 2026-10-29 | — | LEGACY_NO_FRAME |
| BUG-505 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-504 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-503 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-502 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-501 | CLOSED / stage:关闭 | 2026-11-11 | — | LEGACY_NO_FRAME |
| BUG-500 | CLOSED / stage:关闭 | 2026-11-11 | — | LEGACY_NO_FRAME |
| BUG-499 | CLOSED / stage:关闭 | 2026-11-11 | — | LEGACY_NO_FRAME |
| BUG-498 | CLOSED / stage:关闭 | 2026-11-11 | — | LEGACY_NO_FRAME |
| BUG-497 | CLOSED / stage:关闭 | 2026-11-11 | — | LEGACY_NO_FRAME |
| BUG-496 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-495 | CLOSED / stage:关闭 | 2026-11-11 | — | LEGACY_NO_FRAME |
| BUG-494 | CLOSED / stage:关闭 | 2026-11-11 | — | LEGACY_NO_FRAME |
| BUG-493 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-492 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-491 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-490 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-489 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-488 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-487 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-486 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-485 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-484 | CLOSED / stage:关闭 | 2026-10-28 | — | LEGACY_NO_FRAME |
| BUG-483 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-482 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-481 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-480 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-479 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-478 | CLOSED / stage:关闭 | 2026-10-28 | — | LEGACY_NO_FRAME |
| BUG-477 | CLOSED / stage:关闭 | 2026-10-28 | — | LEGACY_NO_FRAME |
| BUG-476 | CLOSED / stage:关闭 | 2026-10-28 | — | LEGACY_NO_FRAME |
| BUG-475 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-474 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-473 | CLOSED / stage:作废 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-472 | CLOSED / stage:关闭 | 2026-11-03 | — | LEGACY_NO_FRAME |
| BUG-471 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-470 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-469 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-468 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-467 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-466 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-465 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-464 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-463 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-462 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-461 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-460 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-459 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-458 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-457 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-456 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-455 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-454 | CLOSED / stage:关闭 | 2026-10-30 | — | LEGACY_NO_FRAME |
| BUG-453 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-452 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-451 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-450 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-449 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-448 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-447 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-446 | CLOSED / stage:作废 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-445 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-444 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-443 | CLOSED / stage:关闭 | 2026-10-28 | — | LEGACY_NO_FRAME |
| BUG-442 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-441 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-440 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-439 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-438 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-437 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-436 | CLOSED / stage:验证 | — | — | LEGACY_NO_FRAME |
| BUG-435 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-434 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-433 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-432 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-431 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-430 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-429 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-428 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-427 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-426 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-425 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-424 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-423 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-422 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-421 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-420 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-419 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-418 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-417 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-416 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-415 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-414 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-413 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-412 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-411 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-410 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-409 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-408 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-407 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-406 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-405 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-404 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-403 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-402 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-401 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-400 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-399 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-398 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-397 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-396 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-395 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-394 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-393 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-392 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-391 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-390 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-389 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-388 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-387 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-386 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-385 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-384 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-383 | CLOSED / stage:关闭 | 2026-11-20 | — | LEGACY_NO_FRAME |
| BUG-382 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-381 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-380 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-379 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-378 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-377 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-376 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-375 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-374 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-373 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-372 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-371 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-370 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-369 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-368 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-367 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-366 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-365 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-364 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-363 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-362 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-361 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-360 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-359 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-358 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-357 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-356 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-355 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-354 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-353 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-352 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-351 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-350 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-349 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-348 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-347 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-346 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-345 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-344 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-343 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-342 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-341 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-340 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-339 | CLOSED / stage:存疑 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-338 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-337 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-336 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-335 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-334 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-333 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-332 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-331 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-330 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-329 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-328 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-327 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-326 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-325 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-324 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-323 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-322 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-321 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-320 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-319 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-318 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-317 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-316 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-315 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-314 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-313 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-312 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-311 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-310 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-309 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-308 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-307 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-306 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-305 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-304 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-303 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-302 | CLOSED / stage:关闭 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-301 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-300 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-299 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-298 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-297 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-296 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-295 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-294 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-293 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-292 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-291 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-290 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-289 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-288 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-287 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-286 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-285 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-284 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-283 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-282 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-281 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-280 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-279 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-278 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-277 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-276 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-275 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-274 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-273 | CLOSED / stage:方案评审 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-272 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-271 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-270 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-269 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-268 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-267 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-266 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-265 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-264 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-263 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-262 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-261 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-260 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-259 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-258 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-257 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-256 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-255 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-254 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-253 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-252 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-251 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-250 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-249 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-248 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-247 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-246 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-245 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-244 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-243 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-242 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-241 | CLOSED / stage:作废 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-240 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-239 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-238 | CLOSED / stage:作废 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-237 | CLOSED / stage:作废 | 2026-11-05 | — | LEGACY_NO_FRAME |
| BUG-236 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-235 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-234 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-233 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-232 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-231 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-230 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-229 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-228 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-227 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-226 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-225 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-224 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-223 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-222 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-221 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-220 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-219 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-218 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-217 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-216 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-215 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-214 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-213 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-212 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-211 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-210 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-209 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-208 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-207 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-206 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-205 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-204 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-203 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-202 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-201 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-200 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-199 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-198 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-197 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-196 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-195 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-194 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-193 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-192 | CLOSED / stage:作废 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-191 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-190 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-189 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-188 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-187 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-186 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-185 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-184 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-183 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-182 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-181 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-180 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-179 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-178 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-177 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-176 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-175 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-174 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-173 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-172 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-171 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-170 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-169 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-168 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-167 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-166 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-165 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-164 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-163 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-162 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-161 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-160 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-159 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-158 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-157 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-156 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-155 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-154 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-153 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-152 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-151 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-150 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-149 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-148 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-147 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-146 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-145 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-144 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-143 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-142 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-141 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-140 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-139 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-138 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-137 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-136 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-135 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-134 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-133 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-132 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-131 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-130 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-129 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-128 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-127 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-126 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-125 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-124 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-123 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-122 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-121 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-120 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-119 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-118 | CLOSED / stage:作废 | — | — | LEGACY_NO_FRAME |
| BUG-117 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-116 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-115 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-114 | CLOSED / stage:关闭 | 2026-11-10 | — | LEGACY_NO_FRAME |
| BUG-113 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-112 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-111 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-110 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-109 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-108 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-107 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-106 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-105 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-104 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-103 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-102 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-101 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-100 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-099 | CLOSED / stage:关闭 | 2026-11-26 | — | LEGACY_NO_FRAME |
| BUG-098 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-097 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-096 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-095 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-094 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-093 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-092 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-091 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-090 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-089 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-088 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-087 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-086 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-085 | CLOSED / stage:关闭 | 2026-12-26 | — | LEGACY_NO_FRAME |
| BUG-084 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-083 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-082 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-081 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-080 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-079 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-078 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-077 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-076 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-075 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-074 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-073 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-072 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-071 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-070 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-069 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-068 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-067 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-066 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-065 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-064 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-063 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-062 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-061 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-060 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-059 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-058 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-057 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-056 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-055 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-054 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-053 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-052 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-051 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-050 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-049 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-048 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-047 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-046 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-045 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-044 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-043 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-042 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-041 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-040 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-039 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-038 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-037 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-036 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-035 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-034 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-033 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-032 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-031 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-030 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-029 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-028 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-027 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-026 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-025 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-024 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-023 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-022 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-021 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-020 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-019 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-018 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-017 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-016 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-015 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-014 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-013 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-012 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-011 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-010 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-009 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-008 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-007 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-006 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-005 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-004 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-003 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-002 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-001 | CLOSED / stage:关闭 | — | — | LEGACY_NO_FRAME |
| BUG-801 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-800 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-799 | CLOSED / stage:作废 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-798 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-797 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-796 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
| BUG-795 | CLOSED / stage:关闭 | 2026-11-04 | — | LEGACY_NO_FRAME |
