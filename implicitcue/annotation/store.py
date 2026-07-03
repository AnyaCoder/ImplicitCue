"""Facade for SA-1B image access and manual cue annotation storage."""

from __future__ import annotations

import threading
import uuid
from pathlib import Path
from typing import Any

from implicitcue.annotation.artifacts import AnnotationArtifacts
from implicitcue.annotation.config import AnnotationConfig
from implicitcue.annotation.decisions import ImageDecisionLog
from implicitcue.annotation.geometry import clamp_bbox
from implicitcue.annotation.manual_annotations import ManualAnnotations
from implicitcue.annotation.source_images import SourceImageIndex
from implicitcue.annotation.target_schema import target_payload
from implicitcue.annotation.time_utils import utc_now

__all__ = ["AnnotationConfig", "AnnotationStore"]


class AnnotationStore:
    """Coordinate source images, manual annotations, decisions, and artifacts.

    This is the external Interface used by the FastAPI app. The implementation
    keeps persistence, source indexing, and file artifacts behind internal
    modules so callers do not need to know their ordering constraints.
    """

    def __init__(self, config: AnnotationConfig) -> None:
        self.config = config
        self.output_root = config.output_root
        self._lock = threading.RLock()
        self._source_images = SourceImageIndex(config)
        self._manual_annotations = ManualAnnotations(config.output_root, context_scale=config.context_scale)
        self._decisions = ImageDecisionLog(config.output_root)
        self._artifacts = AnnotationArtifacts(config.output_root)
        self._apply_discarded_decisions()

    def dataset_summary(self) -> dict[str, Any]:
        with self._lock:
            active_records = self._active_records()
            with_annotations = sum(1 for record in active_records if record.get("annotation_path"))
            return {
                "image_count": len(active_records),
                "with_sa_annotations": with_annotations,
                "manual_annotations": self._manual_annotations.accepted_count(),
                "discarded_images": self._decisions.discarded_count(),
                "image_root": str(self.config.image_root),
                "annotation_root": str(self.config.annotation_root) if self.config.annotation_root else None,
                "output_root": str(self.output_root),
            }

    def list_images(self, *, offset: int = 0, limit: int = 80) -> dict[str, Any]:
        with self._lock:
            records = self._active_records()
            if records and offset >= len(records):
                offset = max(0, len(records) - limit)
            page = records[offset : offset + limit]
            return {
                "offset": offset,
                "limit": limit,
                "total": len(records),
                "items": [self._image_list_item(record) for record in page],
            }

    def image_detail(self, image_id: str) -> dict[str, Any]:
        with self._lock:
            record = self._source_images.get(image_id)
            width, height = self._source_images.image_size(record)
            sa_boxes = self._source_images.sa_boxes(record, image_area=width * height)
            return {
                "image_id": image_id,
                "image_url": f"/api/images/{image_id}/file",
                "source_image": record["image_path"],
                "source_annotation": record.get("annotation_path"),
                "source_archive": record.get("source_archive"),
                "archive_member": record.get("archive_member"),
                "image_size": {"width": width, "height": height},
                "sa_boxes": sa_boxes,
                "manual_annotations": [target_payload(item) for item in self._manual_annotations.accepted_for_image(image_id)],
                "image_decision": self._decisions.get(image_id),
            }

    def image_path(self, image_id: str) -> Path:
        with self._lock:
            return self._source_images.image_path(image_id)

    def save_annotation(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            image_id = str(payload["image_id"])
            source_record = self._source_images.get(image_id)
            width, height = self._source_images.image_size(source_record)
            saved = self._build_annotation_record(payload, source_record, (width, height))
            image_records = [*self._manual_annotations.records_for_image(image_id), saved]
            self._artifacts.rewrite_image(source_record=source_record, image_records=image_records, image_size=(width, height))
            self._manual_annotations.append(saved)
            return target_payload(saved)

    def delete_annotation(self, annotation_id: str) -> dict[str, Any]:
        with self._lock:
            image_id, deleted, records = self._manual_annotations.delete(annotation_id)
            source_record = self._source_images.get(image_id)
            image_size = self._source_images.image_size(source_record)
            self._artifacts.rewrite_image(source_record=source_record, image_records=records, image_size=image_size)
            return target_payload(deleted)

    def save_image_decision(self, image_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            source_record = self._source_images.get(image_id)
            status = payload.get("status", "discarded")
            deleted_paths: list[str] | None = None
            if status == "discarded":
                self._manual_annotations.mark_image_deleted(image_id)
                deleted_paths = self._artifacts.delete_working_copy(image_id, source_record)

            decision = self._decisions.build(
                image_id=image_id,
                source_record=source_record,
                payload=payload,
                deleted_paths=deleted_paths,
            )
            self._decisions.save(decision)
            if status == "discarded":
                self._source_images.remove(image_id)
                self._manual_annotations.remove_image(image_id)
            return decision

    def export_generation_inputs(self, *, status: str = "accepted") -> dict[str, Any]:
        with self._lock:
            return self._manual_annotations.export_generation_inputs(
                status=status,
                include_record=self._should_export_manual_record,
            )

    def refresh_records(self) -> dict[str, Any]:
        with self._lock:
            self._source_images.refresh()
            self._apply_discarded_decisions()
            return self.dataset_summary()

    def _build_annotation_record(
        self,
        payload: dict[str, Any],
        source_record: dict[str, Any],
        image_size: tuple[int, int],
    ) -> dict[str, Any]:
        image_id = str(payload["image_id"])
        width, height = image_size
        bbox_xyxy = clamp_bbox(payload["bbox_xyxy"], width, height)
        annotation_id = str(uuid.uuid4())
        sample_id = f"{image_id}_{annotation_id[:8]}"
        paths = self._artifacts.paths_for(image_id, Path(source_record["image_path"]))

        return {
            "annotation_id": annotation_id,
            "sample_id": sample_id,
            "image_id": image_id,
            "source_dataset": source_record.get("source_dataset", "sa1b"),
            "source_image": source_record["image_path"],
            "source_annotation": source_record.get("annotation_path"),
            "source_archive": source_record.get("source_archive"),
            "archive_member": source_record.get("archive_member"),
            "image_dir": str(paths.image_dir),
            "original_image": str(paths.original_image),
            "target_gt_image": str(paths.target_gt_image),
            "annotation_json": str(paths.annotation_json),
            "image_size": {"width": width, "height": height},
            "bbox_xyxy": bbox_xyxy,
            "box_source": payload.get("box_source", "manual_draw"),
            "sam_annotation_id": payload.get("sam_annotation_id"),
            "object_hint": str(payload.get("object_hint") or ""),
            "notes": str(payload.get("notes") or ""),
            "status": payload.get("status", "accepted"),
            "created_at": utc_now(),
        }

    def _image_list_item(self, record: dict[str, Any]) -> dict[str, Any]:
        image_id = record["image_id"]
        return {
            "image_id": image_id,
            "image_url": f"/api/images/{image_id}/file",
            "has_sa_annotation": bool(record.get("annotation_path")),
            "manual_count": len(self._manual_annotations.accepted_for_image(image_id)),
            "decision": self._decisions.get(image_id),
        }

    def _active_records(self) -> list[dict[str, Any]]:
        return [record for record in self._source_images.records() if not self._decisions.is_discarded(record["image_id"])]

    def _apply_discarded_decisions(self) -> None:
        for record in self._source_images.records():
            image_id = record["image_id"]
            decision = self._decisions.get(image_id)
            if not decision or decision.get("status") != "discarded":
                continue
            self._manual_annotations.mark_image_deleted(image_id)
            deleted_paths = self._artifacts.delete_working_copy(image_id, record)
            self._source_images.remove(image_id)
            self._manual_annotations.remove_image(image_id)
            if deleted_paths and not decision.get("deleted_paths"):
                self._decisions.apply_deleted_paths(image_id, deleted_paths)

    def _should_export_manual_record(self, record: dict[str, Any]) -> bool:
        source_image = record.get("source_image")
        return bool(source_image) and Path(source_image).exists() and not self._decisions.is_discarded(record["image_id"])
