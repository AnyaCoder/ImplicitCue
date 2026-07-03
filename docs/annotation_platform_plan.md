# SA-1B Manual Cue Annotation Platform

## Goal

Build an annotation-first workflow. A human quickly selects high-quality small target boxes from SA-1B images, then exports clean teacher records that a closed multimodal model can use to generate questions, answers, edit instructions, and verification trajectories.

## Pipeline

```text
SA-1B images + optional SA annotations
  -> browser annotation platform
  -> per-image annotation folders with original image, target-marked GT image, and JSON
  -> generation_inputs.jsonl
  -> closed model question/trajectory generation
  -> downstream edit/QC/export pipeline
```

## Data Ownership

- `outputs/manual_annotations/<image_id>/annotation.json` is the authoritative per-image annotation file.
- `generation_inputs.jsonl` is a generated payload for closed model generation.
- `status=discarded` physically removes the current SA-1B working-copy image, matching SA annotation JSON, and per-image manual output folder. The decision log remains as deletion audit.
- New SA-1B shards can be queued through the annotation server while labeling continues. The server downloads/extracts shards in the background and refreshes the active image index after each shard.
- Shard ingest keeps only images whose long edge is at least 2000 pixels. Low-resolution images do not enter `image_root`, and matching annotation JSON files are skipped so orphan annotations are not retained.
- Prompt rules live outside per-sample JSON in a generator prompt/config file.
- Final SFT records must not include bbox, mask, crop, or coordinate fields in model input.

## Per-Image Annotation Shape

```json
{
  "image_id": "sa_223790",
  "source_dataset": "sa1b",
  "source_image": "datasets/sa1b/sa_000020_first1000/images/sa_223790.jpg",
  "source_annotation": null,
  "source_archive": "datasets/sa1b/archives/sa_000020.partial.tar.gz",
  "archive_member": "./sa_223790.jpg",
  "image_size": {"width": 2250, "height": 1500},
  "image_dir": "outputs/manual_annotations/sa_223790",
  "original_image": "outputs/manual_annotations/sa_223790/original.jpg",
  "target_gt_image": "outputs/manual_annotations/sa_223790/target_gt.jpg",
  "targets": [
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
  ],
  "updated_at": "2026-07-03T05:56:10Z"
}
```

`annotation.json` keeps image-level metadata at the top level and target-level metadata under `targets`.
Targets must not repeat image-level fields such as `image_id`, `source_image`, `image_dir`, `original_image`, `target_gt_image`, `annotation_json`, or `image_size`.
Targets do not store derived fields. The downstream generation export computes any context window it needs from `bbox_xyxy` and the image size.

## Review Loop

1. Load image.
2. Show optional SA-1B candidate boxes.
3. Human selects an existing box or draws a new one.
4. Platform saves one folder per source image: copied original, target-marked GT image, and `annotation.json`.
5. Export accepted records to `generation_inputs.jsonl`.
6. Closed model consumes the exported JSONL and separate prompt/config to generate task data.
