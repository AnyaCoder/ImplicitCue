"""Image decision log for discard audit records."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from implicitcue.annotation.jsonl import read_jsonl
from implicitcue.annotation.time_utils import utc_now

__all__ = ["ImageDecisionLog"]


class ImageDecisionLog:
    def __init__(self, output_root: Path) -> None:
        self.path = output_root / "image_decisions.jsonl"
        self._decisions = self._load()

    def get(self, image_id: str) -> dict[str, Any] | None:
        return self._decisions.get(image_id)

    def is_discarded(self, image_id: str) -> bool:
        return self._decisions.get(image_id, {}).get("status") == "discarded"

    def discarded_count(self) -> int:
        return sum(1 for record in self._decisions.values() if record.get("status") == "discarded")

    def save(self, record: dict[str, Any]) -> dict[str, Any]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
        self._decisions[record["image_id"]] = record
        return record

    def build(
        self,
        *,
        image_id: str,
        source_record: dict[str, Any],
        payload: dict[str, Any],
        deleted_paths: list[str] | None = None,
    ) -> dict[str, Any]:
        record = {
            "image_id": image_id,
            "source_image": source_record["image_path"],
            "source_annotation": source_record.get("annotation_path"),
            "status": payload.get("status", "discarded"),
            "reason": str(payload.get("reason") or ""),
            "notes": str(payload.get("notes") or ""),
            "created_at": utc_now(),
        }
        if deleted_paths is not None:
            record["deleted_paths"] = deleted_paths
        return record

    def apply_deleted_paths(self, image_id: str, deleted_paths: list[str]) -> dict[str, Any]:
        current = self._decisions[image_id]
        applied = {**current, "deleted_paths": deleted_paths, "delete_applied_at": utc_now()}
        return self.save(applied)

    def _load(self) -> dict[str, dict[str, Any]]:
        decisions: dict[str, dict[str, Any]] = {}
        if not self.path.exists():
            return decisions
        for record in read_jsonl(self.path):
            if record.get("image_id"):
                decisions[record["image_id"]] = record
        return decisions
