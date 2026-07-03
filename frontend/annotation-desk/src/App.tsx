import {
  ArchiveX,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  BoxSelect,
  Check,
  Download,
  LoaderCircle,
  MousePointer2,
  Pencil,
  RotateCcw,
  RefreshCcw,
  Save,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { KeyboardEvent, MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PAGE_SIZE,
  deleteAnnotation,
  exportGenerationInputs as exportGenerationInputsApi,
  fetchDataset,
  fetchImageDetail,
  fetchImages,
  fetchIngestStatus,
  queueShardIngest,
  saveAnnotation,
  saveImageDecision,
} from "./api";
import type { BBox, DatasetSummary, ImageDetail, ImageListResponse, IngestStatus, IngestTask, ManualAnnotation, SaBox, SavePayload } from "./api";
import { bboxArea, bboxLabel, boxArea, boxColor, hitTest, hitTestAnnotations, hitTestDrafts, normalizeBbox } from "./boxes";

type Toast = {
  tone: "ok" | "warn" | "error";
  message: string;
};

type ToolMode = "select" | "draw";

type DraftBox = {
  id: string;
  bbox_xyxy: BBox;
};

type DeleteTarget =
  | { kind: "sa"; index: number; label: string }
  | { kind: "draft"; id: string; label: string }
  | { kind: "saved"; annotationId: string; label: string };

const MIN_DRAW_SIZE = 4;
const ZOOM_STEP = 0.25;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;

function formatBytes(value: number | null): string {
  if (!value) {
    return "-";
  }
  if (value < 1024 * 1024) {
    return `${Math.round(value / 1024)} KB`;
  }
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function taskProgress(task: IngestTask): number | null {
  if (!task.total_bytes || task.total_bytes <= 0) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round((task.downloaded_bytes / task.total_bytes) * 100)));
}

