export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Rect = { left: number; top: number; width: number; height: number };

export const MOBILE_PORTRAIT_MAX_WIDTH = 600;

export function isMobilePortraitViewport(width: number): boolean {
  return width <= MOBILE_PORTRAIT_MAX_WIDTH;
}

export function placeCard(point: Point, available: number): Point {
  return { x: Math.max(0, Math.min(available, point.x)), y: Math.max(0, point.y) };
}

export function getFlowOrigin(offset: Point, styleLeft: string, styleTop: string): Point {
  const left = Number.parseFloat(styleLeft);
  const top = Number.parseFloat(styleTop);
  return {
    x: offset.x - (Number.isFinite(left) ? left : 0),
    y: offset.y - (Number.isFinite(top) ? top : 0),
  };
}

export function getGrabOffset(pointer: Point, slotRect: Rect, previewSize: Size): Point {
  const rx = slotRect.width > 0 ? Math.max(0.15, Math.min(0.85, (pointer.x - slotRect.left) / slotRect.width)) : 0.5;
  const ry = slotRect.height > 0 ? Math.max(0.15, Math.min(0.85, (pointer.y - slotRect.top) / slotRect.height)) : 0.5;
  return {
    x: Math.round(rx * previewSize.width),
    y: Math.round(ry * previewSize.height),
  };
}
