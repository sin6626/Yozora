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

export type CompanionPlacementInput = {
  viewportWidth: number;
  viewportHeight: number;
  contentRight: number | null;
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
  dock: boolean;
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

export const COMPANION_DOCK_LAMP = 20;
export const COMPANION_DOCK_BOTTOM = 4;
export const COMPANION_GUTTER_MARGIN = 8;
export const COMPANION_BAR_CLEARANCE = 12;
export const COMPANION_NEST_CLEARANCE = 12;

export function companionFootprint(sizeClass: CompanionSizeClass): number {
  const dim = COMPANION_DIMENSIONS[sizeClass];
  return dim.sprite + dim.lamp + dim.gap + dim.edge;
}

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
    contentRight,
    readingToolsRect,
    notebookTabs,
    bottomOverlayRect = null,
    restrictedMobileRoute,
    collapsedPref,
    peeking,
  } = input;

  const sizeClass = companionSizeClass(viewportWidth);
  const dim = COMPANION_DIMENSIONS[sizeClass];
  const footprint = companionFootprint(sizeClass);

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
          dock: false,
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
      dock: false,
      nest: false,
      peek,
      collapsed,
      peekOnly,
      lift,
      dx: 0,
    };
  }

  const gutter = contentRight === null ? Infinity : viewportWidth - contentRight;
  const dock = gutter < footprint + COMPANION_GUTTER_MARGIN;

  if (dock) {
    const peek = peeking;
    const collapsed = !peek;
    const lampSize = peek ? dim.lamp : COMPANION_DOCK_LAMP;
    const obstacleLift = Math.max(toolsLift ?? 0, overlayLift ?? 0);
    const lift = obstacleLift > 0 ? obstacleLift : COMPANION_DOCK_BOTTOM;
    return {
      sizeClass,
      spriteSize: dim.sprite,
      lampSize,
      dock: true,
      nest: false,
      peek,
      collapsed,
      peekOnly: true,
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
    dock: false,
    nest: false,
    peek: false,
    collapsed,
    peekOnly: false,
    lift,
    dx: 0,
  };
}