function App() {
  const [dataset, setDataset] = useState<DatasetSummary | null>(null);
  const [imagePage, setImagePage] = useState<ImageListResponse | null>(null);
  const [pageOffset, setPageOffset] = useState(0);
  const [activeImageId, setActiveImageId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ImageDetail | null>(null);
  const [selectedBoxes, setSelectedBoxes] = useState<Set<number>>(new Set());
  const [hiddenSaBoxes, setHiddenSaBoxes] = useState<Set<number>>(new Set());
  const [draftBoxes, setDraftBoxes] = useState<DraftBox[]>([]);
  const [selectedDraftBoxes, setSelectedDraftBoxes] = useState<Set<string>>(new Set());
  const [selectedSavedAnnotations, setSelectedSavedAnnotations] = useState<Set<string>>(new Set());
  const [hoveredBox, setHoveredBox] = useState<number | null>(null);
  const [hoveredDraftBox, setHoveredDraftBox] = useState<string | null>(null);
  const [hoveredSavedAnnotation, setHoveredSavedAnnotation] = useState<string | null>(null);
  const [drawingDraft, setDrawingDraft] = useState<{ start: { x: number; y: number }; current: { x: number; y: number } } | null>(null);
  const [toolMode, setToolMode] = useState<ToolMode>("select");
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fitScale, setFitScale] = useState(1);
  const [objectHint, setObjectHint] = useState("");
  const [notes, setNotes] = useState("");
  const [discardReason, setDiscardReason] = useState("");
  const [query, setQuery] = useState("");
  const [shardSources, setShardSources] = useState("");
  const [ingestStatus, setIngestStatus] = useState<IngestStatus>({ running: false, tasks: [] });
  const [loading, setLoading] = useState(true);
  const [pageLoading, setPageLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [ingestLoading, setIngestLoading] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);

  const loadPage = useCallback(async (offset: number) => {
    setPageLoading(true);
    try {
      const [summary, page] = await Promise.all([fetchDataset(), fetchImages(offset, PAGE_SIZE)]);
      setDataset(summary);
      setImagePage(page);
      setPageOffset(page.offset);
      return page;
    } finally {
      setPageLoading(false);
    }
  }, []);

  const refreshCurrentPage = useCallback(async () => {
    const page = await loadPage(pageOffset);
    setActiveImageId((current) => {
      if (current && page.items.some((item) => item.image_id === current)) {
        return current;
      }
      return page.items[0]?.image_id ?? null;
    });
  }, [loadPage, pageOffset]);

  const refreshIngestStatus = useCallback(async () => {
    const status = await fetchIngestStatus();
    setIngestStatus(status);
    return status;
  }, []);

  useEffect(() => {
    setLoading(true);
    loadPage(0)
      .then((page) => setActiveImageId(page.items[0]?.image_id ?? null))
      .catch((error) => setToast({ tone: "error", message: error.message }))
      .finally(() => setLoading(false));
  }, [loadPage]);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const status = await fetchIngestStatus();
        if (cancelled) {
          return;
        }
        setIngestStatus(status);
        if (status.running || status.tasks.length > 0) {
          await refreshCurrentPage();
        }
      } catch (error) {
        if (!cancelled) {
          setToast({ tone: "error", message: error instanceof Error ? error.message : "ingest status failed" });
        }
      }
    };
    void tick();
    const interval = window.setInterval(() => void tick(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [refreshCurrentPage]);

  useEffect(() => {
    if (!activeImageId) {
      return;
    }
    let cancelled = false;
    setSelectedBoxes(new Set());
    setSelectedDraftBoxes(new Set());
    setSelectedSavedAnnotations(new Set());
    setHiddenSaBoxes(new Set());
    setDraftBoxes([]);
    setDrawingDraft(null);
    setHoveredBox(null);
    setHoveredDraftBox(null);
    setHoveredSavedAnnotation(null);
    setDeleteTarget(null);
    setConfirmDiscardOpen(false);
    setZoom(1);
    setObjectHint("");
    setNotes("");
    setDetail(null);
    fetchImageDetail(activeImageId)
      .then((nextDetail) => {
        if (!cancelled) {
          setDetail(nextDetail);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setToast({ tone: "error", message: error.message });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeImageId]);

  useEffect(() => {
    if (!detail || !frameRef.current) {
      return;
    }
    const updateFitScale = () => {
      if (!frameRef.current) {
        return;
      }
      const rect = frameRef.current.getBoundingClientRect();
      const nextScale = Math.min(rect.width / detail.image_size.width, rect.height / detail.image_size.height, 1);
      setFitScale(Number.isFinite(nextScale) && nextScale > 0 ? nextScale : 1);
    };
    updateFitScale();
    const resizeObserver = new ResizeObserver(updateFitScale);
    resizeObserver.observe(frameRef.current);
    window.addEventListener("resize", updateFitScale);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", updateFitScale);
    };
  }, [detail]);

  const items = imagePage?.items ?? [];
  const filteredItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return items;
    }
    return items.filter((item) => item.image_id.toLowerCase().includes(needle));
  }, [items, query]);

  const activeIndex = items.findIndex((item) => item.image_id === activeImageId);

  const selectedSaBoxes = useMemo(() => {
    if (!detail) {
      return [];
    }
    return detail.sa_boxes.filter((box) => selectedBoxes.has(box.index) && !hiddenSaBoxes.has(box.index));
  }, [detail, hiddenSaBoxes, selectedBoxes]);

  const selectedDraftBoxRecords = useMemo(() => {
    return draftBoxes.filter((box) => selectedDraftBoxes.has(box.id));
  }, [draftBoxes, selectedDraftBoxes]);

  const savedTargetRecords = useMemo(() => detail?.manual_annotations ?? [], [detail]);

  const visibleSaBoxes = useMemo(() => {
    return detail ? detail.sa_boxes.filter((box) => !hiddenSaBoxes.has(box.index)) : [];
  }, [detail, hiddenSaBoxes]);

  const hitSortedBoxes = useMemo(() => {
    return visibleSaBoxes.slice().sort((a, b) => boxArea(a) - boxArea(b));
  }, [visibleSaBoxes]);

  const hitSortedDraftBoxes = useMemo(() => {
    return draftBoxes.slice().sort((a, b) => bboxArea(a.bbox_xyxy) - bboxArea(b.bbox_xyxy));
  }, [draftBoxes]);

  const hitSortedSavedTargets = useMemo(() => {
    return savedTargetRecords.slice().sort((a, b) => bboxArea(a.bbox_xyxy) - bboxArea(b.bbox_xyxy));
  }, [savedTargetRecords]);

  const selectedCount = selectedSaBoxes.length + selectedDraftBoxRecords.length;
  const imageDisplayWidth = detail ? Math.max(1, Math.round(detail.image_size.width * fitScale * zoom)) : 0;
  const imageDisplayHeight = detail ? Math.max(1, Math.round(detail.image_size.height * fitScale * zoom)) : 0;

  function imagePointFromMouse(event: MouseEvent): { x: number; y: number } | null {
    if (!detail || !imageRef.current) {
      return null;
    }
    const rect = imageRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return null;
    }
    return {
      x: ((event.clientX - rect.left) / rect.width) * detail.image_size.width,
      y: ((event.clientY - rect.top) / rect.height) * detail.image_size.height,
    };
  }

  function onOverlayMove(event: MouseEvent<SVGSVGElement>) {
    if (!detail) {
      return;
    }
    const point = imagePointFromMouse(event);
    if (toolMode === "draw" && drawingDraft && point) {
      setDrawingDraft((current) => (current ? { ...current, current: point } : null));
      return;
    }
    const draftHit = point ? hitTestDrafts(hitSortedDraftBoxes, point) : null;
    const savedHit = !draftHit && point ? hitTestAnnotations(hitSortedSavedTargets, point) : null;
    setHoveredDraftBox(draftHit);
    setHoveredSavedAnnotation(savedHit);
    setHoveredBox(draftHit || savedHit ? null : point ? hitTest(hitSortedBoxes, point) : null);
  }

  function toggleBox(boxIndex: number) {
    setSelectedBoxes((current) => {
      const next = new Set(current);
      if (next.has(boxIndex)) {
        next.delete(boxIndex);
      } else {
        next.add(boxIndex);
      }
      return next;
    });
  }

  function toggleDraftBox(boxId: string) {
    setSelectedDraftBoxes((current) => {
      const next = new Set(current);
      if (next.has(boxId)) {
        next.delete(boxId);
      } else {
        next.add(boxId);
      }
      return next;
    });
  }

  function toggleSavedAnnotation(annotationId: string) {
    setSelectedSavedAnnotations((current) => {
      const next = new Set(current);
      if (next.has(annotationId)) {
        next.delete(annotationId);
      } else {
        next.add(annotationId);
      }
      return next;
    });
  }

  function onOverlayClick(event: MouseEvent<SVGSVGElement>) {
    if (toolMode === "draw") {
      return;
    }
    const point = imagePointFromMouse(event);
    const targetDraft = point ? hitTestDrafts(hitSortedDraftBoxes, point) : hoveredDraftBox;
    if (targetDraft) {
      toggleDraftBox(targetDraft);
      setHoveredDraftBox(targetDraft);
      setHoveredSavedAnnotation(null);
      setHoveredBox(null);
      return;
    }
    const targetSaved = point ? hitTestAnnotations(hitSortedSavedTargets, point) : hoveredSavedAnnotation;
    if (targetSaved) {
      toggleSavedAnnotation(targetSaved);
      setHoveredSavedAnnotation(targetSaved);
      setHoveredDraftBox(null);
      setHoveredBox(null);
      return;
    }
    const targetBox = point ? hitTest(hitSortedBoxes, point) : hoveredBox;
    if (targetBox === null) {
      return;
    }
    toggleBox(targetBox);
    setHoveredBox(targetBox);
    setHoveredSavedAnnotation(null);
  }

  function onOverlayMouseDown(event: MouseEvent<SVGSVGElement>) {
    if (toolMode !== "draw") {
      return;
    }
    const point = imagePointFromMouse(event);
    if (!point) {
      return;
    }
    event.preventDefault();
    setDrawingDraft({ start: point, current: point });
  }

  function onOverlayMouseUp(event: MouseEvent<SVGSVGElement>) {
    if (toolMode !== "draw" || !drawingDraft) {
      return;
    }
    const point = imagePointFromMouse(event);
    const nextBbox = normalizeBbox(drawingDraft.start, point ?? drawingDraft.current);
    const [x1, y1, x2, y2] = nextBbox;
    setDrawingDraft(null);
    if (x2 - x1 < MIN_DRAW_SIZE || y2 - y1 < MIN_DRAW_SIZE) {
      return;
    }
    const id = `draft_${Date.now()}_${Math.round(x1)}_${Math.round(y1)}`;
    setDraftBoxes((current) => [...current, { id, bbox_xyxy: nextBbox }]);
    setSelectedDraftBoxes((current) => new Set(current).add(id));
    setHoveredDraftBox(id);
    setHoveredSavedAnnotation(null);
    setHoveredBox(null);
  }

  function onOverlayKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (!visibleSaBoxes.length && !draftBoxes.length && !savedTargetRecords.length) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      if (hoveredDraftBox !== null) {
        event.preventDefault();
        toggleDraftBox(hoveredDraftBox);
        return;
      }
      if (hoveredSavedAnnotation !== null) {
        event.preventDefault();
        toggleSavedAnnotation(hoveredSavedAnnotation);
        return;
      }
      if (hoveredBox !== null) {
        event.preventDefault();
        toggleBox(hoveredBox);
      }
      return;
    }
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    const focusableBoxes = [
      ...draftBoxes.map((box) => ({ kind: "draft" as const, id: box.id })),
      ...savedTargetRecords.map((record) => ({ kind: "saved" as const, id: record.annotation_id })),
      ...visibleSaBoxes.map((box) => ({ kind: "sa" as const, id: box.index })),
    ];
    const currentPosition = focusableBoxes.findIndex((box) =>
      box.kind === "draft" ? hoveredDraftBox === box.id : box.kind === "saved" ? hoveredSavedAnnotation === box.id : hoveredBox === box.id,
    );
    const nextPosition =
      currentPosition === -1 ? (delta > 0 ? 0 : focusableBoxes.length - 1) : (currentPosition + delta + focusableBoxes.length) % focusableBoxes.length;
    const nextBox = focusableBoxes[nextPosition];
    if (nextBox.kind === "draft") {
      setHoveredDraftBox(nextBox.id);
      setHoveredSavedAnnotation(null);
      setHoveredBox(null);
    } else if (nextBox.kind === "saved") {
      setHoveredDraftBox(null);
      setHoveredSavedAnnotation(nextBox.id);
      setHoveredBox(null);
    } else {
      setHoveredDraftBox(null);
      setHoveredSavedAnnotation(null);
      setHoveredBox(nextBox.id);
    }
  }

  async function saveBox(payload: SavePayload): Promise<ManualAnnotation> {
    return saveAnnotation(payload);
  }

  function addSavedAnnotation(record: ManualAnnotation) {
    setDetail((current) => {
      if (!current || current.manual_annotations.some((item) => item.annotation_id === record.annotation_id)) {
        return current;
      }
      return { ...current, manual_annotations: [...current.manual_annotations, record] };
    });
  }

  async function saveSingleSaBox(box: SaBox) {
    if (!detail) {
      return;
    }
    setSaving(true);
    try {
      const saved = await saveBox({
        image_id: detail.image_id,
        bbox_xyxy: box.bbox_xyxy,
        box_source: "sa1b_box",
        sam_annotation_id: box.sam_annotation_id,
        object_hint: objectHint.trim(),
        notes: notes.trim(),
        status: "accepted",
      });
      addSavedAnnotation(saved);
      setSelectedBoxes((current) => {
        const next = new Set(current);
        next.delete(box.index);
        return next;
      });
      setToast({ tone: "ok", message: `saved #${box.index}` });
      await refreshCurrentPage();
    } catch (error) {
      setToast({ tone: "error", message: error instanceof Error ? error.message : "save failed" });
    } finally {
      setSaving(false);
    }
  }

  async function saveSingleDraftBox(box: DraftBox) {
    if (!detail) {
      return;
    }
    setSaving(true);
    try {
      const saved = await saveBox({
        image_id: detail.image_id,
        bbox_xyxy: box.bbox_xyxy,
        box_source: "manual_draw",
        sam_annotation_id: null,
        object_hint: objectHint.trim(),
        notes: notes.trim(),
        status: "accepted",
      });
      addSavedAnnotation(saved);
      setDraftBoxes((current) => current.filter((item) => item.id !== box.id));
      setSelectedDraftBoxes((current) => {
        const next = new Set(current);
        next.delete(box.id);
        return next;
      });
      setToast({ tone: "ok", message: "saved manual box" });
      await refreshCurrentPage();
    } catch (error) {
      setToast({ tone: "error", message: error instanceof Error ? error.message : "save failed" });
    } finally {
      setSaving(false);
    }
  }

  async function saveSelectedBoxes() {
    if (!detail || selectedCount === 0) {
      return;
    }
    setSaving(true);
    try {
      const savedRecords: ManualAnnotation[] = [];
      for (const box of selectedSaBoxes) {
        const payload: SavePayload = {
          image_id: detail.image_id,
          bbox_xyxy: box.bbox_xyxy,
          box_source: "sa1b_box",
          sam_annotation_id: box.sam_annotation_id,
          object_hint: objectHint.trim(),
          notes: notes.trim(),
          status: "accepted",
        };
        savedRecords.push(await saveBox(payload));
      }
      for (const box of selectedDraftBoxRecords) {
        const payload: SavePayload = {
          image_id: detail.image_id,
          bbox_xyxy: box.bbox_xyxy,
          box_source: "manual_draw",
          sam_annotation_id: null,
          object_hint: objectHint.trim(),
          notes: notes.trim(),
          status: "accepted",
        };
        savedRecords.push(await saveBox(payload));
      }
      savedRecords.forEach(addSavedAnnotation);
      setToast({ tone: "ok", message: `saved ${selectedCount} box${selectedCount > 1 ? "es" : ""}` });
      setSelectedBoxes(new Set());
      setSelectedDraftBoxes(new Set());
      setDraftBoxes((current) => current.filter((box) => !selectedDraftBoxes.has(box.id)));
      setObjectHint("");
      setNotes("");
      await refreshCurrentPage();
    } catch (error) {
      setToast({ tone: "error", message: error instanceof Error ? error.message : "save failed" });
    } finally {
      setSaving(false);
    }
  }

  async function discardImage() {
    if (!detail) {
      return;
    }
    const removedIndex = Math.max(0, activeIndex);
    setSaving(true);
    try {
      await saveImageDecision(detail.image_id, {
        status: "discarded",
        reason: discardReason.trim(),
        notes: notes.trim(),
      });
      setToast({ tone: "warn", message: "image deleted" });
      setConfirmDiscardOpen(false);
      setDiscardReason("");
      setDetail(null);
      setActiveImageId(null);
      let page = await loadPage(pageOffset);
      if (!page.items.length && page.offset > 0) {
        page = await loadPage(Math.max(0, page.offset - PAGE_SIZE));
      }
      const nextIndex = Math.min(removedIndex, page.items.length - 1);
      setActiveImageId(page.items[nextIndex]?.image_id ?? null);
    } catch (error) {
      setToast({ tone: "error", message: error instanceof Error ? error.message : "discard failed" });
    } finally {
      setSaving(false);
    }
  }

  async function startShardIngest() {
    const sources = shardSources
      .split(/\n+/)
      .map((source) => source.trim())
      .filter(Boolean);
    if (!sources.length) {
      setToast({ tone: "warn", message: "add one shard URL or path per line" });
      return;
    }
    setIngestLoading(true);
    try {
      const result = await queueShardIngest(sources);
      setShardSources("");
      setToast({ tone: "ok", message: `queued ${result.accepted} shard${result.accepted === 1 ? "" : "s"}` });
      await refreshIngestStatus();
      await refreshCurrentPage();
    } catch (error) {
      setToast({ tone: "error", message: error instanceof Error ? error.message : "ingest failed" });
    } finally {
      setIngestLoading(false);
    }
  }

  async function exportGenerationInputs() {
    setSaving(true);
    try {
      const result = await exportGenerationInputsApi("accepted");
      setToast({ tone: "ok", message: `exported ${result.records} records` });
      await refreshCurrentPage();
    } catch (error) {
      setToast({ tone: "error", message: error instanceof Error ? error.message : "export failed" });
    } finally {
      setSaving(false);
    }
  }

  async function confirmPendingDelete() {
    if (!deleteTarget) {
      return;
    }
    if (deleteTarget.kind === "sa") {
      setHiddenSaBoxes((current) => new Set(current).add(deleteTarget.index));
      setSelectedBoxes((current) => {
        const next = new Set(current);
        next.delete(deleteTarget.index);
        return next;
      });
      if (hoveredBox === deleteTarget.index) {
        setHoveredBox(null);
      }
      setDeleteTarget(null);
      setToast({ tone: "warn", message: `removed ${deleteTarget.label}` });
      return;
    }
    if (deleteTarget.kind === "draft") {
      setDraftBoxes((current) => current.filter((box) => box.id !== deleteTarget.id));
      setSelectedDraftBoxes((current) => {
        const next = new Set(current);
        next.delete(deleteTarget.id);
        return next;
      });
      if (hoveredDraftBox === deleteTarget.id) {
        setHoveredDraftBox(null);
      }
      setDeleteTarget(null);
      setToast({ tone: "warn", message: `deleted ${deleteTarget.label}` });
      return;
    }

    setSaving(true);
    try {
      await deleteAnnotation(deleteTarget.annotationId);
      setToast({ tone: "warn", message: `deleted ${deleteTarget.label}` });
      setSelectedSavedAnnotations((current) => {
        const next = new Set(current);
        next.delete(deleteTarget.annotationId);
        return next;
      });
      if (hoveredSavedAnnotation === deleteTarget.annotationId) {
        setHoveredSavedAnnotation(null);
      }
      setDeleteTarget(null);
      await refreshActive();
      await refreshCurrentPage();
    } catch (error) {
      setToast({ tone: "error", message: error instanceof Error ? error.message : "delete failed" });
    } finally {
      setSaving(false);
    }
  }

  async function refreshActive() {
    if (!activeImageId) {
      return;
    }
    const next = await fetchImageDetail(activeImageId);
    setDetail(next);
  }

  async function moveRelative(delta: number) {
    if (!imagePage || !items.length || pageLoading) {
      return;
    }
    const current = Math.max(0, activeIndex);
    const localNext = current + delta;
    if (localNext >= 0 && localNext < items.length) {
      setActiveImageId(items[localNext]?.image_id ?? activeImageId);
      return;
    }
    if (delta > 0 && pageOffset + items.length < imagePage.total) {
      const page = await loadPage(pageOffset + PAGE_SIZE);
      setActiveImageId(page.items[0]?.image_id ?? activeImageId);
      return;
    }
    if (delta < 0 && pageOffset > 0) {
      const page = await loadPage(Math.max(0, pageOffset - PAGE_SIZE));
      setActiveImageId(page.items.at(-1)?.image_id ?? activeImageId);
    }
  }

  async function moveBatch(delta: number) {
    if (!imagePage || pageLoading) {
      return;
    }
    const nextOffset = Math.max(0, Math.min(imagePage.total - 1, pageOffset + delta * PAGE_SIZE));
    const page = await loadPage(nextOffset);
    setActiveImageId(delta < 0 ? page.items.at(-1)?.image_id ?? null : page.items[0]?.image_id ?? null);
  }

  const globalIndex = activeIndex >= 0 ? pageOffset + activeIndex + 1 : 0;
  const canMovePrevious = activeIndex > 0 || pageOffset > 0;
  const canMoveNext = Boolean(imagePage && (activeIndex < items.length - 1 || pageOffset + items.length < imagePage.total));
  const drawingBbox = drawingDraft ? normalizeBbox(drawingDraft.start, drawingDraft.current) : null;

  function zoomBy(delta: number) {
    setZoom((current) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((current + delta).toFixed(2)))));
  }

  function controlPosition(bbox: BBox): { x: number; y: number } {
    if (!detail) {
      return { x: bbox[2] + 6, y: Math.max(0, bbox[1] - 34) };
    }
    return {
      x: Math.min(Math.max(0, bbox[2] + 6), Math.max(0, detail.image_size.width - 76)),
      y: Math.min(Math.max(0, bbox[1] - 34), Math.max(0, detail.image_size.height - 34)),
    };
  }

  return (
    <main className="workspace">
      <aside className="queue-panel">
        <div className="brand-row">
          <div>
            <div className="eyebrow">ImplicitCue</div>
            <h1>Annotation Desk</h1>
          </div>
          <button className="icon-button" type="button" onClick={() => void refreshCurrentPage()} aria-label="Refresh image queue">
            <RefreshCcw size={17} />
          </button>
        </div>

        <div className="stat-grid">
          <Stat label="Images" value={dataset?.image_count ?? 0} />
          <Stat label="SA imgs" value={dataset?.with_sa_annotations ?? 0} />
          <Stat label="Saved" value={dataset?.manual_annotations ?? 0} />
          <Stat label="Drop" value={dataset?.discarded_images ?? 0} />
        </div>

        <label className="search-box">
          <Search size={16} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="image id" />
        </label>

        <div className="image-list" aria-label="Image queue">
          {filteredItems.map((item) => (
            <button
              className={`image-row ${item.image_id === activeImageId ? "active" : ""}`}
              type="button"
              key={item.image_id}
              onClick={() => setActiveImageId(item.image_id)}
              aria-pressed={item.image_id === activeImageId}
            >
              <img src={item.image_url} alt="" loading="lazy" />
              <span className="image-row-main">
                <span className="image-id">{item.image_id}</span>
                <span className="image-row-meta">
                  {item.has_sa_annotation ? "SA" : "raw"} / {item.manual_count} saved
                </span>
              </span>
              {item.manual_count > 0 ? <BadgeCheck className="row-mark saved" size={15} /> : null}
            </button>
          ))}
          {filteredItems.length === 0 ? <div className="empty-block">No images in this batch</div> : null}
        </div>

        <div className="queue-footer">
          <button type="button" onClick={() => void moveBatch(-1)} disabled={pageOffset === 0 || pageLoading}>
            <ArrowLeft size={16} />
            Batch
          </button>
          <span>
            {imagePage ? `${pageOffset + 1}-${Math.min(pageOffset + items.length, imagePage.total)}` : "-"} / {imagePage?.total ?? "-"}
          </span>
          <button type="button" onClick={() => void moveBatch(1)} disabled={!imagePage || pageOffset + items.length >= imagePage.total || pageLoading}>
            Batch
            <ArrowRight size={16} />
          </button>
        </div>
      </aside>

      <section className="viewer-panel">
        <div className="viewer-toolbar">
          <button
            className="nav-button"
            type="button"
            onClick={() => void moveRelative(-1)}
            disabled={!canMovePrevious || pageLoading}
            aria-label="Previous image"
          >
            <ArrowLeft size={17} />
          </button>
          <div className="active-title">
            <span>{activeImageId ?? "No image"}</span>
            <small>
              {detail ? `${detail.image_size.width} x ${detail.image_size.height}` : "loading"}
              {detail ? ` / ${visibleSaBoxes.length} boxes` : ""}
            </small>
          </div>
          <button
            className="nav-button"
            type="button"
            onClick={() => void moveRelative(1)}
            disabled={!canMoveNext || pageLoading}
            aria-label="Next image"
          >
            <ArrowRight size={17} />
          </button>
        </div>

        <div className="viewer-tools">
          <div className="segmented-control" aria-label="Annotation mode">
            <button className={toolMode === "select" ? "active" : ""} type="button" onClick={() => setToolMode("select")}>
              <MousePointer2 size={15} />
              Select
            </button>
            <button className={toolMode === "draw" ? "active" : ""} type="button" onClick={() => setToolMode("draw")}>
              <Pencil size={15} />
              Draw
            </button>
          </div>
          <div className="zoom-controls" aria-label="Image zoom">
            <button type="button" onClick={() => zoomBy(-ZOOM_STEP)} disabled={zoom <= MIN_ZOOM} aria-label="Zoom out">
              <ZoomOut size={15} />
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button type="button" onClick={() => zoomBy(ZOOM_STEP)} disabled={zoom >= MAX_ZOOM} aria-label="Zoom in">
              <ZoomIn size={15} />
            </button>
            <button type="button" onClick={() => setZoom(1)} aria-label="Reset zoom">
              <RotateCcw size={15} />
            </button>
          </div>
        </div>

        <div className="image-stage">
          {loading || !detail ? (
            <div className="loading-state">
              <LoaderCircle className="spin" size={24} />
              <span>loading</span>
            </div>
          ) : (
            <div className={`image-frame ${toolMode === "draw" ? "drawing" : ""}`} ref={frameRef}>
              <div className="image-stack" style={{ width: `${imageDisplayWidth}px`, height: `${imageDisplayHeight}px` }}>
                <img ref={imageRef} src={detail.image_url} alt={detail.image_id} />
                <svg
                  className="box-overlay"
                  viewBox={`0 0 ${detail.image_size.width} ${detail.image_size.height}`}
                  preserveAspectRatio="none"
                  role="application"
                  tabIndex={0}
                  aria-label="Candidate boxes. Use arrow keys to move between boxes and Enter to toggle selection."
                  onMouseDown={onOverlayMouseDown}
                  onMouseMove={onOverlayMove}
                  onMouseUp={onOverlayMouseUp}
                  onMouseLeave={() => {
                    setHoveredBox(null);
                    setHoveredDraftBox(null);
                    setHoveredSavedAnnotation(null);
                    setDrawingDraft(null);
                  }}
                  onClick={onOverlayClick}
                  onKeyDown={onOverlayKeyDown}
                >
                  {visibleSaBoxes.map((box) => {
                    const [x1, y1, x2, y2] = box.bbox_xyxy;
                    const width = x2 - x1;
                    const height = y2 - y1;
                    const selected = selectedBoxes.has(box.index);
                    const hovered = hoveredBox === box.index;
                    return (
                      <rect
                        key={box.index}
                        x={x1}
                        y={y1}
                        width={width}
                        height={height}
                        className={`overlay-box ${selected ? "selected" : ""} ${hovered ? "hovered" : ""}`}
                        style={{
                          fill: boxColor(box.index, selected ? 0.3 : hovered ? 0.23 : 0.09),
                          stroke: boxColor(box.index, selected || hovered ? 0.98 : 0.72),
                        }}
                      />
                    );
                  })}
                  {savedTargetRecords.map((record, index) => {
                    const [x1, y1, x2, y2] = record.bbox_xyxy;
                    const selected = selectedSavedAnnotations.has(record.annotation_id);
                    const hovered = hoveredSavedAnnotation === record.annotation_id;
                    const colorIndex = index + 5000;
                    return (
                      <rect
                        key={record.annotation_id}
                        x={x1}
                        y={y1}
                        width={x2 - x1}
                        height={y2 - y1}
                        className={`overlay-box saved-target-box ${selected ? "selected" : ""} ${hovered ? "hovered" : ""}`}
                        style={{
                          fill: boxColor(colorIndex, selected ? 0.3 : hovered ? 0.23 : 0.12),
                          stroke: boxColor(colorIndex, selected || hovered ? 0.98 : 0.74),
                        }}
                      />
                    );
                  })}
                  {draftBoxes.map((box, index) => {
                    const [x1, y1, x2, y2] = box.bbox_xyxy;
                    const selected = selectedDraftBoxes.has(box.id);
                    const hovered = hoveredDraftBox === box.id;
                    return (
                      <rect
                        key={box.id}
                        x={x1}
                        y={y1}
                        width={x2 - x1}
                        height={y2 - y1}
                        className={`overlay-box manual-box ${selected ? "selected" : ""} ${hovered ? "hovered" : ""}`}
                      />
                    );
                  })}
                  {drawingBbox ? (
                    <rect
                      x={drawingBbox[0]}
                      y={drawingBbox[1]}
                      width={drawingBbox[2] - drawingBbox[0]}
                      height={drawingBbox[3] - drawingBbox[1]}
                      className="overlay-box manual-box drawing-box"
                    />
                  ) : null}
                  <g className="box-action-layer">
                    {visibleSaBoxes.map((box) => {
                      const selected = selectedBoxes.has(box.index);
                      const hovered = hoveredBox === box.index;
                      if (!selected && !hovered) {
                        return null;
                      }
                      const controls = controlPosition(box.bbox_xyxy);
                      return (
                        <foreignObject
                          key={`actions-${box.index}`}
                          x={controls.x}
                          y={controls.y}
                          width="72"
                          height="32"
                          className="box-action-object"
                          onMouseEnter={() => {
                            setHoveredBox(box.index);
                            setHoveredDraftBox(null);
                          }}
                          onMouseMove={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <div className="box-actions">
                            <button
                              type="button"
                              aria-label={`Save box ${box.index}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                void saveSingleSaBox(box);
                              }}
                            >
                              <Check size={14} />
                            </button>
                            <button
                              className="delete"
                              type="button"
                              aria-label={`Delete box ${box.index}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setDeleteTarget({ kind: "sa", index: box.index, label: `box #${box.index}` });
                              }}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </foreignObject>
                      );
                    })}
                    {savedTargetRecords.map((record) => {
                      const selected = selectedSavedAnnotations.has(record.annotation_id);
                      const hovered = hoveredSavedAnnotation === record.annotation_id;
                      if (!selected && !hovered) {
                        return null;
                      }
                      const controls = controlPosition(record.bbox_xyxy);
                      return (
                        <foreignObject
                          key={`actions-${record.annotation_id}`}
                          x={controls.x}
                          y={controls.y}
                          width="38"
                          height="32"
                          className="box-action-object"
                          onMouseEnter={() => {
                            setHoveredSavedAnnotation(record.annotation_id);
                            setHoveredDraftBox(null);
                            setHoveredBox(null);
                          }}
                          onMouseMove={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <div className="box-actions saved-actions">
                            <button
                              className="delete"
                              type="button"
                              aria-label={`Delete saved target ${record.sample_id}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setDeleteTarget({ kind: "saved", annotationId: record.annotation_id, label: record.sample_id });
                              }}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </foreignObject>
                      );
                    })}
                    {draftBoxes.map((box, index) => {
                      const selected = selectedDraftBoxes.has(box.id);
                      const hovered = hoveredDraftBox === box.id;
                      if (!selected && !hovered) {
                        return null;
                      }
                      const controls = controlPosition(box.bbox_xyxy);
                      return (
                        <foreignObject
                          key={`actions-${box.id}`}
                          x={controls.x}
                          y={controls.y}
                          width="72"
                          height="32"
                          className="box-action-object"
                          onMouseEnter={() => {
                            setHoveredDraftBox(box.id);
                            setHoveredBox(null);
                          }}
                          onMouseMove={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <div className="box-actions">
                            <button
                              type="button"
                              aria-label={`Save manual box ${index + 1}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                void saveSingleDraftBox(box);
                              }}
                            >
                              <Check size={14} />
                            </button>
                            <button
                              className="delete"
                              type="button"
                              aria-label={`Delete manual box ${index + 1}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setDeleteTarget({ kind: "draft", id: box.id, label: `manual box ${index + 1}` });
                              }}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </foreignObject>
                      );
                    })}
                  </g>
                </svg>
              </div>
            </div>
          )}
        </div>

        <div className="filmstrip">
          <Metric label="Selected" value={selectedCount} />
          <Metric label="Manual" value={detail?.manual_annotations.length ?? 0} />
          <Metric label="Zoom" value={`${Math.round(zoom * 100)}%`} />
          <Metric label="Page" value={imagePage ? `${globalIndex}/${imagePage.total}` : "-"} />
        </div>
      </section>

      <aside className="inspector-panel">
        <div className="panel-section top-actions">
          <button className="primary-action" type="button" onClick={() => void saveSelectedBoxes()} disabled={!selectedCount || saving}>
            <Save size={17} />
            Save
          </button>
          <button className="danger-action" type="button" onClick={() => setConfirmDiscardOpen(true)} disabled={!detail || saving}>
            <ArchiveX size={17} />
            Discard
          </button>
          <button className="icon-button dark" type="button" onClick={() => void exportGenerationInputs()} disabled={saving} aria-label="Export">
            <Download size={17} />
          </button>
        </div>

        <div className="panel-section">
          <div className="section-title">
            <Download size={16} />
            <span>Shard ingest</span>
          </div>
          <textarea
            id="shard-sources"
            value={shardSources}
            onChange={(event) => setShardSources(event.target.value)}
            placeholder="one shard URL or local path per line"
          />
          <div className="ingest-actions">
            <button className="primary-action" type="button" onClick={() => void startShardIngest()} disabled={ingestLoading || saving}>
              <Download size={16} />
              Queue
            </button>
            <button className="icon-button" type="button" onClick={() => void refreshIngestStatus()} aria-label="Refresh ingest status">
              <RefreshCcw size={16} />
            </button>
          </div>
          <div className="ingest-list">
            {ingestStatus.tasks.length ? (
              ingestStatus.tasks.slice(0, 4).map((task) => {
                const progress = taskProgress(task);
                return (
                  <div className={`ingest-row ${task.status}`} key={task.task_id}>
                    <div>
                      <strong>{task.status}</strong>
                      <span>{task.message || task.source}</span>
                    </div>
                    <small>
                      {task.images_added} img / {task.annotations_added} json / {task.images_skipped_low_resolution ?? 0} skipped /{" "}
                      {formatBytes(task.downloaded_bytes)}
                    </small>
                    {progress === null ? null : (
                      <div className="progress-track" aria-label={`${progress}% downloaded`}>
                        <span style={{ width: `${progress}%` }} />
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="empty-block">No shard tasks</div>
            )}
          </div>
        </div>

        <div className="panel-section">
          <div className="section-title">
            <BoxSelect size={16} />
            <span>Selection</span>
          </div>
          <div className="selection-list">
            {selectedCount === 0 ? (
              <div className="empty-block">No box selected</div>
            ) : (
              <>
                {selectedSaBoxes.map((box) => (
                  <button
                    className="selection-row"
                    type="button"
                    key={box.index}
                    onMouseEnter={() => setHoveredBox(box.index)}
                    onMouseLeave={() => setHoveredBox(null)}
                    onClick={() =>
                      setSelectedBoxes((current) => {
                        const next = new Set(current);
                        next.delete(box.index);
                        return next;
                      })
                    }
                  >
                    <span className="swatch" style={{ background: boxColor(box.index, 0.95) }} />
                    <span>
                      <strong>#{box.index}</strong>
                      <small>{bboxLabel(box)}</small>
                    </span>
                    <X size={14} />
                  </button>
                ))}
                {selectedDraftBoxRecords.map((box, index) => (
                  <button
                    className="selection-row manual-selection"
                    type="button"
                    key={box.id}
                    onMouseEnter={() => setHoveredDraftBox(box.id)}
                    onMouseLeave={() => setHoveredDraftBox(null)}
                    onClick={() =>
                      setSelectedDraftBoxes((current) => {
                        const next = new Set(current);
                        next.delete(box.id);
                        return next;
                      })
                    }
                  >
                    <span className="swatch manual-swatch" />
                    <span>
                      <strong>Manual {index + 1}</strong>
                      <small>{box.bbox_xyxy.join(", ")}</small>
                    </span>
                    <X size={14} />
                  </button>
                ))}
              </>
            )}
          </div>
        </div>

        <div className="panel-section">
          <label className="field-label" htmlFor="object-hint">
            Object hint
          </label>
          <input
            id="object-hint"
            value={objectHint}
            onChange={(event) => setObjectHint(event.target.value)}
            maxLength={120}
            placeholder="traffic light, distant sign"
          />

          <label className="field-label" htmlFor="notes">
            Notes
          </label>
          <textarea
            id="notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={500}
            placeholder="visual ambiguity, occlusion, relation"
          />

          <label className="field-label" htmlFor="discard-reason">
            Discard reason
          </label>
          <input
            id="discard-reason"
            value={discardReason}
            onChange={(event) => setDiscardReason(event.target.value)}
            maxLength={160}
            placeholder="too sparse, blurred, no target"
          />
        </div>

        <div className="panel-section">
          <div className="section-title">
            <BadgeCheck size={16} />
            <span>Saved boxes</span>
          </div>
          <div className="saved-list">
            {detail?.manual_annotations.length ? (
              detail.manual_annotations.slice(-8).map((record) => (
                <div className="saved-row" key={record.annotation_id}>
                  <span>{record.sample_id}</span>
                  <small>{record.box_source}</small>
                  <button
                    type="button"
                    aria-label={`Delete saved box ${record.sample_id}`}
                    onClick={() => setDeleteTarget({ kind: "saved", annotationId: record.annotation_id, label: record.sample_id })}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))
            ) : (
              <div className="empty-block">No saved boxes</div>
            )}
          </div>
        </div>

        {toast ? (
          <div className={`toast ${toast.tone}`}>
            <span>{toast.message}</span>
            <button type="button" onClick={() => setToast(null)} aria-label="Close">
              <X size={14} />
            </button>
          </div>
        ) : null}
      </aside>
      {deleteTarget ? (
        <div className="confirm-backdrop" role="dialog" aria-modal="true" aria-label="Confirm box deletion">
          <div className="confirm-dialog">
            <strong>Delete {deleteTarget.label}?</strong>
            <span>This removes the box from the current annotation view.</span>
            <div className="confirm-actions">
              <button type="button" onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
              <button className="delete" type="button" onClick={() => void confirmPendingDelete()} disabled={saving}>
                Delete
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {confirmDiscardOpen ? (
        <div className="confirm-backdrop" role="dialog" aria-modal="true" aria-label="Confirm image discard">
          <div className="confirm-dialog">
            <strong>Discard {detail?.image_id ?? "this image"}?</strong>
            <span>This physically deletes the working-copy image, its SA annotation JSON, and this image's saved annotation folder.</span>
            <div className="confirm-actions">
              <button type="button" onClick={() => setConfirmDiscardOpen(false)}>
                Cancel
              </button>
              <button className="delete" type="button" onClick={() => void discardImage()} disabled={!detail || saving}>
                Discard
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <strong>{value.toLocaleString()}</strong>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export default App;
