import type { BBox, SaBox } from "./api";

type Point = { x: number; y: number };
type BoxRecord = { bbox_xyxy: BBox };

export function boxColor(index: number, alpha = 1): string {
  const hue = (index * 137.508 + 19) % 360;
  return `hsla(${hue}, 78%, 52%, ${alpha})`;
}

export function boxArea(box: BoxRecord): number {
  return bboxArea(box.bbox_xyxy);
}

export function bboxArea(bbox: BBox): number {
  const [x1, y1, x2, y2] = bbox;
  return Math.max(1, (x2 - x1) * (y2 - y1));
}

export function bboxLabel(box: SaBox): string {
  const [x1, y1, x2, y2] = box.bbox_xyxy;
  return `${Math.round(x1)}, ${Math.round(y1)} -> ${Math.round(x2)}, ${Math.round(y2)}`;
}

export function hitTest(sortedBoxes: SaBox[], point: Point): number | null {
  for (const box of sortedBoxes) {
    const [x1, y1, x2, y2] = box.bbox_xyxy;
    if (point.x >= x1 && point.x <= x2 && point.y >= y1 && point.y <= y2) {
      return box.index;
    }
  }
  return null;
}

export function hitTestDrafts<T extends { id: string; bbox_xyxy: BBox }>(sortedDrafts: T[], point: Point): string | null {
  for (const box of sortedDrafts) {
    const [x1, y1, x2, y2] = box.bbox_xyxy;
    if (point.x >= x1 && point.x <= x2 && point.y >= y1 && point.y <= y2) {
      return box.id;
    }
  }
  return null;
}

export function hitTestAnnotations<T extends { annotation_id: string; bbox_xyxy: BBox }>(sortedRecords: T[], point: Point): string | null {
  for (const record of sortedRecords) {
    const [x1, y1, x2, y2] = record.bbox_xyxy;
    if (point.x >= x1 && point.x <= x2 && point.y >= y1 && point.y <= y2) {
      return record.annotation_id;
    }
  }
  return null;
}

export function normalizeBbox(start: Point, end: Point): BBox {
  return [Math.min(start.x, end.x), Math.min(start.y, end.y), Math.max(start.x, end.x), Math.max(start.y, end.y)].map((value) =>
    Math.round(value),
  ) as BBox;
}
