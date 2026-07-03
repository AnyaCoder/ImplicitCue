"""Run the manual SA-1B cue annotation web app."""

from __future__ import annotations

import argparse
from pathlib import Path

import uvicorn

from implicitcue.annotation.app import create_app
from implicitcue.annotation.ingest import ShardIngestConfig, ShardIngestManager
from implicitcue.annotation.store import AnnotationConfig, AnnotationStore


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image-root", type=Path, default=Path("datasets/sa1b/sa_000020_first1000/images"))
    parser.add_argument("--annotation-root", type=Path, default=Path("datasets/sa1b/sa_000020_first1000/annotations"))
    parser.add_argument("--source-records", type=Path, default=Path("datasets/sa1b/sa_000020_first1000/source_records.jsonl"))
    parser.add_argument("--output-root", type=Path, default=Path("outputs/manual_annotations"))
    parser.add_argument("--shard-root", type=Path, default=Path("datasets/sa1b/shards"))
    parser.add_argument("--context-scale", type=float, default=2.0)
    parser.add_argument("--min-ingest-long-edge", type=int, default=2000)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8020)
    args = parser.parse_args()

    args.image_root.mkdir(parents=True, exist_ok=True)
    args.annotation_root.mkdir(parents=True, exist_ok=True)
    args.shard_root.mkdir(parents=True, exist_ok=True)
    source_records = args.source_records if args.source_records.exists() else None
    annotation_root = args.annotation_root
    store = AnnotationStore(
        AnnotationConfig(
            image_root=args.image_root,
            annotation_root=annotation_root,
            source_records_path=source_records,
            output_root=args.output_root,
            context_scale=args.context_scale,
        )
    )
    ingest_manager = ShardIngestManager(
        ShardIngestConfig(
            shard_root=args.shard_root,
            image_root=args.image_root,
            annotation_root=annotation_root or args.annotation_root,
            min_long_edge=args.min_ingest_long_edge,
        ),
        store,
    )
    uvicorn.run(create_app(store, ingest_manager), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
