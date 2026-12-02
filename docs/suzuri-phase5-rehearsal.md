# Yozora × `@suzuri/editor@0.1.0`（`Suzuri@919381b`）隔离克隆库演练报告（Human Gate #1）

- **日期**：2026-12-03
- **分支 / 基线**：`sin6626/yozora-suzuri-main-agent`（T05 提交 `980e899`，包版本 `@suzuri/editor@0.1.0`，打包自 `Suzuri@919381b` 于 `vendor/suzuri-editor-0.1.0-919381b.tgz`，schema fingerprint `fnv1a64:75d7419e75152a18`）
- **阶段边界**：Phase 0–3 完成，停在 **Human Gate #1**；未合并 `main`、未触碰生产环境、未写入日常数据库。

---

## 1. 隔离边界与日常库零写入证明

- **源库（只读克隆）**：将 `/Users/sin/Documents/Project/SinProject/ShrioRenovation/.local/mongo` 只读复制至临时工作目录后，通过临时端口 `27030` 执行 `mongodump --db shrio-import-20261014` 导出 11.8 MB 归档，再 `mongorestore --drop` 至隔离库 `sinpersonalspace-verify`（`127.0.0.1:27029`，共恢复 **4,109** 篇文档，0 失败）。
- **日常库零写入校验**：演练前后对 `/Users/sin/Documents/Project/SinProject/ShrioRenovation/.local/mongo` 目录全部 361 个文件执行 `name:size:mtimeMs` SHA-256 指纹核对，前后完全一致：`a07a016daa9b5774a1d40e1e9464e95f9fc9df8b493727873073ded2f8a04c2b`（**0 写入**）。
- **机审凭据（零文件进入 git 工作区）**：
  - `/Users/sin/.orca/bots/x/scratch/yozora-phase5-rehearsal/daily-db-integrity.json`（日常库演练前后 SHA-256 对比凭据）
  - `/Users/sin/.orca/bots/x/scratch/yozora-phase5-rehearsal/live-route-audit.json`（全部 11 条迁移后公开路由 + `/feed.xml` 的 HTTP 200 / `.suzuri-root` / 0 降级 / 0 泄露 / 0 控制台与页面错误审计）
  - `/Users/sin/.orca/bots/x/scratch/yozora-phase5-rehearsal/rollback-verification.json`（5 个迁移作用域集合全部 146/146 篇文档，占全库 4,109 篇文档；写前 vs 回滚后 EJSON SHA-256 校验凭据）
  - `/Users/sin/.orca/bots/x/scratch/yozora-phase5-rehearsal/rehearsal-backup.json`（68 篇文档严格 EJSON 备份）

---

## 2. 迁移前 `--dry-run` 与隔离 `--write` 精确统计

在隔离库 `sinpersonalspace-verify`（`MIX_SPACE_MEDIA_ROOT=/Users/sin/Documents/Project/SinProject/SinPersonalSpace/.local/media`）上先执行 `--dry-run`，再执行 `--write`：

| 集合 | 库内总文档 | 原 Lexical 数 | `--dry-run` 可转 (`converted`) | `--dry-run` 阻挡 (`blocked`) | `--write` 实际写入 | 写后格式分布 |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| `posts` | 13 | 6 | 4 | 2 | 4 篇（4 单元写入，2 跳过） | `plate: 4`, `markdown: 7`, `lexical: 2` |
| `notes` | 9 | 6 | 6 | 0 | 6 篇（6 单元写入，0 跳过） | `plate: 6`, `markdown: 3` |
| `pages` | 3 | 1 | 1 | 0 | 1 篇（1 单元写入，0 跳过） | `plate: 1`, `markdown: 2` |
| `ai_translations` | 73 | 37 | 32 | 5 | 32 篇（32 单元写入，5 跳过） | `plate: 32`, `markdown: 36`, `lexical: 5` |
| `drafts` | 48 | 33 根 / 34 含 Lexical | 49 项（21 根 + 28 历史快照） | 379 项（12 根 + 367 历史快照） | 25 篇（49 单元写入，379 跳过） | `plate: 21`, `markdown: 15`, `lexical: 12` |
| **合计** | **146** | **83 根** | **92 单元** | **386 单元** | **68 篇文档（92 单元写入，386 跳过；全部 `status: applied`）** | 0 冲突 / 0 失败 |

