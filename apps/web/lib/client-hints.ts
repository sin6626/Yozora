// 读取 Chromium 系浏览器的 User-Agent Client Hints 高熵值，用于 /pageview 首屏识别真实系统与浏览器版本。
// 整个 SPA 会话只请求一次并模块级缓存 Promise；Safari / Firefox 不支持、权限拦截或超过短超时均静默降级为 {}，不阻塞上报。
interface UADataBrand {
  brand?: string;
  version?: string;
}

interface HighEntropyValues {
  platform?: string;
  platformVersion?: string;
  model?: string;
  fullVersionList?: UADataBrand[];
}

interface NavigatorUAData {
  getHighEntropyValues?: (hints: readonly string[]) => Promise<HighEntropyValues>;
}

const HIGH_ENTROPY_HINTS = ["platform", "platformVersion", "model", "fullVersionList"] as const;
const GREASE_BRAND_RE = /not.?a.?brand/i;
const ALL_ZERO_VERSION_RE = /^0(?:\.0)*$/;
const DEFAULT_TIMEOUT_MS = 150;
const MAX_FULL_VERSION_LIST_LEN = 256;

let cachedHints: Promise<Record<string, string>> | null = null;

function formatFullVersionList(list: UADataBrand[] | undefined): string {
  if (!Array.isArray(list)) return "";
  let encoded = "";
  for (const item of list) {
    const brand = typeof item?.brand === "string" ? item.brand.trim() : "";
    const version = typeof item?.version === "string" ? item.version.trim() : "";
    if (!brand || !version || GREASE_BRAND_RE.test(brand)) continue;
    const token = `${brand};v=${version}`;
    const candidate = encoded ? `${encoded},${token}` : token;
    if (candidate.length > MAX_FULL_VERSION_LIST_LEN) continue;
    encoded = candidate;
  }
  return encoded;
}

async function collectClientHints(timeoutMs: number): Promise<Record<string, string>> {
  if (typeof navigator === "undefined") return {};
  const uaData = (navigator as Navigator & { userAgentData?: NavigatorUAData }).userAgentData;
  if (typeof uaData?.getHighEntropyValues !== "function") return {};

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const values = await Promise.race<HighEntropyValues | null>([
      uaData.getHighEntropyValues(HIGH_ENTROPY_HINTS).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    if (!values || typeof values !== "object") return {};

    const result: Record<string, string> = {};
    const platform = typeof values.platform === "string" ? values.platform.trim() : "";
    const platformVersion = typeof values.platformVersion === "string" ? values.platformVersion.trim() : "";
    const model = typeof values.model === "string" ? values.model.trim() : "";
    const fullVersionList = formatFullVersionList(values.fullVersionList);

    if (platform) result.chPlatform = platform;
    if (platformVersion && !ALL_ZERO_VERSION_RE.test(platformVersion)) {
      result.chPlatformVersion = platformVersion;
    }
    if (model) result.chModel = model;
    if (fullVersionList) result.chFullVersionList = fullVersionList;
    return result;
  } catch {
    return {};
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function readClientHints(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Record<string, string>> {
  cachedHints ??= collectClientHints(timeoutMs);
  return cachedHints;
}
