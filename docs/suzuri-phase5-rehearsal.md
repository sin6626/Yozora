# Yozora × `@suzuri/editor@0.1.0`（`Suzuri@e72000b`）隔离克隆库演练报告（Human Gate #1，第二轮）

- **日期**：2026-12-03（包已于 2026-12-06 升至 `e72000b`）
- **分支**：`main`，包 `vendor/suzuri-editor-0.1.0-e72000b.tgz`（自 `921d360` → `3d0cc8e` → `c03735c` → `3c87591` 升级至 `e72000b`，三个应用的 schema fingerprint 保持 `fnv1a64:75d7419e75152a18`）
- **样式、高亮与交互更新（`3d0cc8e` → `c03735c` → `3c87591` → `e72000b`）**：Human Gate #1 放行后，Suzuri 列表间距调优合入 `Suzuri/main@3d0cc8e`（`--suzuri-list-gap` 从 `0.375em` 调至 `0.625em`，引用/提示框/表格/脚注内为 `0.375em`；嵌套列表后接顶级列表项或正文段保留完整 `--suzuri-paragraph-gap` 段距，编辑端与静态读端共用同一条规则），于 `Suzuri/main@c03735c` 补齐 Vue / Svelte / Astro 代码块高亮（零新增依赖），于 `Suzuri/main@3c87591` 修复标签内高亮 token 颜色并补充暗色代码块滚动条样式，再于 `Suzuri/main@e72000b` 合并 Wave 1/2 交互与样式修复（安全聚焦与冷点击防跳顶、卡片固定工具栏单行收敛、可滚动 `DialogBody` 弹窗、媒体嵌卡选中与工具栏外链打开、脚注单击预览、外链图标与尾部箭头防断行粘连、表格拖拽手柄上移），已重新打包并复跑全套门禁。
- **边界**：没合并 `main`，没碰生产，没写日常库。
- 截图、样式对比和问题清单在 `/Users/sin/.orca/bots/x/scratch/yozora-track2-verify/report.md`，机审凭据在 `/Users/sin/.orca/bots/x/scratch/yozora-phase5-rehearsal/`。

## 1. 迁移结果（隔离库 `sinpersonalspace-verify`，5 个集合共 146 篇）

| 集合 | Lexical | 迁移 | 被阻挡 |
| --- | ---: | ---: | --- |
| `posts` | 6 | 5 | 1（组件演示文） |
| `notes` | 6 | 6 | 0 |
| `pages` | 1 | 1 | 0 |
| `ai_translations` | 37 | 35 | 2（组件演示文的英、日译文） |
| `drafts` | 33 | 26 篇里的 22 份正文和 29 份历史快照 | 11 份正文和 366 份快照（见下） |

一共写入 73 篇文档（98 处），0 冲突。草稿里被其他版本依赖的正文和快照按设计保留 Lexical：迁移前后能恢复的历史版本都是 2834 个，恢复不了的都是同样的 78 个（原数据最老的版本就残缺）。

- **《FRP + Vite 踩坑记录》和它的 3 份译文能迁了。** 原因是从聊天页面粘贴来的代码块：外层代码块里放着语言名文字（`powershell`）和另一个代码块。现在语言名成为代码块语言，代码逐字保留；列表项里的代码块放到该项文字下面，编号 1–4 连续。
- **正文开头的空段落、空标题会去掉**（《React 对比 Vue》顶上原来空出约 146px），段落和代码末尾看不见的换行也去掉。都记在报告的 `warnings` 里。
- **仍被阻挡的只有《富文本组件对照》**（`6acf455f5df8906e0e6f57f0`）及其译文、草稿：含 Suzuri 没有的嵌套文档 `nested-doc`，另有大小写转换、`font-size`、单元格垂直对齐。真实文章都没有用到这些格式。

## 2. 写后巡检（`live-route-audit.json`）

12 个迁移后的公开页面、FRP 英文版和首页：全部 200，正文都由 Suzuri 渲染，0 处退回 Markdown、0 泄露、0 坏图、0 控制台错误；`/feed.xml` 200。

## 3. 回滚（`rollback-verification.json`）

回滚 73 篇用时 0.312 秒；146/146 篇与迁移前的 EJSON SHA-256 完全一致。隔离库现在停在迁移前的状态。

## 4. 日常库

开工前和收工后的指纹相同（`c7c6777d…`，361 个条目）。第一轮记录的 `a07a016d…` 在开工前已经过期：站长的日常开发环境当天运行到 13:41，文件时间变了（`daily-db-integrity.json`）。

## 5. 复现

```bash
node scripts/dev.mjs --test --with-admin   # 隔离环境：2523 / 2533 / 9529
pnpm e2e:plate                             # 前台渲染 + 前后台样式逐块一致
node scripts/migrate-lexical-to-plate.mjs --mongo mongodb://127.0.0.1:27029 --db sinpersonalspace-verify --report <目录> --write
node scripts/rollback-plate-migration.mjs --mongo mongodb://127.0.0.1:27029 --db sinpersonalspace-verify --backup <backup.json> --write --bust-cache --redis redis://127.0.0.1:6391
```

> Phase 5 已彻底拆除 `@haklex/*` / `lexical` 依赖与 13 个补丁（仅保留 `patches/next@16.4.2.patch`），原 `verify-haklex-patches.mjs` 已移除；重装依赖沿用 `pnpm install --config.side-effects-cache=false`。
