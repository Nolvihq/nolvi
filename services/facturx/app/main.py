"""FastAPI entrypoint for the Kessel Factur-X microservice.

`POST /facturx/generate` takes the precomputed `InvoicePayload` (JSON) and
returns the Factur-X PDF/A-3b bytes. `GET /health` is the liveness probe.

NOTE: heavy native libraries (WeasyPrint -> pango/cairo, factur-x) are imported
lazily inside `app.render` / `app.embed`, so this module stays importable on a
host without the GTK stack (payload validation and size guards are host-testable).
"""

from __future__ import annotations

import logging
import os

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError

from app.facturx_build import InvalidInvoiceError, build_facturx
from app.models import InvoicePayload

logger = logging.getLogger("facturx")

# DoS guard (T-3-13): an invoice payload is a few KB; 1 MiB is already generous.
MAX_BODY_BYTES = int(os.getenv("FACTURX_MAX_BODY_BYTES", str(1024 * 1024)))

app = FastAPI(title="Kessel Factur-X", version="0.1.0")


class HealthResponse(BaseModel):
    """Liveness payload for the microservice."""

    status: str


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    """Return service liveness — used by compose/CI, never gates the API boot."""
    return HealthResponse(status="ok")


async def _read_limited_body(request: Request) -> bytes:
    """Read the request body, refusing anything above MAX_BODY_BYTES (413).

    Checks `Content-Length` up front, then counts the streamed bytes so a
    chunked upload without the header cannot bypass the limit.
    """
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > MAX_BODY_BYTES:
        raise HTTPException(413, "Payload too large")

    chunks: list[bytes] = []
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > MAX_BODY_BYTES:
            raise HTTPException(413, "Payload too large")
        chunks.append(chunk)
    return b"".join(chunks)


@app.post(
    "/facturx/generate",
    response_class=Response,
    responses={
        200: {"content": {"application/pdf": {}}, "description": "Factur-X PDF/A-3b (EN16931)"},
        413: {"description": "Payload too large"},
        422: {"description": "Invalid payload"},
    },
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": InvoicePayload.model_json_schema()}},
        }
    },
)
async def generate_facturx(request: Request) -> Response:
    """Generate a Factur-X (PDF/A-3b + EN16931 CII) from a precomputed payload."""
    body = await _read_limited_body(request)
    try:
        payload = InvoicePayload.model_validate_json(body)
    except ValidationError as exc:
        # Drop `input`/`ctx`: they can echo payload content and hold non-JSON objects.
        detail = exc.errors(include_url=False, include_context=False, include_input=False)
        return JSONResponse(status_code=422, content={"detail": detail})

    try:
        pdf = await run_in_threadpool(build_facturx, payload)
    except InvalidInvoiceError as exc:
        return JSONResponse(status_code=422, content={"detail": str(exc)})
    except Exception:
        logger.exception("Factur-X generation failed for invoice %s", payload.invoiceNumber)
        return JSONResponse(
            status_code=500,
            content={"detail": "Factur-X generation failed"},
        )
    return Response(content=pdf, media_type="application/pdf")
