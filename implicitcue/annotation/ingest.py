"""Background SA-1B shard ingestion for the annotation app."""

from __future__ import annotations

import hashlib
import io
import shutil
import tarfile
import threading
import time
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from PIL import Image

__all__ = ["RefreshableImageStore", "ShardIngestConfig", "ShardIngestManager"]


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
DEFAULT_MIN_LONG_EDGE = 2000


@dataclass(frozen=True)
class ShardIngestConfig:
    shard_root: Path
    image_root: Path
    annotation_root: Path | None = None
    min_long_edge: int = DEFAULT_MIN_LONG_EDGE


class RefreshableImageStore(Protocol):
    def refresh_records(self) -> dict[str, Any]:
        """Refresh the source image index after new shard files land."""
        ...


class ShardIngestManager:
    def __init__(self, config: ShardIngestConfig, store: RefreshableImageStore) -> None:
        self.config = config
        self.store = store
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sa1b-ingest")
        self._tasks: dict[str, dict[str, Any]] = {}

    def submit(self, sources: list[str]) -> dict[str, Any]:
        tasks = []
        for source in sources:
            clean_source = source.strip()
            if not clean_source:
                continue
            task_id = str(uuid.uuid4())
            task = {
                "task_id": task_id,
                "source": clean_source,
                "status": "queued",
                "message": "",
                "downloaded_bytes": 0,
                "total_bytes": None,
                "extracted_files": 0,
                "images_added": 0,
                "annotations_added": 0,
                "images_skipped_low_resolution": 0,
                "annotations_skipped_without_image": 0,
                "created_at": _utc_now(),
                "started_at": None,
                "completed_at": None,
            }
            with self._lock:
                self._tasks[task_id] = task
            self._executor.submit(self._run_task, task_id)
            tasks.append(task)
        return {"accepted": len(tasks), "tasks": tasks}

    def status(self) -> dict[str, Any]:
        with self._lock:
            tasks = sorted(self._tasks.values(), key=lambda task: task["created_at"], reverse=True)
            return {
                "running": any(task["status"] in {"queued", "running", "downloading", "extracting"} for task in tasks),
                "tasks": [dict(task) for task in tasks],
            }

    def _run_task(self, task_id: str) -> None:
        try:
            self._patch_task(task_id, status="running", started_at=_utc_now(), message="starting")
            archive_path = self._resolve_source(task_id)
            self._patch_task(task_id, status="extracting", message=f"extracting {archive_path.name}")
            extracted = self._ingest_path(archive_path)
            summary = self.store.refresh_records()
            self._patch_task(
                task_id,
                status="done",
                message=_done_message(summary["image_count"], extracted),
                completed_at=_utc_now(),
                **extracted,
            )
        except Exception as exc:  # pragma: no cover - surfaced through status endpoint.
            self._patch_task(task_id, status="error", message=str(exc), completed_at=_utc_now())

    def _resolve_source(self, task_id: str) -> Path:
        task = self._task(task_id)
        source = str(task["source"])
        parsed = urllib.parse.urlparse(source)
        if parsed.scheme in {"http", "https"}:
            return self._download(task_id, source)
        path = Path(source).expanduser()
        if not path.exists():
            raise FileNotFoundError(f"Shard source does not exist: {path}")
        return path

    def _download(self, task_id: str, source: str) -> Path:
        self.config.shard_root.mkdir(parents=True, exist_ok=True)
        parsed = urllib.parse.urlparse(source)
        filename = Path(parsed.path).name
        if not filename:
            filename = f"{hashlib.sha256(source.encode('utf-8')).hexdigest()[:16]}.tar"
        destination = self.config.shard_root / filename
        if destination.exists():
            self._patch_task(task_id, status="downloading", message=f"using cached {destination.name}")
            return destination

        partial = destination.with_suffix(destination.suffix + ".part")
        request = urllib.request.Request(source, headers={"User-Agent": "ImplicitCue-SA1B-Ingest/1.0"})
        self._patch_task(task_id, status="downloading", message=f"downloading {filename}")
        with urllib.request.urlopen(request, timeout=60) as response:
            total = response.headers.get("Content-Length")
            total_bytes = int(total) if total and total.isdigit() else None
            self._patch_task(task_id, total_bytes=total_bytes)
            downloaded = 0
            with partial.open("wb") as handle:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    handle.write(chunk)
                    downloaded += len(chunk)
                    self._patch_task(task_id, downloaded_bytes=downloaded)
        partial.replace(destination)
        return destination

    def _ingest_path(self, path: Path) -> dict[str, int]:
        if path.is_dir():
            return self._ingest_directory(path)
        if tarfile.is_tarfile(path):
            return self._ingest_tar(path)
        return self._copy_one(path)

    def _ingest_directory(self, path: Path) -> dict[str, int]:
        totals = _empty_totals()
        files = [item for item in sorted(path.rglob("*")) if item.is_file()]
        for item in files:
            if item.suffix.lower() in IMAGE_EXTENSIONS:
                _add_totals(totals, self._copy_one(item))
        for item in files:
            if item.suffix.lower() == ".json":
                _add_totals(totals, self._copy_one(item))
        return totals

    def _ingest_tar(self, path: Path) -> dict[str, int]:
        totals = _empty_totals()
        with tarfile.open(path) as archive:
            members = [member for member in archive.getmembers() if member.isfile()]
            for member in members:
                if Path(member.name).suffix.lower() in IMAGE_EXTENSIONS:
                    _add_totals(totals, self._ingest_tar_image_member(archive, member))
            for member in members:
                if Path(member.name).suffix.lower() == ".json":
                    _add_totals(totals, self._ingest_tar_annotation_member(archive, member))
        return totals

    def _ingest_tar_image_member(self, archive: tarfile.TarFile, member: tarfile.TarInfo) -> dict[str, int]:
        extracted = archive.extractfile(member)
        if extracted is None:
            return _empty_totals()
        with extracted:
            data = extracted.read()
        totals = _empty_totals()
        if not _is_high_resolution_image(data, self.config.min_long_edge):
            totals["images_skipped_low_resolution"] = 1
            return totals
        self.config.image_root.mkdir(parents=True, exist_ok=True)
        target = self.config.image_root / Path(member.name).name
        partial = target.with_suffix(target.suffix + ".part")
        partial.write_bytes(data)
        partial.replace(target)
        totals["extracted_files"] = 1
        totals["images_added"] = 1
        return totals

    def _ingest_tar_annotation_member(self, archive: tarfile.TarFile, member: tarfile.TarInfo) -> dict[str, int]:
        if self.config.annotation_root is None:
            return _empty_totals()
        source_name = Path(member.name).name
        image_id = Path(source_name).stem
        totals = _empty_totals()
        if not self._ingested_image_exists(image_id):
            self._delete_annotation_if_orphaned(image_id)
            totals["annotations_skipped_without_image"] = 1
            return totals
        extracted = archive.extractfile(member)
        if extracted is None:
            return totals
        self.config.annotation_root.mkdir(parents=True, exist_ok=True)
        target = self.config.annotation_root / source_name
        partial = target.with_suffix(target.suffix + ".part")
        with extracted, partial.open("wb") as handle:
            shutil.copyfileobj(extracted, handle)
        partial.replace(target)
        totals["extracted_files"] = 1
        totals["annotations_added"] = 1
        return totals

    def _copy_one(self, path: Path) -> dict[str, int]:
        suffix = path.suffix.lower()
        target_root = self._target_root_for_suffix(suffix)
        if target_root is None:
            return _empty_totals()
        if suffix in IMAGE_EXTENSIONS:
            return self._copy_image(path)
        if suffix == ".json":
            return self._copy_annotation(path)
        return _empty_totals()

    def _copy_image(self, path: Path) -> dict[str, int]:
        totals = _empty_totals()
        if not _is_high_resolution_image_path(path, self.config.min_long_edge):
            totals["images_skipped_low_resolution"] = 1
            return totals
        target_root = self.config.image_root
        target_root.mkdir(parents=True, exist_ok=True)
        target = target_root / path.name
        if path.resolve() != target.resolve():
            partial = target.with_suffix(target.suffix + ".part")
            shutil.copy2(path, partial)
            partial.replace(target)
        totals["extracted_files"] = 1
        totals["images_added"] = 1
        return totals

    def _copy_annotation(self, path: Path) -> dict[str, int]:
        totals = _empty_totals()
        image_id = path.stem
        if not self._ingested_image_exists(image_id):
            self._delete_annotation_if_orphaned(image_id)
            totals["annotations_skipped_without_image"] = 1
            return totals
        if self.config.annotation_root is None:
            return totals
        self.config.annotation_root.mkdir(parents=True, exist_ok=True)
        target = self.config.annotation_root / path.name
        if path.resolve() != target.resolve():
            partial = target.with_suffix(target.suffix + ".part")
            shutil.copy2(path, partial)
            partial.replace(target)
        totals["extracted_files"] = 1
        totals["annotations_added"] = 1
        return totals

    def _target_root_for_suffix(self, suffix: str) -> Path | None:
        if suffix in IMAGE_EXTENSIONS:
            return self.config.image_root
        if suffix == ".json" and self.config.annotation_root is not None:
            return self.config.annotation_root
        return None

    def _ingested_image_exists(self, image_id: str) -> bool:
        return any((self.config.image_root / f"{image_id}{extension}").exists() for extension in IMAGE_EXTENSIONS)

    def _delete_annotation_if_orphaned(self, image_id: str) -> None:
        if self.config.annotation_root is None or self._ingested_image_exists(image_id):
            return
        annotation_path = self.config.annotation_root / f"{image_id}.json"
        if annotation_path.exists():
            annotation_path.unlink()

    def _task(self, task_id: str) -> dict[str, Any]:
        with self._lock:
            return dict(self._tasks[task_id])

    def _patch_task(self, task_id: str, **updates: Any) -> None:
        with self._lock:
            self._tasks[task_id].update(updates)


def _empty_totals() -> dict[str, int]:
    return {
        "extracted_files": 0,
        "images_added": 0,
        "annotations_added": 0,
        "images_skipped_low_resolution": 0,
        "annotations_skipped_without_image": 0,
    }


def _add_totals(target: dict[str, int], source: dict[str, int]) -> None:
    for key, value in source.items():
        target[key] += value


def _utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _done_message(active_images: int, totals: dict[str, int]) -> str:
    skipped = totals["images_skipped_low_resolution"]
    if skipped:
        return f"ready: {active_images} active images, skipped {skipped} low-res"
    return f"ready: {active_images} active images"


def _is_high_resolution_image_path(path: Path, min_long_edge: int) -> bool:
    with Image.open(path) as image:
        return max(image.size) >= min_long_edge


def _is_high_resolution_image(data: bytes, min_long_edge: int) -> bool:
    with Image.open(io.BytesIO(data)) as image:
        return max(image.size) >= min_long_edge
