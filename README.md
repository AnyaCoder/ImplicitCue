# ImplicitCue

ImplicitCue is a research annotation platform for selecting small, reliable target boxes from high-resolution SA-1B images. The current repository focuses on the manual annotation desk and the clean per-image JSON artifacts used later for closed-model question and trajectory generation.

## Repository Contents

- `implicitcue/annotation/`: FastAPI backend modules for source image indexing, shard ingest, manual annotation persistence, discard decisions, and artifact writing.
- `implicitcue/cli/annotation_server.py`: backend entry point.
- `frontend/annotation-desk/`: React/Vite annotation desk.
- `docs/annotation_platform_plan.md`: current data shape and workflow notes.
- `AGENTS.md`: repository coding rules for future agent work.

Large datasets, generated outputs, model weights, logs, local environment files, and editor/agent local config are intentionally ignored by git.

## Environment

```bash
conda env create -f environment.yml
conda activate implicitcue
```

Install frontend dependencies:

```bash
cd frontend/annotation-desk
npm install
```

## Run The Annotation Desk

Start the backend from the repository root:

```bash
python -m implicitcue.cli.annotation_server \
  --host 0.0.0.0 \
  --port 8020
```

Start the frontend:

```bash
cd frontend/annotation-desk
npm run dev -- --host 0.0.0.0
```

The frontend talks to the backend under `/api/*`. The backend also serves the built frontend if `frontend/annotation-desk/dist` exists.

## Data Layout

Default local paths:

- Source images: `datasets/sa1b/sa_000020_first1000/images`
- Source SA annotations: `datasets/sa1b/sa_000020_first1000/annotations`
- Shard downloads/cache: `datasets/sa1b/shards`
- Manual annotation outputs: `outputs/manual_annotations`

Shard ingest keeps only images whose long edge is at least 2000 pixels. Low-resolution images do not enter `image_root`, and matching annotation JSON files are skipped to avoid orphan annotations.

## Annotation Output

Each accepted image gets one folder:

```text
outputs/manual_annotations/<image_id>/
  original.jpg
  target_gt.jpg
  annotation.json
```

`annotation.json` keeps image-level metadata once at the top level. Each target only stores the human-selected target facts:

```json
{
  "annotation_id": "a1b2c3d4-0000-0000-0000-000000000000",
  "sample_id": "sa_223790_a1b2c3d4",
  "bbox_xyxy": [1319, 650, 1359, 768],
  "box_source": "manual_draw",
  "sam_annotation_id": null,
  "object_hint": "",
  "notes": "",
  "status": "accepted",
  "created_at": "2026-07-03T05:55:12Z"
}
```

Derived context windows are computed later when exporting generation inputs; they are not stored in per-image annotation JSON.

## Verification

Backend syntax check:

```bash
python -m py_compile implicitcue/annotation/*.py implicitcue/cli/annotation_server.py
```

Frontend build:

```bash
cd frontend/annotation-desk
npm run build
```
