export type CompanionSizeClass = "wide" | "narrow" | "phone";

export type RectBox = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export type NotebookTabsGeometry = {
  barRect: RectBox;
  rightmostTabRight: number;
  fixed: boolean;
};

// 桌面端（>= 640px）她一直完整坐在右下角，只有访客自己点小夜灯才收起（站长 2026-12-11 定）：不量正文右沿、不自动收；
// 挡在她身后的内容靠“点击穿透 + 指针移到她身上时淡开”看得见、点得到（companion-host.tsx）。
// 底部固定的东西（窄屏阅读工具条、手机一言弹出的卡片、手机小本子的索引贴和页码）照旧让开。
export type CompanionPlacementInput = {
  viewportWidth: number;
  viewportHeight: number;
  readingToolsRect: RectBox | null;
  notebookTabs: NotebookTabsGeometry | null;
  bottomOverlayRect?: RectBox | null;
  restrictedMobileRoute: boolean;
  collapsedPref: boolean | null;
  peeking: boolean;
};

export type CompanionPlacement = {
  sizeClass: CompanionSizeClass;
  spriteSize: number;
  lampSize: number;
  nest: boolean;
  peek: boolean;
  collapsed: boolean;
  peekOnly: boolean;
  lift: number;
  dx: number;
};

export const COMPANION_BREAKPOINTS = Object.freeze({
  phoneMax: 640,
  wideMin: 1440,
});

export const COMPANION_DIMENSIONS = Object.freeze({
  wide: Object.freeze({ sprite: 112, lamp: 32, gap: 8, edge: 16 }),
  narrow: Object.freeze({ sprite: 104, lamp: 32, gap: 8, edge: 16 }),
  phone: Object.freeze({ sprite: 88, lamp: 32, gap: 8, edge: 16 }),
});

export const COMPANION_BAR_CLEARANCE = 12;
export const COMPANION_NEST_CLEARANCE = 12;

export function companionSizeClass(viewportWidth: number): CompanionSizeClass {
  if (viewportWidth < COMPANION_BREAKPOINTS.phoneMax) return "phone";
  if (viewportWidth >= COMPANION_BREAKPOINTS.wideMin) return "wide";
  return "narrow";
}

function liftAboveRect(viewportHeight: number, rect: RectBox | null | undefined): number | null {
  if (!rect || rect.height <= 0 || rect.top >= viewportHeight || rect.bottom <= 0) return null;
  return Math.max(16, Math.round(viewportHeight - rect.top + COMPANION_BAR_CLEARANCE));
}

export function computeCompanionPlacement(input: CompanionPlacementInput): CompanionPlacement {
  const {
    viewportWidth,
    viewportHeight,
    readingToolsRect,
    notebookTabs,
    bottomOverlayRect = null,
    restrictedMobileRoute,
    collapsedPref,
    peeking,
  } = input;

  const sizeClass = companionSizeClass(viewportWidth);
  const dim = COMPANION_DIMENSIONS[sizeClass];

  const toolsLift = liftAboveRect(viewportHeight, readingToolsRect);
  const overlayLift = liftAboveRect(viewportHeight, bottomOverlayRect);

  if (sizeClass === "phone") {
    const peekOnly = restrictedMobileRoute;
    const collapsed = peekOnly ? !peeking : (collapsedPref ?? true);
    const peek = peekOnly && peeking;
    const lampSize = dim.lamp;

    if (collapsed && notebookTabs && notebookTabs.fixed) {
      const gapWidth = viewportWidth - notebookTabs.rightmostTabRight;
      if (gapWidth >= lampSize + COMPANION_NEST_CLEARANCE) {
        const rightMargin = Math.max(6, Math.floor((gapWidth - lampSize) / 2));
        const lift = Math.max(4, Math.round((notebookTabs.barRect.height - lampSize) / 2));
        return {
          sizeClass,
          spriteSize: dim.sprite,
          lampSize,
          nest: true,
          peek: false,
          collapsed: true,
          peekOnly,
          lift,
          dx: dim.edge - rightMargin,
        };
      }
    }

    const tabsLift = notebookTabs ? liftAboveRect(viewportHeight, notebookTabs.barRect) : null;
    const lift = Math.max(dim.edge, toolsLift ?? 0, tabsLift ?? 0, overlayLift ?? 0);
    return {
      sizeClass,
      spriteSize: dim.sprite,
      lampSize,
      nest: false,
      peek,
      collapsed,
      peekOnly,
      lift,
      dx: 0,
    };
  }

  const collapsed = collapsedPref ?? false;
  const lift = Math.max(dim.edge, toolsLift ?? 0, overlayLift ?? 0);
  return {
    sizeClass,
    spriteSize: dim.sprite,
    lampSize: dim.lamp,
    nest: false,
    peek: false,
    collapsed,
    peekOnly: false,
    lift,
    dx: 0,
  };
}
