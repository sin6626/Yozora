import { Suspense } from "react";
import type { Metadata } from "next";
import { createEnvelope } from "@suzuri/editor/schema";
import Link from "@/components/locale-provider";
import { notFound } from "next/navigation";
import ArticleBody from "@/components/article-body";
import { ChatStream, toMessages } from "@/components/comment-chat";
import CommentChatPanel from "@/components/comment-chat-panel";
import { CommentList, type Thread } from "@/components/comments";
import "@/components/article-actions.css";
import BlogNavigation from "@/components/navigation-menu";
import { MurmurStream } from "@/components/murmur-list";
import { NotebookVolume } from "@/components/notebook-list";
import NoteUnlock from "@/components/note-unlock";
import type { NotebookEntry } from "@/lib/notebook";
import { NoteBanner, NoteCover } from "@/components/note-extras";
import "@/components/post-detail.css";
import SubscribeForm from "@/components/subscribe-form";
import { getApiUrl } from "@/lib/config";
import SocialIconsPreview from "./social-icons";
import HomePanelPreviews from "./home-panel-preview";
import HeroEntrancePreview from "./hero-entrance";
import { OpenSearchButton } from "@/components/command-search";
import SkyMenu, { SkyPanel } from "@/components/sky-menu";
import { ActiveFilter } from "@/components/list-filters";
import PageLoading from "@/components/page-loading";
import { ProjectCard } from "@/components/project-list";
import { LinkCards } from "@/components/friend-list";
import type { CSSProperties } from "react";
import StyleGuide from "./style-guide";
import IslandButtons from "./island-buttons";
import BrandTickerPreview from "./brand-ticker";
import SaySkyPreview from "./say-sky-preview";
import ThinkingPreview from "./thinking-preview";
import ToastButtons from "./toast-buttons";
import CompanionPreview from "./companion-preview";
import YuujinchouLive2DPreview from "./yuujinchou-live2d-preview";
import YuujinchouFallbackPreview from "./yuujinchou-states-preview";
import YuujinchouSeal from "@/components/yuujinchou-seal";
import { YuujinchouState } from "@/components/yuujinchou-states";
import { getSiteContent } from "@/lib/blog-data";

// 评论悬浮窗的示例消息（不读库）
const sampleComment = (id: string, author: string, text: string, created: string, extra: Partial<Thread> = {}) => ({
  id, author, text, created, avatar: "", url: "", location: "江苏", pinned: false, deleted: false, parentId: null, owner: false, ...extra,
});
const sampleChat: Thread[] = [
  { ...sampleComment("c1", "路过的星星", "读到白板那一节停下来试了一下，`Excalidraw` 嵌进来居然能拖动！", "2026-10-27T13:20:00Z"), replies: [
    sampleComment("c2", "Sin", "能拖的，只是不会保存～", "2026-10-27T14:02:00Z", { owner: true, parentId: "c1" }),
    sampleComment("c3", "路过的星星", "懂了，谢谢站长", "2026-10-28T01:10:00Z", { parentId: "c2" }),
  ] },
  { ...sampleComment("c4", "夜猫子", "这条评论被作者删掉了", "2026-10-28T15:40:00Z", { deleted: true }), replies: [] },
  { ...sampleComment("c5", "Moon", "目录跳转好丝滑。\n\n- 第一点\n- 第二点", "2026-10-29T06:30:00Z", { pinned: true }), replies: [] },
  { ...sampleComment("c6", "写 Markdown 的人", `## 完整 Markdown\n\n~~删掉~~ **加粗** \`code\` <b>原始 HTML 只显示成文字</b> [链接](https://example.com)\n\n> 引用一句\n\n| 名 | 值 |\n| - | - |\n| 月亮 | 🌙 |\n\n![月亮](${getApiUrl()}/objects/avatar/Sin.jpg)\n\n![坏图](javascript:alert(1))`, "2026-10-30T12:00:00Z"), replies: [] },
];

export const metadata: Metadata = { title: "调试" };

