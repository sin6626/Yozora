import { getLinkCardHostname, parseEmbedUrl } from "@suzuri/editor/schema";
import type { SuzuriStaticEmbedContext } from "@suzuri/editor/static";
import { TweetEmbed } from "./tweet";

const TWEET_URL_RE =
  /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/(?:[^/]+|i\/web)\/status\/(\d+)(?:[/?#]|$)/;

const PROVIDER_LABELS: Record<string, string> = {
  bilibili: "Bilibili",
  codesandbox: "CodeSandbox",
  generic: "Embed",
  gist: "GitHub Gist",
  tweet: "Post on X",
  youtube: "YouTube",
};

export function parseTweetId(url: string): string | null {
  return TWEET_URL_RE.exec(url)?.[1] ?? null;
}

/**
 * Neutral Yozora embed hook for @suzuri/editor's `renderEmbed`:
 * - Uses Yozora's existing `TweetEmbed` (react-tweet) when `provider === 'tweet'` and a Tweet ID parses cleanly.
 * - Preserves Suzuri's native neutral iframe / link-card rendering for all other providers and invalid tweet URLs.
 */
export function PlateEmbed({ aspectRatio, provider, title, url }: SuzuriStaticEmbedContext) {
  if (provider === "tweet" && parseTweetId(url)) {
    return <TweetEmbed url={url} />;
  }

  const parsed = parseEmbedUrl(url);
  const effectiveProvider = parsed && parsed.provider !== "generic" ? parsed.provider : provider;
  const label = PROVIDER_LABELS[effectiveProvider] ?? "Embed";
  const host = getLinkCardHostname(url);

  if (
    parsed?.embedUrl &&
    (effectiveProvider === "youtube" ||
      effectiveProvider === "bilibili" ||
      effectiveProvider === "codesandbox")
  ) {
    return (
      <div className="overflow-hidden rounded-lg border border-border bg-card/40">
        <div
          className="relative w-full bg-black/5 dark:bg-white/5"
          style={{ aspectRatio: aspectRatio || parsed.defaultAspectRatio }}
        >
          <iframe
            src={parsed.embedUrl}
            title={title || `${label} embed`}
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
            allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="absolute inset-0 size-full border-0"
          />
        </div>
        {title && (
          <div className="flex items-center justify-between gap-2 border-t border-border/70 px-3 py-1.5 text-xs text-muted-foreground">
            <span className="truncate font-medium text-foreground/90">{title}</span>
            <span className="shrink-0 font-mono text-[11px]">{label}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card/40 px-4 py-3 text-inherit no-underline transition-colors hover:bg-muted/40"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex shrink-0 items-center rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground uppercase">
            {label}
          </span>
          <span className="truncate text-xs text-muted-foreground">{host}</span>
        </div>
        <div className="truncate text-sm font-medium text-foreground">{title || url}</div>
      </div>
      <span className="shrink-0 text-xs text-(--suzuri-link)">Open ↗</span>
    </a>
  );
}
