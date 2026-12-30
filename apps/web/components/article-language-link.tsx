"use client";

import type { MouseEvent } from "react";
import { defaultLocale, htmlLang, languageName, localeCookie, localizeHref, type Locale } from "../lib/i18n/config";

export function articleLanguageHref(href: string, lang: Locale): string {
  const target = localizeHref(href, lang);
  if (lang !== defaultLocale) return target;
  // 附带显式 ?lang=zh 兜底：无 JS 或右键新标签页打开时，proxy.ts 会立即更新 NEXT_LOCALE=zh 并 307 到干净路径
  const separator = target.includes("?") ? "&" : "?";
  return `${target}${separator}lang=${defaultLocale}`;
}

export default function ArticleLanguageLink({
  href,
  lang,
  current,
}: {
  href: string;
  lang: Locale;
  current: boolean;
}) {
  const fallbackHref = articleLanguageHref(href, lang);

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    document.cookie = `${localeCookie}=${lang}; path=/; max-age=31536000; samesite=lax`;
    location.assign(localizeHref(href, lang));
  };

  return (
    <a
      href={fallbackHref}
      hrefLang={htmlLang(lang)}
      lang={htmlLang(lang)}
      aria-current={current ? "page" : undefined}
      onClick={handleClick}
    >
      {languageName(lang)}
    </a>
  );
}
