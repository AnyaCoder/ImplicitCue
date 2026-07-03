"""Manual annotation state and generation export shaping."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable, Iterable

from implicitcue.annotation.geometry import expand_bbox, xyxy_to_xywh
from implicitcue.annotation.jsonl import write_jsonl
from implicitcue.annotation.target_schema import target_payload
from implicitcue.annotation.time_utils import utc_now

__all__ = ["ManualAnnotations", "accepted_records"]


STORED_MANUAL_RECORD_FIELDS = (
    "annotation_id",
    "sample_id",
    "image_id",
    "source_dataset",
    "source_image",
    "source_annotation",
    "source_archive",
    "archive_member",
    "image_dir",
    "original_image",
    "target_gt_image",
    "annotation_json",
    "image_size",
    "bbox_xyxy",
    "box_source",
    "sam_annotation_id",
    "object_hint",
    "notes",
    "status",
    "created_at",
    "deleted_at",
    "delete_reason",
)


class ManualAnnotations:
    """Own manual annotation state loaded from per-image annotation files."""

    def __init__(self, output_root: Path, *, context_scale: float = 2.0) -> None:
        self.output_root = output_root
        self.generation_inputs_path = output_root / "generation_inputs.jsonl"
        self.context_scale = context_scale
        self._manual_by_image = self._load()

    def accepted_count(self) -> int:
        return sum(len(accepted_records(records)) for records in self._manual_by_image.values())

    def records_for_image(self, image_id: str) -> list[dict[str, Any]]:
        return list(self._manual_by_image.get(image_id, []))

    def accepted_for_image(self, image_id: str) -> list[dict[str, Any]]:
        return accepted_records(self._manual_by_image.get(image_id, []))

    def append(self, record: dict[str, Any]) -> None:
        clean_record = _stored_manual_record(record)
        self._manual_by_image.setdefault(clean_record["image_id"], []).append(clean_record)

    def delete(self, annotation_id: str) -> tuple[str, dict[str, Any], list[dict[str, Any]]]:
        for image_id, records in self._manual_by_image.items():
            for index, record in enumerate(records):
                if record.get("annotation_id") != annotation_id:
                    continue
                deleted = _stored_manual_record({**record, "status": "deleted", "deleted_at": utc_now()})
                records[index] = deleted
                return image_id, deleted, list(records)
        raise KeyError(f"Unknown annotation_id: {annotation_id}")

    def mark_image_deleted(self, image_id: str) -> None:
        records = self._manual_by_image.get(image_id, [])
        if not records:
            return
        updated_records: list[dict[str, Any]] = []
        deleted_at = utc_now()
        for record in records:
            if record.get("status") == "deleted":
                updated_records.append(record)
                continue
            deleted = _stored_manual_record(
                {**record, "status": "deleted", "deleted_at": deleted_at, "delete_reason": "source_image_discarded"}
            )
            updated_records.append(deleted)
        self._manual_by_image[image_id] = updated_records

    def remove_image(self, image_id: str) -> None:
        self._manual_by_image.pop(image_id, None)

    def export_generation_inputs(
        self,
        *,
        status: str,
        include_record: Callable[[dict[str, Any]], bool],
    ) -> dict[str, Any]:
        records = [
            _generation_record(record, context_scale=self.context_scale)
            for image_records in self._manual_by_image.values()
            for record in image_records
            if record.get("status") == status and include_record(record)
        ]
        write_jsonl(self.generation_inputs_path, records)
        return {
            "status": status,
            "records": len(records),
            "output_path": str(self.generation_inputs_path),
        }

    def _load(self) -> dict[str, list[dict[str, Any]]]:
        latest_by_id: dict[str, dict[str, Any]] = {}
        for annotation_path in sorted(self.output_root.glob("*/annotation.json")):
            data = json.loads(annotation_path.read_text(encoding="utf-8"))
            records = data.get("targets") or []
            for record in records:
                hydrated = _hydrate_annotation_target(data, record, annotation_path)
                if hydrated.get("annotation_id"):
                    latest_by_id[hydrated["annotation_id"]] = _stored_manual_record(hydrated)
        grouped: dict[str, list[dict[str, Any]]] = {}
        for record in latest_by_id.values():
            grouped.setdefault(record["image_id"], []).append(record)
        return grouped


def accepted_records(records: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return [record for record in records if record.get("status", "accepted") == "accepted"]


def _hydrate_annotation_target(annotation_file: dict[str, Any], record: dict[str, Any], annotation_path: Path) -> dict[str, Any]:
    shared = {
        "image_id": annotation_file.get("image_id"),
        "source_dataset": annotation_file.get("source_dataset", "sa1b"),
        "source_image": annotation_file.get("source_image"),
        "source_annotation": annotation_file.get("source_annotation"),
        "source_archive": annotation_file.get("source_archive"),
        "archive_member": annotation_file.get("archive_member"),
        "image_dir": annotation_file.get("image_dir", str(annotation_path.parent)),
        "original_image": annotation_file.get("original_image"),
        "target_gt_image": annotation_file.get("target_gt_image"),
        "annotation_json": str(annotation_path),
        "image_size": annotation_file.get("image_size"),
    }
    return {**shared, **target_payload(record)}


def _generation_record(record: dict[str, Any], *, context_scale: float) -> dict[str, Any]:
    return {
        "sample_id": record["sample_id"],
        "image_id": record["image_id"],
        "source_image": record["source_image"],
        "original_image": record.get("original_image", record["source_image"]),
        "target_gt_image": record.get("target_gt_image", ""),
        "annotation_json": record.get("annotation_json", ""),
        "image_size": record["image_size"],
        "bbox_xyxy": record["bbox_xyxy"],
        "bbox_xywh": _bbox_xywh(record),
        "context_bbox_xyxy": _context_bbox_xyxy(record, context_scale=context_scale),
        "box_source": record["box_source"],
        "sam_annotation_id": record.get("sam_annotation_id"),
        "object_hint": record.get("object_hint", ""),
        "notes": record.get("notes", ""),
    }


def _bbox_xywh(record: dict[str, Any]) -> list[int]:
    return xyxy_to_xywh(record["bbox_xyxy"])


def _context_bbox_xyxy(record: dict[str, Any], *, context_scale: float) -> list[int]:
    image_size = record["image_size"]
    return expand_bbox(record["bbox_xyxy"], context_scale, (image_size["width"], image_size["height"]))


def _stored_manual_record(record: dict[str, Any]) -> dict[str, Any]:
    return {field: record[field] for field in STORED_MANUAL_RECORD_FIELDS if field in record}
