export type Point = { x: number; y: number };

export function placeCard(point: Point, available: number): Point {
  return { x: Math.max(0, Math.min(available, point.x)), y: Math.max(0, point.y) };
}
