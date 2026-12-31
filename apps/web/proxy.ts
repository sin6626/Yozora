import { NextResponse, type NextRequest } from "next/server";
import {
  defaultLocale,
  getProxyLocalesStore,
  isKnownLanguage,
  isLocale,
  localeCookie,
  localizeHref,
  pickLocale,
  setProxyLocalesCache,
  siteLocales,
  splitLocale,
} from "./lib/i18n/config";

// 站点语言的入口（2026-10-30 参照 Shiro；2026-11-05 起开哪些语言由后台“设置 → AI → i18n 语言”决定）：页面都在 app/[locale] 下。
// - 开着的语言 /en/… 原样放行；/zh/… 跳到不带前缀的地址（中文只有一个地址）。
// - 关掉的语言的旧链接（/ko/posts）去掉前缀，回到不带前缀的地址，之后照常按 Cookie、浏览器语言挑（都没开就是中文）。
//   只看两段以上的地址：只有一段的（/ko、/cv、/it）可能是后台页面，按页面处理，没有这个页面就是 404。
// - 不带前缀的地址：读者手动选过语言（Cookie NEXT_LOCALE）就听他的，没选过看浏览器首选语言（Accept-Language）；
//   是开着的外文就跳到带前缀的地址，否则在内部改写成 /zh/…，地址栏不变。
// 规则检查：scripts/verify-i18n.mjs（纯函数）、scripts/e2e/i18n.mjs（真实请求）。

const rootStaticFiles = new Set([
  "/robots.txt",
  "/sitemap.xml",
  "/feed.xml",
  "/notebook/feed.xml",
  "/favicon.ico",
  "/manifest.webmanifest",
  "/apple-icon.png",
  "/icon.png",
  "/opengraph-image.png",
  "/twitter-image.png",
]);
const staticDirPrefixes = ["/assets/", "/images/", "/live2d/", "/fonts/", "/static/", "/sample-media/"];
// 仅放行单段根路径的静态资源文件（如 /favicon.png），不放行多段内容路径（如 /posts/dev/v1.json、/en/posts/dev/v1.json）
const rootSingleSegmentAsset = /^\/[^/]+\.(?:ico|png|jpe?g|gif|webp|avif|mp4|svg|txt|xml|json|webmanifest|js|css|map|woff2?)$/i;

export function isSystemBypassPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/") || pathname === "/_next" || pathname.startsWith("/_next/");
}

export function isStaticAssetPath(pathname: string): boolean {
  if (rootStaticFiles.has(pathname)) return true;
  if (staticDirPrefixes.some((prefix) => pathname.startsWith(prefix))) return true;
  return rootSingleSegmentAsset.test(pathname);
}

// 内部改写成 /zh/… 时加在请求上的标记
const rewriteMark = "x-locale-rewrite";
// 与 lib/notebook-data.ts 中 NOTEBOOK_PROXY_FAILURE_HEADER 一致；所有进入 proxy() 的请求先无条件剥离外部伪造/重放值
const notebookFailureHeader = "x-yozora-notebook-proxy-token";
const isNotebookPath = (p: string) => p === "/notebook" || p.startsWith("/notebook/");

