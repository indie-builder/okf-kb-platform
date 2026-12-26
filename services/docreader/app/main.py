from __future__ import annotations

import json
import logging
import os
import sys
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field, ValidationError

from app.parsers import SUPPORTED_FORMATS, get_health_payload, parse_base64_document, parse_document

DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024


def _resolve_max_upload_bytes(explicit: int | None = None) -> int:
    if explicit is not None:
        return explicit
    raw_bytes = os.getenv("DOCREADER_MAX_UPLOAD_BYTES")
    if raw_bytes:
        return int(raw_bytes)
    raw_mb = os.getenv("MAX_FILE_SIZE_MB")
    if raw_mb:
        return int(raw_mb) * 1024 * 1024
    return DEFAULT_MAX_UPLOAD_BYTES


def _configure_logger() -> logging.Logger:
    logger = logging.getLogger("docreader")
    level_name = os.getenv("LOG_LEVEL", "INFO").upper()
    logger.setLevel(getattr(logging, level_name, logging.INFO))
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(logging.Formatter("%(message)s"))
        logger.addHandler(handler)
    logger.propagate = False
    return logger


def _log_json(logger: logging.Logger, level: str, msg: str, **fields: Any) -> None:
    record = {
        "level": level,
        "ts": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "service": "docreader",
        "msg": msg,
        **fields,
    }
    log_fn = getattr(logger, level, logger.info)
    log_fn(json.dumps(record, ensure_ascii=False))


class ParseJsonRequest(BaseModel):
    filename: str = Field(min_length=1)
    content_base64: str
    mime_type: str | None = None


def create_app(max_upload_bytes: int | None = None) -> FastAPI:
    application = FastAPI(title="OKF-KB Docreader", version="0.1.0")
    logger = _configure_logger()
    started_at = time.monotonic()

    def current_limit() -> int:
        return _resolve_max_upload_bytes(max_upload_bytes)

    @application.middleware("http")
    async def request_logging_middleware(request: Request, call_next: Any) -> Response:
        incoming_id = (request.headers.get("x-request-id") or "").strip()
        request_id = incoming_id or str(uuid.uuid4())
        request.state.request_id = request_id
        start = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception as exc:
            duration_ms = round((time.perf_counter() - start) * 1000, 2)
            _log_json(
                logger,
                "error",
                "request_error",
                requestId=request_id,
                method=request.method,
                path=request.url.path,
                status=500,
                durationMs=duration_ms,
                error=str(exc),
            )
            raise
        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        response.headers["X-Request-Id"] = request_id
        _log_json(
            logger,
            "info",
            "request",
            requestId=request_id,
            method=request.method,
            path=request.url.path,
            status=response.status_code,
            durationMs=duration_ms,
        )
        return response

    @application.get("/health")
    async def health() -> dict[str, Any]:
        return get_health_payload()

    @application.get("/health/live")
    async def health_live() -> dict[str, Any]:
        return {
            "status": "ok",
            "service": "docreader",
            "uptimeSeconds": round(time.monotonic() - started_at, 3),
        }

    @application.get("/health/ready")
    async def health_ready() -> dict[str, Any]:
        return {
            "status": "ok",
            "service": "docreader",
            "supported_formats": list(SUPPORTED_FORMATS),
            "max_upload_bytes": current_limit(),
        }

    @application.post("/parse")
    async def parse(request: Request) -> dict[str, Any]:
        limit_bytes = current_limit()
        content_type = (request.headers.get("content-type") or "").lower()
        raw_content_length = request.headers.get("content-length")
        declared_length = int(raw_content_length) if raw_content_length and raw_content_length.isdigit() else None

        if "application/json" in content_type:
            if declared_length is not None and declared_length > limit_bytes * 2 + 4096:
                raise HTTPException(
                    status_code=413,
                    detail=f"Payload exceeds maximum allowed upload size of {limit_bytes} bytes",
                )
            try:
                raw_body = await request.json()
                payload = ParseJsonRequest.model_validate(raw_body)
            except (ValueError, ValidationError) as exc:
                raise HTTPException(status_code=400, detail=f"Invalid JSON payload: {exc}") from exc
            try:
                return parse_base64_document(
                    filename=payload.filename,
                    content_base64=payload.content_base64,
                    mime_type=payload.mime_type,
                    max_bytes=limit_bytes,
                )
            except ValueError as exc:
                status_code = 413 if "maximum allowed size" in str(exc) else 400
                raise HTTPException(status_code=status_code, detail=str(exc)) from exc

        if "multipart/form-data" in content_type:
            if declared_length is not None and declared_length > limit_bytes + 65536:
                raise HTTPException(
                    status_code=413,
                    detail=f"Uploaded file exceeds maximum allowed size of {limit_bytes} bytes",
                )
            form = await request.form()
            try:
                upload = form.get("file")
                if upload is None or not hasattr(upload, "read"):
                    raise HTTPException(status_code=400, detail="Missing 'file' field in multipart upload")
                data = await upload.read(limit_bytes + 1)
                if len(data) > limit_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"Uploaded file exceeds maximum allowed size of {limit_bytes} bytes",
                    )
                filename_override = form.get("filename")
                mime_override = form.get("mime_type")
                filename = (
                    filename_override
                    if isinstance(filename_override, str) and filename_override.strip()
                    else getattr(upload, "filename", None) or "untitled.txt"
                )
                mime_type = (
                    mime_override
                    if isinstance(mime_override, str) and mime_override.strip()
                    else getattr(upload, "content_type", None)
                )
            finally:
                await form.close()
            try:
                return parse_document(filename=filename, content=data, mime_type=mime_type)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

        raise HTTPException(
            status_code=415,
            detail="Unsupported Content-Type; use multipart/form-data or application/json",
        )

    return application


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host="0.0.0.0", port=int(os.getenv("PORT", "8090")))
