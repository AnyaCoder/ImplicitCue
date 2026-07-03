"""Source image index and SA-1B candidate box loading."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from PIL import Image

from implicitcue.annotation.config import AnnotationConfig
from implicitcue.annotation.geometry import xywh_to_xyxy
from implicitcue.annotation.jsonl import read_jsonl

__all__ = ["IMAGE_EXTENSIONS", "SourceImageIndex"]


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


class SourceImageIndex:
    """Index source images and their optional SA annotation files."""

    def __init__(self, config: AnnotationConfig) -> None:
        self.config = config
        self._records_by_id = self._load_records(config)

    def refresh(self) -> None:
        self._records_by_id = self._load_records(self.config)

    def get(self, image_id: str) -> dict[str, Any]:
        try:
            return self._records_by_id[image_id]
        except KeyError as exc:
            raise KeyError(f"Unknown image_id: {image_id}") from exc

    def remove(self, image_id: str) -> None:
        self._records_by_id.pop(image_id, None)

    def records(self) -> list[dict[str, Any]]:
        return list(self._records_by_id.values())

    def has(self, image_id: str) -> bool:
        return image_id in self._records_by_id

    def image_path(self, image_id: str) -> Path:
        return Path(self.get(image_id)["image_path"])

    def image_size(self, record: dict[str, Any]) -> tuple[int, int]:
        with Image.open(record["image_path"]) as image:
            return image.size

    def sa_boxes(self, record: dict[str, Any], *, image_area: int) -> list[dict[str, Any]]:
        annotation_path = record.get("annotation_path")
        if not annotation_path or not Path(annotation_path).exists():
            return []
        data = json.loads(Path(annotation_path).read_text(encoding="utf-8"))
        boxes = []
        for index, annotation in enumerate(data.get("annotations") or []):
            bbox_xywh = [round(float(value)) for value in annotation.get("bbox", [0, 0, 0, 0])]
            if bbox_xywh[2] <= 0 or bbox_xywh[3] <= 0:
                continue
            bbox_xyxy = xywh_to_xyxy(bbox_xywh)
            area = float(annotation.get("area") or (bbox_xywh[2] * bbox_xywh[3]))
            bbox_area = bbox_xywh[2] * bbox_xywh[3]
            boxes.append(
                {
                    "index": index,
                    "sam_annotation_id": annotation.get("id"),
                    "bbox_xywh": bbox_xywh,
                    "bbox_xyxy": bbox_xyxy,
                    "mask_area_ratio": round(area / max(1, image_area), 8),
                    "bbox_area_ratio": round(bbox_area / max(1, image_area), 8),
                    "predicted_iou": annotation.get("predicted_iou"),
                    "stability_score": annotation.get("stability_score"),
                }
            )
        boxes.sort(key=lambda item: (item["bbox_area_ratio"], -(item.get("predicted_iou") or 0)))
        return boxes

    def _load_records(self, config: AnnotationConfig) -> dict[str, dict[str, Any]]:
        records: list[dict[str, Any]] = []
        if config.source_records_path and config.source_records_path.exists():
            records.extend(read_jsonl(config.source_records_path))
        if config.image_root.exists():
            records.extend(
                {
                    "image_id": path.stem,
                    "source_dataset": "sa1b",
                    "image_path": str(path),
                    "annotation_path": None,
                }
                for path in sorted(config.image_root.rglob("*"))
                if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
            )

        by_id: dict[str, dict[str, Any]] = {}
        for record in records:
            image_path = Path(record.get("image_path") or record.get("source_image") or "")
            if not image_path.exists():
                continue
            image_id = str(record.get("image_id") or image_path.stem)
            next_record = dict(record)
            next_record["image_id"] = image_id
            next_record["image_path"] = str(image_path)
            annotation_path_value = next_record.get("annotation_path")
            if config.annotation_root and (not annotation_path_value or not Path(annotation_path_value).exists()):
                annotation_path = config.annotation_root / f"{image_id}.json"
                if annotation_path.exists():
                    next_record["annotation_path"] = str(annotation_path)
            by_id.setdefault(image_id, next_record)
        return dict(sorted(by_id.items()))
