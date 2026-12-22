import { Suspense } from "react";
import { notFound } from "next/navigation";
import {
  createEnvelope,
  SUZURI_SAMPLE_DOCUMENT,
  type SuzuriAiDialogueParticipants,
} from "@suzuri/editor/schema";
import { SuzuriContent } from "@suzuri/editor/static";
import "@suzuri/editor/style.css";
import "katex/dist/katex.min.css";
import CodeFrame from "@/components/code-frame";
import PlateContent from "@/components/plate-content";
import SuzuriLivePhoto from "./live-photo";
import "./suzuri.css";

// 阶段 0 试水 + aiDialogue 读端验收夹具：开发环境才有，生产 notFound（和其他 /debug 页一致）。
const sample = {
  children: SUZURI_SAMPLE_DOCUMENT.children.map((node) =>
    node.type === "livePhoto" ? { ...node, url: "/sample-media/live-cover.jpg", videoUrl: "/sample-media/live-clip.mp4" } : node,
  ).concat([
    { type: "heading", level: 2, children: [{ text: "中文标题" }] },
    { type: "paragraph", children: [{ text: "重名标题测试，下面再来一个同名的。" }] },
    { type: "heading", level: 2, children: [{ text: "中文标题" }] },
    ...["note", "tip", "warning", "caution"].map((variant) => ({
      type: "callout",
      variant,
      children: [{ text: `${variant} 提示框，按站点颜色上色。` }],
    })),
  ]),
};

const debugAiDialogueParticipants: SuzuriAiDialogueParticipants = {
  user: { label: "站长", avatar: "/sample-media/live-cover.jpg" },
  speakers: [
    {
      id: "yozora-helper",
      name: "夜空助手（实时覆盖）",
      avatar: "/sample-media/live-cover.jpg",
      provider: "anthropic",
      model: "Claude Opus",
    },
  ],
};

const aiDialogueEnvelope = JSON.stringify(
  createEnvelope({
    children: [
      {
        type: "heading",
        level: 2,
        children: [{ text: "AI 对话读端验收" }],
      },
      {
        type: "paragraph",
        children: [
          { text: "下方展示真实的 " },
          { text: "PlateContent + PlateInteractions + bindAiDialogue", code: true },
          { text: " 链路：第 2 轮使用实时 " },
          { text: "speakerId", code: true },
          { text: " 预设覆盖快照，第 4 轮引用已删除预设回退文档快照。" },
        ],
      },
      {
        type: "aiDialogue",
        provider: "anthropic",
        model: "Claude Opus",
        speakerId: "yozora-helper",
        assistantName: "旧快照名（应被覆盖）",
        assistantAvatar: "/sample-media/live-cover.jpg",
        autoplay: true,
        messages: [
          {
            id: "turn-1",
            role: "user",
            content: "用 `bindAiDialogue` 绑定静态渲染的对话块时，如何保证公式与代码块在亮暗双主题下都清晰？",
          },
          {
            id: "turn-2",
            role: "assistant",
            thinkingDuration: "2.4s",
            thinking: "检查三点：\n1. KaTeX 依赖 `katex.min.css`；\n2. 气泡颜色通过 `--suzuri-ai-user-bubble` 适配夜空主题；\n3. 播放器绑定后支持 Skip / Replay / Copy。",
            content: [
              "保持 `@suzuri/editor/static` 纯净渲染，在客户端岛挂载 `bindAiDialogue(container)` 即可。",
              "",
              "行内公式 $E = mc^2$ 与块级公式都会通过 KaTeX 渲染：",
              "",
              "$$",
              "\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}",
              "$$",
              "",
              "```ts",
              "const controller = bindAiDialogue(articleEl);",
              "controller.skip();",
              "```",
            ].join("\n"),
          },
          {
            id: "turn-3",
            role: "user",
            content: "如果站长后来删掉了某个站点角色预设，旧文章里引用它的对话会坏掉吗？",
          },
          {
            id: "turn-4",
            role: "assistant",
            speakerId: "retired-preset",
            provider: "google",
            model: "Gemini 3",
            name: "已归档角色（快照回退）",
            avatar: "/sample-media/live-cover.jpg",
            content: "不会。文档里保存了当时的名称与头像快照，预设删除后会自动回退到快照内容。",
          },
        ],
        children: [{ text: "" }],
      },
    ],
  }),
);

export default function SuzuriPreview() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <main className="debug-suzuri">
      <h1>Suzuri 静态渲染</h1>
      <section data-testid="debug-ai-dialogue">
        <Suspense fallback={<p>AI 对话加载中…</p>}>
          <PlateContent
            content={aiDialogueEnvelope}
            aiDialogueParticipants={debugAiDialogueParticipants}
          >
            <p>AI 对话兜底</p>
          </PlateContent>
        </Suspense>
      </section>
      <Suspense fallback={<p>正文加载中…</p>}>
        <div className="article-body">
          <SuzuriContent
            document={sample}
            renderCodeBlock={({ code, language }) => <CodeFrame code={code} lang={language?.toLowerCase()} />}
            renderLivePhoto={({ url, videoUrl, alt }) => <SuzuriLivePhoto url={url} videoUrl={videoUrl} alt={alt} />}
            renderCallout={({ variant, children }) => <aside className="suzuri-callout" data-variant={variant}>{children}</aside>}
          />
        </div>
      </Suspense>
    </main>
  );
}