// 问一次 Core 开着哪些语言（GET /ai/i18n）：与 lib/api.ts coreFetch 一致，内网优先（带内部密钥）、公网兜底。
// Core 没有这个接口（404）就是只有中文；读失败（Core 重启、5xx、超时）沿用上次读到的，从没读到过就先只有中文。检查在 scripts/verify-i18n.mjs
export async function readLocales(previous: string[] | null, load: typeof fetch = fetch): Promise<{ locales: string[]; ok: boolean }> {
  const internalUrl = process.env.MIX_SPACE_INTERNAL_API_URL?.trim().replace(/\/$/, "");
  const publicUrl = process.env.MIX_SPACE_API_URL?.trim().replace(/\/$/, "");
  const internalKey = process.env.YOZORA_INTERNAL_KEY?.trim();
  const candidates = internalUrl && internalUrl !== publicUrl
    ? [
        { url: `${internalUrl}/ai/i18n`, headers: internalKey ? { "x-yozora-internal-key": internalKey } : undefined },
        ...(publicUrl ? [{ url: `${publicUrl}/ai/i18n`, headers: undefined }] : []),
      ]
    : [{ url: `${publicUrl ?? ""}/ai/i18n`, headers: undefined }];

  for (const candidate of candidates) {
    try {
      const response = await load(candidate.url, {
        cache: "no-store",
        headers: candidate.headers,
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok && response.status !== 404) throw new Error(`Core /ai/i18n 返回 ${response.status}`);
      const data = response.ok ? await response.json() : null;
      return { locales: siteLocales(data?.enabled === true && Array.isArray(data.languages) ? data.languages : []), ok: true };
    } catch {
      // 内网候选失败时尝试回退公网候选；全失败后沿用上次读到的。
    }
  }
  return { locales: previous ?? [defaultLocale], ok: false };
}

// 每分钟最多问一次（全用单调时钟 performance.now()）；读失败时 10 秒后再试；
// 同代并发合流，请求期间如发生 Webhook 失效（generation 递增）则丢弃慢旧响应、不回写缓存并立即重读。
export async function enabledLocales(load: typeof fetch = fetch, now?: number, _retry = 0): Promise<string[]> {
  const store = getProxyLocalesStore();
  const currentNow = now ?? performance.now();
  if (store.locales && currentNow < store.until) return store.locales;
  if (store.inFlight && store.inFlight.generation === store.generation) {
    return store.inFlight.promise;
  }
  const startGen = store.generation;
  const startedAt = currentNow;
  let settled = false;
  const entry = {
    generation: startGen,
    promise: null as unknown as Promise<string[]>,
  };
  entry.promise = (async (): Promise<string[]> => {
    try {
      const { locales, ok } = await readLocales(store.locales, load);
      if (store.generation !== startGen) {
        // 请求期间发生了 Webhook 失效：丢弃慢旧响应（绝不回写），立刻发起新代重读
        if (store.inFlight === entry) store.inFlight = null;
        if (_retry < 2) {
          return enabledLocales(load, now === undefined ? undefined : Math.max(now, store.fetchedAt), _retry + 1);
        }
        return store.locales ?? locales;
      }
      setProxyLocalesCache(locales, ok, startedAt, startGen);
      return store.locales ?? locales;
    } finally {
      settled = true;
      if (store.inFlight === entry) {
        store.inFlight = null;
      }
    }
  })();
  if (!settled) store.inFlight = entry;
  return entry.promise;
}

const acceptChHeader = "Sec-CH-UA-Platform-Version, Sec-CH-UA-Model, Sec-CH-UA-Full-Version-List";
const withClientHints = (response: NextResponse) => {
  response.headers.set("Accept-CH", acceptChHeader);
  return response;
};

const withVary = (response: NextResponse) => {
  response.headers.set("Vary", "Accept-Language, Cookie");
  return response;
};

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isSystemBypassPath(pathname) || isStaticAssetPath(pathname)) return NextResponse.next();
  const locales = await enabledLocales();
  const { locale, path } = splitLocale(pathname, locales);

  // 显式语言切换参数（含 ?lang=zh 从外文切回中文，以及旧版 ?lang=en / ?lang=ja）：
  // 优先于 Cookie / Accept-Language，写入 NEXT_LOCALE 并重定向到去掉 lang 参数的目标路径。
  const explicitLang = request.nextUrl.searchParams.get("lang");
  if (isLocale(explicitLang, locales)) {
    const basePath = locale ? path : pathname;
    const target = new URL(localizeHref(basePath, explicitLang), request.url);
    request.nextUrl.searchParams.forEach((value, key) => {
      if (key !== "lang") target.searchParams.append(key, value);
    });
    const response = NextResponse.redirect(target, explicitLang === defaultLocale ? 307 : 308);
    response.cookies.set(localeCookie, explicitLang, { path: "/", maxAge: 31536000, sameSite: "lax" });
    return withClientHints(withVary(response));
  }

  // 中文只有不带前缀的地址：外面直接访问 /zh/… 时跳回去；带改写标记的 /zh/… 放行。
  // 标记只是普通请求头、外部能伪造，所以放行后仍和外文一样走下面的小本子 404 预检，不能靠它跳过
  if (locale === defaultLocale && !request.headers.get(rewriteMark)) {
    return NextResponse.redirect(new URL(`${path}${search}`, request.url), 308);
  }
  if (locale) {
    if (isNotebookPath(path)) {
      const requestHeaders = new Headers(request.headers);
      requestHeaders.delete(notebookFailureHeader);
      if (path === "/notebook" && search) {
        const { checkNotebookProxyRequest } = await import("./lib/notebook-data");
        const verdict = await checkNotebookProxyRequest(request.nextUrl.searchParams);
        if (verdict.notFound) {
          return withClientHints(NextResponse.rewrite(new URL(`/${locale}/notebook/__not-found`, request.url), { request: { headers: requestHeaders } }));
        }
        if (verdict.failureToken) requestHeaders.set(notebookFailureHeader, verdict.failureToken);
      }
      return withClientHints(NextResponse.next({ request: { headers: requestHeaders } }));
    }
    return withClientHints(NextResponse.next());
  }
  // 关掉的语言的旧链接：去掉前缀（临时跳转，语言可能再开）。页面只有一级，所以两段以上的地址不会是页面
  const [, first, ...rest] = pathname.split("/");
  if (rest.length && isKnownLanguage(first)) {
    return NextResponse.redirect(new URL(`/${rest.join("/")}${search}`, request.url), 307);
  }

  const chosen = request.cookies.get(localeCookie)?.value;
  const preferred = isLocale(chosen, locales) ? chosen : pickLocale(request.headers.get("accept-language"), locales) ?? defaultLocale;
  if (preferred !== defaultLocale) {
    return withVary(NextResponse.redirect(new URL(`/${preferred}${pathname === "/" ? "" : pathname}${search}`, request.url), 307));
  }
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(rewriteMark, "1");
  if (isNotebookPath(pathname)) {
    requestHeaders.delete(notebookFailureHeader);
    if (pathname === "/notebook" && search) {
      const { checkNotebookProxyRequest } = await import("./lib/notebook-data");
      const verdict = await checkNotebookProxyRequest(request.nextUrl.searchParams);
      if (verdict.notFound) {
        return withClientHints(withVary(NextResponse.rewrite(new URL(`/${defaultLocale}/notebook/__not-found`, request.url), { request: { headers: requestHeaders } })));
      }
      if (verdict.failureToken) requestHeaders.set(notebookFailureHeader, verdict.failureToken);
    }
  }
  return withClientHints(withVary(NextResponse.rewrite(new URL(`/${defaultLocale}${pathname === "/" ? "" : pathname}${search}`, request.url), { request: { headers: requestHeaders } })));
}

// 精确放行 /api 与 /_next 段（避免误伤 /apiary 等以 api 开头的正常内容路径）
export const config = {
  matcher: ["/((?!api(?:/|$)|_next(?:/|$)).*)"],
};