// 碎碎念的示例（不读库）：同一天连着几句、带图（40% 与默认 100%）、行内代码和链接，以及跨年的一天
const sampleImage = `${getApiUrl()}/objects/avatar/Sin.jpg`;
const sampleMurmurs = [
  { id: "m1", content: `Container Query 容器查询：按父容器的宽度来写响应式。\n\n![](${sampleImage} "w=40%")`, created: "2026-10-29T14:20:00Z", modified: null },
  { id: "m2", content: "`field-sizing: content` 能让文本框跟着内容长高，不用 JS。", created: "2026-10-29T13:05:00Z", modified: "2026-10-29T13:30:00Z" },
  { id: "m3", content: "今天好困。读取脚本要放在 <head> 里，<b>这里不会加粗</b>", created: "2026-10-29T12:00:00Z", modified: null },
  { id: "m4", content: `两张图：第一张没写宽度就是 100%，点开可以左右切换。\n\n![](${sampleImage})\n\n![第二张](${sampleImage}?2 "w=30%")`, created: "2026-10-27T15:00:00Z", modified: null },
  { id: "m5", content: "跨年的那一天会写上年份。[MDN](https://developer.mozilla.org)", created: "2025-12-31T15:00:00Z", modified: null },
];

// 真的小本子示例（不读 KuonShin 源）：覆盖单图、四格、长竖条漫（1×3 真实比例 PNG）、跨年日期与写不下一页的长文字
const sampleStripPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAADCAIAAADdv/LVAAAAFElEQVR4nGNICGlgmFK1geHEhlsAGt4FRcFK/8QAAAAASUVORK5CYII=";
const sampleNotebookEntries: NotebookEntry[] = [
  {
    id: "debug-long-text",
    publishedAt: "2026-11-30T21:40:00+08:00",
    tags: ["复盘"],
    content: Array.from({ length: 6 }, (_, n) => `第 ${n + 1} 段。一页写不下的时候，字会接着写到下一页，不会缩小，也不会在纸里多出一条滚动条；横线一直在每行字的脚下。`).join("\n\n"),
    images: [],
  },
  {
    id: "debug-comic-4",
    publishedAt: "2026-11-30T14:20:00+08:00",
    tags: ["四格漫画", "复盘"],
    content: "四格漫画示例：字少，第一张贴在字下面，其余一页一张。",
    images: [1, 2, 3, 4].map((n) => ({ path: `debug/comic-${n}.webp`, hash: `1111000${n}`, width: 1200, height: 630, alt: `第 ${n} 格` })),
  },
  {
    id: "debug-strip-1",
    publishedAt: "2026-11-30T11:05:00+08:00",
    tags: ["竖条漫"],
    content: "单张长竖条漫（高宽比 3:1）：贴在纸上时按高度缩小，点开灯箱纵向滑读。含**中文标点加粗（示例）**、行内代码 `revalidateTag`、站内[文章](/posts)链接与原始 HTML 转义 `<b>纯文本</b>`。",
    images: [{ path: "debug/strip.png", hash: "22220001", width: 400, height: 1200, alt: "长竖条漫示例" }],
  },
  {
    id: "debug-no-size",
    publishedAt: "2026-11-30T09:30:00+08:00",
    tags: ["没写宽高"],
    content: "索引里没写宽高的两张图：读出来以后按真实比例贴，竖图贴在字下面也不变成方框，横图另起一页。",
    images: [
      { path: "debug/no-size-tall.png", hash: "44440001", alt: "没写宽高的竖图" },
      { path: "debug/no-size-wide.png", hash: "44440002", alt: "没写宽高的横图" },
    ],
  },
  {
    id: "debug-single-1",
    publishedAt: "2025-12-31T23:10:00+08:00",
    tags: ["日常"],
    content: "跨年单图示例。[MDN](https://developer.mozilla.org)",
    images: [{ path: "debug/single.png", hash: "33330001", width: 1200, height: 630, alt: "常规单图示例" }],
  },
];
const sampleNotebookSrcs: Record<string, readonly string[]> = {
  "debug-comic-4": ["/api/og", "/api/og", "/api/og", "/api/og"],
  "debug-strip-1": [sampleStripPng],
  "debug-single-1": ["/api/og"],
  "debug-no-size": [sampleStripPng, "/api/og"],
};

// 富文本加粗示例（不读库）：同一句话一行正文、一行加粗
const boldSample = "而且早在大二下的时候我就问过班主任能不能请假";
const sampleBoldPlate = JSON.stringify(
  createEnvelope({
    children: [
      { type: "paragraph", children: [{ text: "下面两段比较正文和加粗。" }] },
      { type: "paragraph", children: [{ text: boldSample }] },
      { type: "paragraph", children: [{ text: boldSample, bold: true }] },
    ],
  }),
);

