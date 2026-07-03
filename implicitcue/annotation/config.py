"""Configuration for the manual annotation modules."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

__all__ = ["AnnotationConfig"]


@dataclass(frozen=True)
class AnnotationConfig:
    image_root: Path
    output_root: Path
    source_records_path: Path | None = None
    annotation_root: Path | None = None
    context_scale: float = 2.0
