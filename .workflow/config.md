# Workflow Config

- **Project**: SinPersonalSpace (Yozora)
- **Default Track**: Track 2（已有项目迭代）
- **Branch Strategy**: `main`（Sin 明确确认直接在 `main` 推进以保留本地数据，未获放行前禁止推送与部署）
- **Production Red Line**: 未经 Sin 明确放行，禁止推送 `origin/main`，禁止部署 `yozora-vps` (`sin6626.me`)，禁止对线上 Core 执行 `--prod` 安装、上传图床或写操作

## Models

- **Main Agent**: `antigravity/gemini-4-neon-xhigh`
- **UI Agent** (`--keep-open`): `claude/claude-opus-5-5` (`--effort xhigh`)
- **Reviewer Agent**: `antigravity/gemini-4-carbon-high`
- **Sweep Agent** (fresh each run): `antigravity/gemini-4-neon-xhigh`
- **Advisor Agent** (fresh each run): `claude/claude-fable-5-2` (`--effort high`)
- **Benchmark Agent** (optional, fresh each run): `antigravity/gemini-4-neon-xhigh`

## UI 禁碰核心功能清单（Protected Core Flows）

- [ ] 页头夜航岛 (`apps/web/components/site-header.tsx`) 与 `owner-presence` (`apps/web/components/owner-presence.tsx`) 既有滚动节奏、悬浮卡片、读屏描述和胶囊光圈逻辑
- [ ] 首页 `HomeHero` (`apps/web/components/home-hero.tsx`) 丛雨 (`hero.mascot`)、`HeroShadow`、社交图标、点赞订阅交互与蜂群开场 (`home-swarm-intro.tsx`)
- [ ] 博文、手记与关于页的 Suzuri (Plate) 与 Markdown 正文渲染，以及目录 (`article-toc.tsx`) 与阅读工具栏 (`article-actions.tsx`) 导航
- [ ] 小本子 `/notebook` (`apps/web/components/notebook-book.tsx`、`apps/web/components/notebook.css`) 桌面双页与移动端翻页动画（含 `isolation: isolate` 与 `.notebook-phone-tabs`）
- [ ] 后台 `mx-admin` (`apps/admin`) 登录鉴权、Suzuri 编辑器与草稿自动保存

## 仓库验证与提交基线

- **提交规范**: Conventional Commits，提交说明使用英文（与 `AGENTS.md` 一致，2026-10-29 起；更早的中文历史提交不改写），个人项目不附加 `Co-Authored-By: Claude`。
- **静态验证**: `pnpm verify`、`pnpm lint`、`pnpm typecheck`。
- **端到端验证**: T04 开工前记录全量 `pnpm e2e` 基线，T06 跑全量 `pnpm e2e` 要求相对基线零新增失败；必验视口覆盖 `1920x991`、`1440x900`、`1280x800`、`1024x768`、`768x1024`、`390x844`、`360x780`。
- **构建规程**: dev 运行时不跑 `next build`；执行 `pnpm build` 前先停 dev，启 `node scripts/dev.mjs --core-only` 并配置 `MIX_SPACE_API_URL` 构建，完成后恢复环境。
- **开源主题边界**: 久遠真私有伴侣画稿不提交进公开 Git 仓库，延续 `theme/yozora` 片段开关与 R2 图床分发模式。
- **选定的设计基线（Taste Anchors）**: Yozora 既有「熄灯以后」设计系统 (`apps/web/app/globals.css`) 与页头 `owner-presence` 克制交互。
