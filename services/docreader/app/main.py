from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import re
import secrets
import sys
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field, ValidationError

from app.parsers import SUPPORTED_FORMATS, get_health_payload, parse_base64_document, parse_document

DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024
TRACEPARENT_RE = re.compile(r"^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")
SENSITIVE_KEY_RE = re.compile(
    r"(authorization|cookie|password|passwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key)",
    re.IGNORECASE,
)


def parse_or_create_traceparent(header_value: str | None) -> tuple[str, str, str | None, str]:
    raw = (header_value or "").strip().lower()
    match = TRACEPARENT_RE.match(raw)
    if match:
        version, trace_id, parent_span_id, flags = match.groups()
        if version != "ff" and trace_id != "0" * 32 and parent_span_id != "0" * 16:
            span_id = secrets.token_hex(8)
            return trace_id, span_id, parent_span_id, f"00-{trace_id}-{span_id}-{flags}"
    trace_id = secrets.token_hex(16)
    span_id = secrets.token_hex(8)
    return trace_id, span_id, None, f"00-{trace_id}-{span_id}-01"


def redact_log_value(value: Any) -> Any:
    if isinstance(value, dict):
        redacted: dict[str, Any] = {}
        for key, item in value.items():
            key_str = str(key)
            if SENSITIVE_KEY_RE.search(key_str):
                redacted[key_str] = "[REDACTED]"
            else:
                redacted[key_str] = redact_log_value(item)
        return redacted
    if isinstance(value, list):
        return [redact_log_value(item) for item in value]
    if isinstance(value, tuple):
        return [redact_log_value(item) for item in value]
    return value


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
        **redact_log_value(fields),
    }
    log_fn = getattr(logger, level, logger.info)
    log_fn(json.dumps(record, ensure_ascii=False))


class ParseJsonRequest(BaseModel):
    filename: str = Field(min_length=1)
    content_base64: str
    mime_type: str | None = None


def _resolve_auth_token(explicit: str | None = None) -> str | None:
    raw = explicit if explicit is not None else os.getenv("DOCREADER_AUTH_TOKEN")
    if not raw:
        return None
    trimmed = raw.strip()
    return trimmed or None


def _verify_parse_auth(request: Request, expected_token: str | None) -> None:
    if not expected_token:
        return
    header_token = (request.headers.get("x-docreader-token") or "").strip()
    if header_token and hmac.compare_digest(header_token, expected_token):
        return
    auth_header = (request.headers.get("authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        bearer_token = auth_header[7:].strip()
        if bearer_token and hmac.compare_digest(bearer_token, expected_token):
            return
    raise HTTPException(
        status_code=401,
        detail="Unauthorized: missing or invalid docreader auth token",
    )


def create_app(
    max_upload_bytes: int | None = None,
    auth_token: str | None = None,
) -> FastAPI:
    application = FastAPI(title="OKF-KB Docreader", version="0.1.0")
    logger = _configure_logger()
    started_at = time.monotonic()

    def current_limit() -> int:
        return _resolve_max_upload_bytes(max_upload_bytes)

    @application.middleware("http")
    async def request_logging_middleware(request: Request, call_next: Any) -> Response:
        incoming_id = (request.headers.get("x-request-id") or "").strip()
        request_id = incoming_id or str(uuid.uuid4())
        trace_id, span_id, parent_span_id, traceparent = parse_or_create_traceparent(
            request.headers.get("traceparent")
        )
        request.state.request_id = request_id
        request.state.trace_id = trace_id
        request.state.span_id = span_id
        request.state.parent_span_id = parent_span_id
        trace_fields: dict[str, Any] = {
            "requestId": request_id,
            "traceId": trace_id,
            "spanId": span_id,
        }
        if parent_span_id is not None:
            trace_fields["parentSpanId"] = parent_span_id
        start = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception as exc:
            duration_ms = round((time.perf_counter() - start) * 1000, 2)
            _log_json(
                logger,
                "error",
                "request_error",
                **trace_fields,
                method=request.method,
                path=request.url.path,
                status=500,
                durationMs=duration_ms,
                error=str(exc),
            )
            raise
        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        response.headers["X-Request-Id"] = request_id
        response.headers["traceparent"] = traceparent
        _log_json(
            logger,
            "info",
            "request",
            **trace_fields,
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
        _verify_parse_auth(request, _resolve_auth_token(auth_token))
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
                return await asyncio.to_thread(
                    parse_base64_document,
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
                return await asyncio.to_thread(
                    parse_document,
                    filename=filename,
                    content=data,
                    mime_type=mime_type,
                )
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