const sampleMarkdown = `## 二级标题

正文段落，包含[链接](/posts)和行内代码 \`revalidateTag\`。

### 三级标题

- 无序列表项
- 第二项

1. 有序列表项
2. 第二项

> 引用内容

\`\`\`ts
export const answer = 42;
\`\`\`

| 列 A | 列 B |
| --- | --- |
| 单元格 | 单元格 |
`;

// 仅开发环境：集中展示平时很难看到的组件状态，样式和真实页面共用。
// 作品进场示例：八张卡，看斜对角波浪（本地真实作品只有两张）
const sampleProjects = ["星图", "夜航岛", "小火箭", "碎碎念", "金句卡片", "月相", "星井", "跃迁门"].map((name, index) => ({
  id: `sample-${index}`,
  created: `2026-${String(10 - (index % 9)).padStart(2, "0")}-01T08:00:00.000Z`,
  name,
  description: "示例作品，用来看进场动画。",
  nameLang: undefined,
  descriptionLang: undefined,
  avatar: undefined,
  projectUrl: "https://example.com",
  previewUrl: undefined,
  docUrl: undefined,
}));

// 友链进场示例：十二个朋友，看卡片依次弹上来（本地真实友链只有两个）
const sampleFriends = ["织女", "牛郎", "天狼", "北斗", "参商", "启明", "长庚", "辰星", "荧惑", "岁星", "太白", "镇星"].map((name, index) => ({
  id: `friend-sample-${index}`,
  name,
  url: "https://example.com",
  avatar: "",
  description: "示例友链，用来看进场动画。",
}));

// 伴侣预览要的图集地址在后台 theme/yozora.companion（没配置是 null，预览改读本机 .local）
async function CompanionPreviewSource() {
  const { companion } = await getSiteContent();
  return <CompanionPreview configured={companion} />;
}

