"""Filesystem artifacts for accepted manual annotations."""

from __future__ import annotations

import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from implicitcue.annotation.manual_annotations import accepted_records
from implicitcue.annotation.target_schema import target_payload
from implicitcue.annotation.time_utils import utc_now

__all__ = ["AnnotationArtifactPaths", "AnnotationArtifacts"]


@dataclass(frozen=True)
class AnnotationArtifactPaths:
    image_dir: Path
    original_image: Path
    target_gt_image: Path
    annotation_json: Path


class AnnotationArtifacts:
    """Own copied originals, GT images, per-image JSON, and cleanup."""

    def __init__(self, output_root: Path) -> None:
        self.output_root = output_root

    def paths_for(self, image_id: str, source_image: Path) -> AnnotationArtifactPaths:
        image_dir = self.output_root / image_id
        suffix = source_image.suffix.lower() if source_image.suffix else ".jpg"
        return AnnotationArtifactPaths(
            image_dir=image_dir,
            original_image=image_dir / f"original{suffix}",
            target_gt_image=image_dir / "target_gt.jpg",
            annotation_json=image_dir / "annotation.json",
        )

    def ensure_original(self, paths: AnnotationArtifactPaths, source_image: Path) -> None:
        paths.image_dir.mkdir(parents=True, exist_ok=True)
        if not paths.original_image.exists():
            shutil.copy2(source_image, paths.original_image)

    def rewrite_image(
        self,
        *,
        source_record: dict[str, Any],
        image_records: list[dict[str, Any]],
        image_size: tuple[int, int],
    ) -> AnnotationArtifactPaths:
        source_image = Path(source_record["image_path"])
        paths = self.paths_for(source_record["image_id"], source_image)
        self.ensure_original(paths, source_image)
        self._write_image_annotation_file(paths, source_record, image_records, image_size)
        self._write_target_gt_image(source_image, image_records, paths.target_gt_image)
        return paths

    def delete_working_copy(self, image_id: str, source_record: dict[str, Any]) -> list[str]:
        deleted_paths: list[str] = []
        paths = [Path(source_record["image_path"])]
        annotation_path = source_record.get("annotation_path")
        if annotation_path:
            paths.append(Path(annotation_path))

        image_dir = self.output_root / image_id
        for path in paths:
            if path.exists() and path.is_file():
                path.unlink()
                deleted_paths.append(str(path))
        if image_dir.exists():
            shutil.rmtree(image_dir)
            deleted_paths.append(str(image_dir))
        return deleted_paths

    def _write_image_annotation_file(
        self,
        paths: AnnotationArtifactPaths,
        source_record: dict[str, Any],
        image_records: list[dict[str, Any]],
        image_size: tuple[int, int],
    ) -> None:
        width, height = image_size
        payload = {
            "image_id": source_record["image_id"],
            "source_dataset": source_record.get("source_dataset", "sa1b"),
            "source_image": source_record["image_path"],
            "source_annotation": source_record.get("annotation_path"),
            "source_archive": source_record.get("source_archive"),
            "archive_member": source_record.get("archive_member"),
            "image_size": {"width": width, "height": height},
            "image_dir": str(paths.image_dir),
            "original_image": str(paths.original_image),
            "target_gt_image": str(paths.target_gt_image),
            "targets": [target_payload(record) for record in accepted_records(image_records)],
            "updated_at": utc_now(),
        }
        paths.annotation_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    def _write_target_gt_image(self, image_path: Path, image_records: list[dict[str, Any]], target_gt_image: Path) -> None:
        with Image.open(image_path) as image:
            rgb = image.convert("RGB")
            overlay = Image.new("RGBA", rgb.size, (0, 0, 0, 0))
            draw = ImageDraw.Draw(overlay)
            line_width = max(3, round(max(rgb.size) / 500))
            for index, record in enumerate(accepted_records(image_records), start=1):
                x1, y1, x2, y2 = record["bbox_xyxy"]
                draw.rectangle([x1, y1, x2, y2], fill=(255, 31, 31, 46), outline=(255, 31, 31, 255), width=line_width)
                label = f"T{index}"
                label_box = [x1, max(0, y1 - 18), x1 + 10 + len(label) * 8, y1]
                draw.rectangle(label_box, fill=(255, 31, 31, 220))
                draw.text((x1 + 4, label_box[1] + 2), label, fill=(255, 255, 255, 255))
            Image.alpha_composite(rgb.convert("RGBA"), overlay).convert("RGB").save(target_gt_image, quality=95)
