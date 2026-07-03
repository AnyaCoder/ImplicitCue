export const PAGE_SIZE = 80;

export type DatasetSummary = {
  image_count: number;
  with_sa_annotations: number;
  manual_annotations: number;
  discarded_images: number;
  image_root: string;
  annotation_root: string | null;
  output_root: string;
};

export type ImageListItem = {
  image_id: string;
  image_url: string;
  has_sa_annotation: boolean;
  manual_count: number;
  decision?: ImageDecision | null;
};

export type ImageListResponse = {
  offset: number;
  limit: number;
  total: number;
  items: ImageListItem[];
};

export type ImageDecision = {
  image_id: string;
  status: string;
  reason: string;
  notes: string;
  created_at: string;
};

export type BBox = [number, number, number, number];

export type SaBox = {
  index: number;
  sam_annotation_id: number | null;
  bbox_xywh: BBox;
  bbox_xyxy: BBox;
  mask_area_ratio: number;
  bbox_area_ratio: number;
  predicted_iou: number | null;
  stability_score: number | null;
};

export type ManualAnnotation = {
  annotation_id: string;
  sample_id: string;
  bbox_xyxy: BBox;
  box_source: string;
  sam_annotation_id: number | null;
  object_hint: string;
  notes: string;
  status: string;
  created_at: string;
};

export type ImageDetail = {
  image_id: string;
  image_url: string;
  source_image: string;
  source_annotation: string | null;
  image_size: { width: number; height: number };
  sa_boxes: SaBox[];
  manual_annotations: ManualAnnotation[];
  image_decision?: ImageDecision | null;
};

export type IngestTask = {
  task_id: string;
  source: string;
  status: "queued" | "running" | "downloading" | "extracting" | "done" | "error";
  message: string;
  downloaded_bytes: number;
  total_bytes: number | null;
  extracted_files: number;
  images_added: number;
  annotations_added: number;
  images_skipped_low_resolution: number;
  annotations_skipped_without_image: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
};

export type IngestStatus = {
  running: boolean;
  tasks: IngestTask[];
};

export type SavePayload = {
  image_id: string;
  bbox_xyxy: BBox;
  box_source: string;
  sam_annotation_id: number | null;
  object_hint: string;
  notes: string;
  status: string;
};

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || response.statusText);
  }
  return (await response.json()) as T;
}

export function fetchDataset(): Promise<DatasetSummary> {
  return apiJson<DatasetSummary>("/api/dataset");
}

export function fetchImages(offset: number, limit = PAGE_SIZE): Promise<ImageListResponse> {
  return apiJson<ImageListResponse>(`/api/images?offset=${Math.max(0, offset)}&limit=${limit}`);
}

export function fetchImageDetail(imageId: string): Promise<ImageDetail> {
  return apiJson<ImageDetail>(`/api/images/${imageId}`);
}

export function saveAnnotation(payload: SavePayload): Promise<ManualAnnotation> {
  return apiJson<ManualAnnotation>("/api/annotations", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function deleteAnnotation(annotationId: string): Promise<ManualAnnotation> {
  return apiJson<ManualAnnotation>(`/api/annotations/${annotationId}`, { method: "DELETE" });
}

export function saveImageDecision(
  imageId: string,
  payload: { status: string; reason: string; notes: string },
): Promise<ImageDecision> {
  return apiJson<ImageDecision>(`/api/images/${imageId}/decision`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function exportGenerationInputs(status: string): Promise<{ records: number; output_path: string }> {
  return apiJson<{ records: number; output_path: string }>("/api/export/generation-inputs", {
    method: "POST",
    body: JSON.stringify({ status }),
  });
}

export function fetchIngestStatus(): Promise<IngestStatus> {
  return apiJson<IngestStatus>("/api/ingest/status");
}

export function queueShardIngest(sources: string[]): Promise<{ accepted: number; tasks: IngestTask[] }> {
  return apiJson<{ accepted: number; tasks: IngestTask[] }>("/api/ingest/shards", {
    method: "POST",
    body: JSON.stringify({ sources }),
  });
}
