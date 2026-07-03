"""FastAPI app for the manual SA-1B cue annotation platform."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from implicitcue.annotation.ingest import ShardIngestManager
from implicitcue.annotation.store import AnnotationStore

__all__ = ["create_app"]


FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "annotation-desk" / "dist"


class SaveAnnotationRequest(BaseModel):
    image_id: str
    bbox_xyxy: list[float] = Field(min_length=4, max_length=4)
    box_source: str = "manual_draw"
    sam_annotation_id: int | None = None
    object_hint: str = ""
    notes: str = ""
    status: str = "accepted"


class ExportRequest(BaseModel):
    status: str = "accepted"


class ImageDecisionRequest(BaseModel):
    status: str = "discarded"
    reason: str = ""
    notes: str = ""


class IngestShardRequest(BaseModel):
    sources: list[str] = Field(default_factory=list)


def create_app(store: AnnotationStore, ingest_manager: ShardIngestManager | None = None) -> FastAPI:
    app = FastAPI(title="ImplicitCue Annotation Platform")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    if FRONTEND_DIST.exists():
        app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/")
    def index() -> Response:
        index_path = FRONTEND_DIST / "index.html"
        if index_path.exists():
            return FileResponse(index_path)
        return JSONResponse({"message": "Run the React frontend with `npm run dev` in frontend/annotation-desk."})

    @app.get("/api/dataset")
    def dataset() -> dict[str, Any]:
        return store.dataset_summary()

    @app.post("/api/dataset/refresh")
    def refresh_dataset() -> dict[str, Any]:
        return store.refresh_records()

    @app.get("/api/images")
    def images(offset: int = 0, limit: int = 80) -> dict[str, Any]:
        return store.list_images(offset=max(0, offset), limit=max(1, min(limit, 300)))

    @app.get("/api/images/{image_id}")
    def image_detail(image_id: str) -> dict[str, Any]:
        try:
            return store.image_detail(image_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/api/images/{image_id}/file")
    def image_file(image_id: str) -> FileResponse:
        try:
            return FileResponse(store.image_path(image_id))
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post("/api/annotations")
    def save_annotation(request: SaveAnnotationRequest) -> dict[str, Any]:
        try:
            return store.save_annotation(request.model_dump())
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/api/annotations/{annotation_id}")
    def delete_annotation(annotation_id: str) -> dict[str, Any]:
        try:
            return store.delete_annotation(annotation_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post("/api/images/{image_id}/decision")
    def save_image_decision(image_id: str, request: ImageDecisionRequest) -> dict[str, Any]:
        try:
            return store.save_image_decision(image_id, request.model_dump())
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/api/ingest/status")
    def ingest_status() -> dict[str, Any]:
        if ingest_manager is None:
            return {"running": False, "tasks": []}
        return ingest_manager.status()

    @app.post("/api/ingest/shards")
    def ingest_shards(request: IngestShardRequest) -> dict[str, Any]:
        if ingest_manager is None:
            raise HTTPException(status_code=503, detail="Shard ingest is not configured.")
        if not request.sources:
            raise HTTPException(status_code=400, detail="No shard sources were provided.")
        return ingest_manager.submit(request.sources)

    @app.post("/api/export/generation-inputs")
    def export_generation_inputs(request: ExportRequest) -> dict[str, Any]:
        return store.export_generation_inputs(status=request.status)

    return app
