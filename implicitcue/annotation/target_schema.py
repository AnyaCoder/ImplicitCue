"""Stored per-image annotation target shape."""

from __future__ import annotations

from typing import Any

__all__ = ["TARGET_FIELDS", "target_payload"]


TARGET_FIELDS = (
    "annotation_id",
    "sample_id",
    "bbox_xyxy",
    "box_source",
    "sam_annotation_id",
    "object_hint",
    "notes",
    "status",
    "created_at",
)


def target_payload(record: dict[str, Any]) -> dict[str, Any]:
    return {field: record[field] for field in TARGET_FIELDS if field in record}
