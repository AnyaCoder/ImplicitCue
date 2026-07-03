"""Bounding-box geometry for cue annotations."""

from __future__ import annotations

__all__ = ["clamp_bbox", "expand_bbox", "xywh_to_xyxy", "xyxy_to_xywh"]


def clamp_bbox(values: list[int | float], width: int, height: int) -> list[int]:
    x1, y1, x2, y2 = [round(float(value)) for value in values]
    x1 = max(0, min(width - 1, x1))
    y1 = max(0, min(height - 1, y1))
    x2 = max(x1 + 1, min(width, x2))
    y2 = max(y1 + 1, min(height, y2))
    return [x1, y1, x2, y2]


def xyxy_to_xywh(values: list[int]) -> list[int]:
    x1, y1, x2, y2 = values
    return [x1, y1, x2 - x1, y2 - y1]


def xywh_to_xyxy(values: list[int]) -> list[int]:
    x, y, width, height = values
    return [x, y, x + width, y + height]


def expand_bbox(values: list[int], scale: float, image_size: tuple[int, int]) -> list[int]:
    image_width, image_height = image_size
    x1, y1, x2, y2 = values
    width = x2 - x1
    height = y2 - y1
    center_x = x1 + width / 2
    center_y = y1 + height / 2
    next_width = max(1, round(width * scale))
    next_height = max(1, round(height * scale))
    next_x1 = round(center_x - next_width / 2)
    next_y1 = round(center_y - next_height / 2)
    return clamp_bbox([next_x1, next_y1, next_x1 + next_width, next_y1 + next_height], image_width, image_height)