### 重点文档逐项说明（供 Human Gate #1 决策）

1. **页面《关于我》**（`69e6499120bb1216d844d8df`，`/about`）：**无损自动转换 (`converted`)**。文字颜色（蓝色 `Sin`）、删除线、缩进与链接 100% 保留，3 篇多语言 AI 译文同步转换为 `plate` 并刷新 `hash`。
2. **文章《首屏页（Shouping）》**（`6ab673938924eb171202bd76`）：**无损自动转换 (`converted`)**。文内 1 处 `type: "tab"` 为 Lexical 普通行内制表符节点（`TabNode`，无 `tabs`/`panels` 多标签面板），已按文本制表符无损保留；`callout`、公式、代码块与 14 项 TOC 目录正常呈现。
3. **文章《【FRP + Vite 踩坑记录】...》**（`6a846ee28924eb171201746c`）及其 3 篇 AI 译文 + 对应草稿：**显式阻挡 (`blocked`)**，保留 `lexical` 原样。
   - 原因：`$.root.children[6]: code contains rich children`（Lexical 代码块内部嵌套了富文本子节点，非纯文本代码）。
   - **待站长决策**：后续可在后台手动修复该代码块为纯文本后再迁，或暂保留 `lexical` 渲染。
4. **演示文章《富文本组件对照：后台编辑器与博客前台》**（`6acf455f5df8906e0e6f57f0`，`rich-text-components-20261014`）及其 2 篇 AI 译文 + 对应草稿：**显式阻挡 (`blocked`)**，保留 `lexical` 原样。
   - 原因：包含 6 项 Suzuri 54 有意不支持的旧格式——`nested-doc@$.root.children[93]`、文本大小写格式（`uppercase`/`lowercase`/`capitalize`）、行内 `font-size`、`tablecell.verticalAlign`。（同文中的 `tab`、`code-snippet`、`excalidraw`、`comment`→`authorNote`、`spoiler`、`gallery`、`mermaid`、`katex-block` 均已通过转换器识别支持。）
   - **待站长决策**：作为组件对照演示文，可选择保留旧文、或用新版 `SUZURI_SAMPLE_DOCUMENT` 替换/另起演示文。
5. **草稿历史快照保护（FM-7）**：`drafts` 中 10 篇根正文与绝大部分历史全量快照命中 `protectedBases(history)`（被差量/引用版本依赖为恢复基底），均按设计保持 `lexical` 不破坏历史回溯链。

---

## 3. 写前 `/debug/plate-migration` 全矩阵对比与写后线上审计

使用 `ego-browser`（`Sin (Chrome)` `Profile 6`）在隔离测试栈（`http://127.0.0.1:2523`，Core `2533`，Mongo `27029`）执行完整视觉对比与逐路由审计，全部 **56 张截图**保存于 `/Users/sin/.orca/bots/x/scratch/yozora-phase5-rehearsal/`：

- **写前 `/debug/plate-migration` 全矩阵截图（共 53 张 = 1 张索引 + 全部 13 篇 Lexical 公开文档 × 4 组合 `1920×991` & `390×844` × Light & Dark）**：
  - 布局说明：桌面端 `1920×991` 展示左右并排的 Lexical（Haklex）vs Plate（Suzuri）对比；移动端 `390×844` 下 `/debug/plate-migration` 将 Lexical 垂直堆叠于 Plate 之上，因此首屏手机截图验证转换报告头部、响应式垂直堆叠与无横向溢出（Plate 列位于折叠下方），移动端 Plate 正文渲染由同目录下的 `t03-mobile-light.png`、`t03-mobile-dark.png` 及写后 `live-route-audit.json` 验证。
  - 索引总览：`t06-compare-index-light.png`
  - 《关于我》（`page`）：`t06-compare-about-{light,dark,mobile,mobile-dark}.png`
  - 《首屏页 Shouping》（`post`，含行内 `TabNode`）：`t06-compare-shouping-tab-{light,dark,mobile-light,mobile}.png`
  - 《FRP + Vite 踩坑记录》（`post`，`blocked`）：`t06-compare-frp-blocked.png`、`t06-compare-frp-blocked-{dark,mobile-light,mobile-dark}.png`
  - `rich-text-components-20261014`（`post`，`blocked`）：`t06-compare-demo-blocked.png`、`t06-compare-demo-blocked-{dark,mobile-light,mobile-dark}.png`
  - 其余 3 篇 Lexical 文章（`post-react-vue`、`post-view-transitions`、`post-plate-v1-v2`）：每篇 `t06-compare-<key>-{light,dark,mobile-light,mobile-dark}.png`（12 张；桌面图并排对比、手机首屏图验证垂直堆叠）
  - 全部 6 篇 Lexical 手记（`note-1` .. `note-6`）：每篇 `t06-compare-<key>-{light,dark,mobile-light,mobile-dark}.png`（24 张；桌面图并排对比、手机首屏图验证垂直堆叠）