export default function DebugPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <>
      <header className="page-heading">
        <h1>调试</h1>
        <p className="post-meta">仅开发环境可见：设计系统的样式指南，以及平时不容易看到的组件状态。</p>
      </header>
      <div className="post-list-content">
        <ul className="debug-sections">
          <li>
            <StyleGuide />
            <Link href="/debug/suzuri">Suzuri 富文本与实况图预览</Link>
          </li>
          <li>
            <h2>导航菜单</h2>
            <p className="post-meta">navigation.tsx 的加载占位</p>
            <p className="navigation-message" role="status">正在读取导航…</p>
            <p className="post-meta">navigation-menu.tsx 的三种状态，悬停“首页”“更多”查看面板（面板数据读取失败时，文章、手记、时间线退回普通链接）</p>
            <p className="post-meta">读取中</p>
            <BlogNavigation state={{ status: "loading" }} />
            <p className="post-meta">读取失败</p>
            <BlogNavigation state={{ status: "error" }} />
            <p className="post-meta">没有页面、面板数据读取失败</p>
            <BlogNavigation state={{ status: "ready", pages: [], panels: null, socials: [] }} />
          </li>
          <li>
            <h2>文章列表</h2>
            <p className="post-meta">post-list.tsx 的读取失败</p>
            <p className="post-list-content" role="alert">文章读取失败。<Link href="/debug">重试</Link></p>
            <p className="post-meta">post-list.tsx 的空列表</p>
            <p className="post-empty">还没有已发布的文章。</p>
            <p className="post-empty">这个分类下还没有已发布的文章。</p>
          </li>
          <li>
            <h2>首页</h2>
            <p className="post-meta">home-latest.tsx 单块读取失败与无内容（加载占位见下面“读取中”）</p>
            <p className="post-empty" role="alert">最新文章读取失败，请稍后刷新。</p>
            <p className="post-empty">暂无内容。</p>
          </li>
          <li>
            <h2>出错兜底页</h2>
            <p className="post-meta">app/[locale]/error.tsx：页面渲染出错时显示，保留页头和页脚，有重试和回首页。打开下面这页会故意抛错（生产环境 404）；根布局出错时的 app/global-error.tsx 在浏览器里不好触发，由 scripts/verify-global-error.mjs 直接渲染检查</p>
            <p><Link href="/debug/crash">打开会出错的页面</Link></p>
          </li>
          <li id="debug-page-loading">
            <h2>读取中</h2>
            <p className="post-meta">page-loading.tsx：各页面 Suspense 的读取占位，往上飞的小火箭 + Innei 首页那句话（读屏念“正在读取…”），一出现就淡入（0.25 秒），十秒还没读完露出“重试”。页面里铺满页头以下一屏，这里一样（首页第一屏下面不用它，只留空白）</p>
            <PageLoading />
          </li>
          <li>
            <h2>搜索与筛选</h2>
            <p className="post-meta">文章、手记列表的标签和搜索结果与普通列表同一种条目（post-list.tsx、note-list.tsx）；当前筛选是 list-filters.tsx 的 ActiveFilter，点 × 回到完整列表。下面依次是标签、搜索的标记，无结果，标签读取失败</p>
            <div className="list-filters">
              <ActiveFilter label="标签：Vue" clearHref="/posts" />
              <ActiveFilter label="搜索“学习”" clearHref="/posts" />
            </div>
            <p className="post-empty">没有匹配的文章，换个关键词试试。</p>
            <p className="post-meta">标签读取失败。</p>
          </li>
          <li>
            <h2>手记与作品</h2>
            <p className="post-meta">note-list.tsx、project-list.tsx 的读取失败与空列表</p>
            <p className="post-list-content" role="alert">手记读取失败。<Link href="/debug">重试</Link></p>
            <p className="post-empty">还没有公开的手记。</p>
            <p className="post-empty">还没有作品。</p>
            <p className="post-meta">note-detail.tsx：Core 对加密手记返回 403 时显示 note-unlock.tsx 的密码表单（真实组件，提交会请求 Core，这里只展示）</p>
            <NoteUnlock nid={1} />
          </li>
          <li id="debug-note-extras">
            <h2>手记头图与横幅</h2>
            <p className="post-meta">note-extras.tsx：后台“日记设置”的封面图（meta.cover）显示在标题上方、底部渐隐；附加字段“横幅信息”（meta.banner）显示在正文前，五种类型。示例数据，头图借用站点分享图 /api/og</p>
            <article className="post-detail note-detail">
              <NoteCover src="/api/og" />
              <header className="page-heading"><h1 className="post-detail-title">示例手记标题</h1></header>
              <div className="post-list-content">
                <NoteBanner banner={{ type: "info", message: "这是一条信息横幅。" }} />
                <NoteBanner banner={{ type: "warning", message: "这篇写于很久以前，有些想法已经变了。" }} />
                <NoteBanner banner={{ type: "error", message: "文中的链接已经失效。" }} />
                <NoteBanner banner={{ type: "success", message: "后来这件事解决了。" }} />
                <NoteBanner banner={{ type: "secondary", message: "次要提示：第一行\n第二行（保留换行）" }} />
              </div>
            </article>
          </li>
          <li>
            <h2>时间线、友链、一言与思考</h2>
            <p className="post-meta">timeline-list.tsx、friend-list.tsx、say-list.tsx、thinking-list.tsx 的读取失败与空列表</p>
            <p className="post-empty">还没有内容。</p>
            <p className="post-list-content" role="alert">友链读取失败。<Link href="/debug">重试</Link></p>
            <p className="post-empty">还没有友链。</p>
            <p className="post-empty">还没有一言。</p>
          </li>
          <li id="debug-thinking">
            <h2>思考</h2>
            <p className="post-meta">thinking-list.tsx 的 ThinkingLog（示例数据，不读库）：星座线上每条一颗月光色小星，看法用文楷，引用的书、题目、仓库、网页、音乐、影视、论文和站内文章像票根挂在下面；赞、踩、评论是小图标，点评论展开评论区。最后是空列表</p>
            <ThinkingPreview />
          </li>
          <li id="debug-say-sky">
            <h2>金句星图</h2>
            <p className="post-meta">say-sky.tsx（示例句子，不读库）：5 / 60 / 240 句时的样子，和一言页一样铺满屏幕宽。句子再多也整体缩进画面，星点、可悬停的范围、光晕跟着变小；新的亮旧的暗。鼠标移到星上，旁边浮出那句话、星座亮起；一开始没有选中的星，点别处或按 Esc 收起。竖屏（手机）用另一份排布，那句话固定在底部</p>
            <SaySkyPreview />
          </li>
          <li id="debug-socials">
            <h2>社交图标</h2>
            <SocialIconsPreview />
          </li>
          <li id="debug-home-panel">
            <h2>导航首页面板</h2>
            <HomePanelPreviews />
          </li>
          <li id="debug-hero-entrance">
            <h2>首页入场动画</h2>
            <p className="post-meta">home-hero.css：首屏天空从暗处亮起，标题两行、说明、社交图标、头像、底部依次对焦浮上，最后“Sin”“大三学生”亮一下；首页下半部分用 components/reveal.tsx，滚到才出现、只播一次，离开首页再回来重置。开灯时“大三学生”是粗体，光晕是 --emphasis-halo（每套配色一种）。地址加 ?palette=night / galaxy / ink 换配色对比</p>
            <HeroEntrancePreview />
          </li>
          <li id="debug-friend-entrance">
            <h2>友链进场</h2>
            <p className="post-meta">corners.css 的 .friend-grid &gt; li：卡片按页面顺序一张接一张弹上来（每张晚 70ms，弹簧缓动冲过头一点再落稳）。本地真实友链只有两个，这里放十二个示例；刷新页面重播</p>
            <LinkCards links={sampleFriends} />
          </li>
          <li id="debug-project-entrance">
            <h2>作品进场</h2>
            <p className="post-meta">corners.css 的 .project-grid &gt; li：卡片按（行 + 列）× 90ms 沿斜对角依次浮上，列数随网格宽度用容器查询算。本地真实作品只有两张，这里放八张示例看波浪；刷新页面重播</p>
            <ul className="project-grid">
              {sampleProjects.map((project, index) => (
                <li key={project.id} style={{ "--i": index } as CSSProperties}><ProjectCard project={project} headingLevel={3} /></li>
              ))}
            </ul>
          </li>
          <li id="debug-sky">
            <h2>今晚的天空</h2>
            <p className="post-meta">components/sky-menu.tsx：页头（和手机菜单底部）月亮按钮左边的望远镜，点开三块小天空（夜紫 / 银河 / 墨黑），点哪块换哪套配色，整页 0.6 秒渐变，背景星空跟着换；浅色 / 深色仍是旁边的月亮按钮。上面是真实按钮，下面是展开的样子</p>
            <div className="debug-sky">
              <SkyMenu />
              <div className="sky-popup">
                <SkyPanel />
              </div>
            </div>
          </li>
          <li id="debug-search">
            <h2>⌘K 搜索</h2>
            <p className="post-meta">components/command-search.tsx：任何页面按 ⌘K（Windows/Linux 是 Ctrl+K）或点页头的放大镜打开，读真实数据。空着时列出去处和“切换主题”，输入后文章、手记一起搜；↑↓ 选、回车打开、Esc 关</p>
            <OpenSearchButton>打开搜索</OpenSearchButton>
          </li>
          <li id="debug-murmurs">
            <h2>碎碎念</h2>
            <p className="post-meta">murmur-list.tsx 的 MurmurStream（示例数据，不读库）：按天分段、跨年写年份、图片按标题里的宽度显示；以及读取失败与空列表</p>
            <MurmurStream items={sampleMurmurs} name="Sin" />
            <p className="post-list-content" role="alert">碎碎念读取失败。<Link href="/debug">重试</Link></p>
            <p className="post-empty">还没有碎碎念。</p>
          </li>
          <li id="debug-notebook">
            <h2>真的小本子</h2>
            <p className="post-meta">notebook-book.tsx（示例数据，不读 KuonShin 源）：四页漫画（短文，第一张贴在字下面）、长竖条漫、单张照片、索引没写宽高的图、跨年日期、写不下一页的长文字</p>
            <NotebookVolume entries={sampleNotebookEntries} sampleSrcs={sampleNotebookSrcs} />
            <p className="post-list-content" role="alert">真的小本子读取失败。<Link href="/debug">重试</Link></p>
            <p className="post-empty">还没有公开的记录。</p>
          </li>
          <li>
            <h2>评论</h2>
            <p className="post-meta">comments.tsx 的加载占位、读取失败、空列表与关闭状态；comment-form.tsx 的提交结果文案（真实表单见任意文章底部）</p>
            <p className="post-meta" role="status">正在读取评论…</p>
            <p className="post-empty" role="alert">评论读取失败，请稍后刷新。</p>
            <p className="post-empty">还没有评论，来说两句吧。</p>
            <p className="post-meta">评论已关闭。</p>
            <p className="post-meta">站长暂未开放游客评论。</p>
            <p className="post-meta" role="status">评论已发送。站长开启审核时，通过后才会显示；列表约一分钟内更新。</p>
            <p className="post-meta" role="status">悄悄话已发送，只有站长能看到。</p>
            <p className="post-meta" role="alert">网络错误，评论没有发出去，请稍后重试。</p>
            <p className="post-meta">评论列表（comments.tsx 的 CommentList，示例数据同下面的悬浮窗）：完整 Markdown、图片点了放大；站长登录后每条主评论旁有“置顶 / 取消置顶”。</p>
            <div className="comments debug-comments">
              <CommentList threads={sampleChat} form={{ apiUrl: getApiUrl(), allowGuest: true, providers: [] }} canReply={false} />
            </div>
            <p className="post-meta">读者登录（reader-session.ts）：未登录显示“用 GitHub 登录 / 或以游客身份填写下方信息”，已登录显示“以 某某 的身份评论 · 退出”并隐藏昵称邮箱网址；关闭游客评论时只显示“用 GitHub 登录后评论”。</p>
          </li>
          <li>
            <h2>评论悬浮窗</h2>
            <p className="post-meta">comment-chat.tsx + comment-chat-panel.tsx（文章侧栏的评论按钮）。下面是示例消息：两天、站长回复在右侧、回复引用、已删除、Markdown（含表格和图片）；空状态见任意没有评论的文章。输入框是真实表单，目标 ID 全 0，Core 必然拒绝。</p>
            <div className="article-actions debug-chat">
              <CommentChatPanel title="调试页示例文章" total={sampleChat.length} form={{ apiUrl: getApiUrl(), allowGuest: true, providers: [] }} closedReason={null} target={{ refId: "000000000000000000000000", refType: "Post" }}>
                <ChatStream messages={toMessages(sampleChat)} canReply />
              </CommentChatPanel>
            </div>
          </li>
          <li>
            <h2>邮件订阅</h2>
            <p className="post-meta">subscribe-form.tsx（真实组件，提交会请求 Core；后台未开启订阅时 Core 会拒绝）。默认右栏只在后台开启订阅时显示它。</p>
            <SubscribeForm apiUrl={getApiUrl()} types={["post_c", "note_c"]} />
          </li>
          <li>
            <h2>通知 Toast</h2>
            <p className="post-meta">文案来自 lib/notification-copy.ts，只在本页弹出，不走 WebSocket，也不清缓存</p>
            <ToastButtons />
          </li>
          <li>
            <h2>页头夜航岛</h2>
            <p className="post-meta">site-header.tsx：往下滚动后普通页面保持深色导航条，阅读页收成“标题 + 进度环”的胶囊、悬停展开；下面的按钮在岛上播报示例活动（文章发布、修改、删除的通知走这里），连点会排队</p>
            <IslandButtons />
          </li>
          <li id="debug-brand-ticker">
            <h2>页头站名滚动</h2>
            <p className="post-meta">owner-presence.tsx：站长在电脑前时，头像右边的站名停 6 秒后向上滚成“正在用的 App 图标 + 音频条”（没放歌时是几颗安静的点），14 秒后滚回站名；鼠标移到图标上暂停滚动并弹出卡片（左边在用的 App，右边在听的歌）。下面是写死的示例数据，不读 Core</p>
            <BrandTickerPreview avatar={`${getApiUrl()}/objects/avatar/Sin.jpg`} />
          </li>
          <li id="debug-companion">
            <h2>右下角状态伴侣</h2>
            <p className="post-meta">components/companion.tsx（方向 C 小夜灯）的纯视图：屏幕光照在她身上，打得越快越亮；收起只剩一颗跟着打字节奏明灭的小夜灯。下面的状态、速度、听歌、形态都是本页的模拟值，不读 Core；全站右下角的宿主在调试页不出现</p>
            <Suspense fallback={<p className="post-meta">正在读取伴侣配置…</p>}>
              <CompanionPreviewSource />
            </Suspense>
          </li>
          <li>
            <h2>文章正文</h2>
            <p className="post-meta">直接使用详情页的 article-body（Markdown + Shiki 高亮）；Plate 富文本见任意 Plate 文章或 /debug/suzuri</p>
            <ArticleBody text={sampleMarkdown} emptyText="" />
          </li>
          <li id="debug-rich-bold">
            <h2>富文本加粗</h2>
            <p className="post-meta">article-body：手记 Plate、手记 Markdown（正文思源宋体，加粗换黑体）、文章 Plate 各一份，第三段是加粗（e2e rich-bold.mjs）</p>
            <Suspense>
              <div className="note-detail" data-sample="note"><ArticleBody text={boldSample} contentFormat="plate" content={sampleBoldPlate} emptyText="" variant="note" /></div>
              <div className="note-detail" data-sample="note-markdown"><ArticleBody text={`Markdown 手记，下面两段比较正文和加粗。\n\n${boldSample}\n\n**${boldSample}**`} emptyText="" variant="note" /></div>
              <div data-sample="article"><ArticleBody text={boldSample} contentFormat="plate" content={sampleBoldPlate} emptyText="" /></div>
            </Suspense>
          </li>
          <li>
            <h2>页面切换动画</h2>
            <p className="post-meta">点击左侧任意导航即可看到，样式在 globals.css 末尾的 page-switch</p>
          </li>
          <li id="debug-yuujinchou-live2d">
            <h2>友人帐 2.5D Live2D 舞台冒烟</h2>
            <p className="post-meta">components/yuujinchou-live2d-stage.tsx + yuujinchou-portrait-stage.tsx：通过 next/dynamic 懒加载本地 /api/yuujinchou/local-live2d/kuon-shin/v2/ 42 件 WebP 贴图，支持 5 档表情、眼镜、半身/全身与三级降级静态立绘（未设 SHIN_FRIENDS_LOCAL_DIR 时自动平滑回退 poster）</p>
            <YuujinchouLive2DPreview />
          </li>
          <li id="debug-yuujinchou-states" style={{ "--yuu-min-h": "0px" } as CSSProperties}>
            <h2>友人帐观星台全态</h2>
            <p className="post-meta">b-sealed 封印页（yuujinchou-seal.tsx，S3 · 偏置天象仪）：左边一架赤道仪（不请求任何立绘），右边匿名眉标、No. · · ·、标题、信纸横线口令（带显示口令的小眼睛）和启封标尺；第一份带站长写的提示（lockHint），可以真的输一次口令看标尺游标滑动、横线变红轻晃（示例 slug 不存在，服务端按口令错处理）</p>
            <div data-testid="yuu-seal-hint"><YuujinchouSeal slug="debug-sealed" lockHint="我们第一次一起看星星的那座城市" /></div>
            <p className="post-meta">不带提示、刚输错一次（横线变红，提示口令不对）</p>
            <div data-testid="yuu-seal-wrong"><YuujinchouSeal slug="debug-sealed" initialState={{ ok: false, code: "wrong_password", attempt: 1 }} /></div>
            <p className="post-meta">输错太多次被限流（15 分钟 10 次）：仪器暗下去不再转，横线变虚线，箭头换成沙漏</p>
            <div data-testid="yuu-seal-limited"><YuujinchouSeal slug="debug-sealed" initialState={{ ok: false, code: "rate_limited", retryAfterSeconds: 840, attempt: 1 }} /></div>
            <p className="post-meta">yuujinchou-states.tsx：没接友人帐仓库、仓库里没有公开的同行者、这次没读到（类名是 yuujinchou-state，不是站内 404 的 .empty-state）</p>
            <div data-testid="yuu-state-unconfigured"><YuujinchouState kind="unconfigured" /></div>
            <div data-testid="yuu-state-empty"><YuujinchouState kind="empty" /></div>
            <div data-testid="yuu-state-error"><YuujinchouState kind="error" retryHref="/debug" /></div>
            <p className="post-meta">WebGL2 用不了、贴图拉不到时：观测环里的 Live2D 舞台退回静态立绘</p>
            <YuujinchouFallbackPreview />
          </li>
        </ul>
      </div>
    </>
  );
}