- **写后全部 11 条迁移公开路由 + `/feed.xml` 审计（详见 `live-route-audit.json`，附 3 张 live 截图 `t06-live-{about-light,shouping-dark,view-transitions-light}.png`）**：
  - 覆盖 4 篇已迁文章 + 6 篇已迁手记（`/notes/2,6,7,8,9,10`）+ 页面 `/about`：`allHttp200: true`、`allSuzuriRoot: true`、`zeroArticleBodyFallback: true`、`zeroLeaks: true`、`zeroConsoleErrors: true`、`zeroPageErrors: true`。
  - `/feed.xml`：`httpStatus: 200`（396,841 bytes，含 `suzuri-` HTML，0 泄露）。

---

## 4. 5 秒字节级 EJSON 回滚证明

针对 `/Users/sin/.orca/bots/x/scratch/yozora-phase5-rehearsal/rehearsal-backup.json` 执行完整回滚（详见 `rollback-verification.json`）：

- **`rollback-plate-migration.mjs --dry-run`**：`count: 68, skippedCount: 0, durationMs: 40`
- **`rollback-plate-migration.mjs --write --bust-cache --redis redis://127.0.0.1:6391`**：
  - `count: 68, skippedCount: 0, durationMs: 155`（**0.155s**，远优于 `<= 5s` 目标；隔离 Redis `mx:api_cache_generation` 递增）。
- **迁移作用域 5 集合全部 146 篇文档回滚后字节级 SHA-256 核对**（全库 4,109 篇文档中纳入迁移作用域的 `posts` 13 + `notes` 9 + `pages` 3 + `ai_translations` 73 + `drafts` 48 = 146 篇，其余非富文本集合未触碰）：
  - `managedMatches: 146 / 146`（**100%**）
  - `fullMatches: 146 / 146`（**100%**，`diffs: []`，含全部 37 篇 AI 译文 `hash`/`sourceBlockSnapshots`、草稿 `history` 与缺失字段原样复原）。

---

## 5. 全量验证门与资源清理

| 验证项 | 结果 |
| --- | --- |
| `node scripts/verify-haklex-patches.mjs` | PASS（12 包 / 19 实例 / 3 rich-editor / 62 JS/MJS 无重复导出） |
| `pnpm typecheck` & `pnpm typecheck:core` | PASS |
| `pnpm lint` | PASS（0 errors，14 个既有 `swarm-cursors.js` warnings） |
| `pnpm --filter mx-admin exec tsc --noEmit` & `pnpm --filter mx-admin build` | PASS（注：Admin TS 5.x 不支持 `--ignoreDeprecations 6.0` 参数） |
| `pnpm --filter @mx-space/core bundle` | PASS |
| Core Vitest (`vitest.content.config.mts`) | 15/15 本仓适用套件 **380/380 tests PASS**（含 `plate-content.spec.ts` 25/25、`plate-guest-sanitization.spec.ts` 10/10、`link-meta.spec.ts` 63/63）；其余 3 个上游遗留测试（`content-contract`/`legacy-quote`/`lexical-projection`）硬编码引用外部 `../../../../../shiro/...` 路径，属既有 monorepo 遗留项 |
| `pnpm verify`（全部 53 项脚本含 `verify-migrate-lexical-to-plate`、`verify-rollback-plate-migration`） | PASS |
| 资源清理 | `ego-browser` 任务空间已调用 `task.finish({ keep: [] })` 关闭；隔离栈已停止，端口 `2523/2533/27029/6391/9529` 全部释放 |
