"""FastAPI entrypoint for the Kessel Factur-X microservice.

Exposes a health probe and a typed (but not-yet-implemented) generation
endpoint. The real generation body lands in Plan 03-05; here the route only
publishes the OpenAPI surface and returns 501 so callers can wire against it.

NOTE: this module intentionally avoids importing WeasyPrint / factur-x at load
time. Those pull heavy native libraries (pango/cairo) that only exist inside
the Docker image, so importing them eagerly would break `uv run` on the host.
"""

from __future__ import annotations

from fastapi import FastAPI, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel

app = FastAPI(title="Kessel Factur-X", version="0.1.0")


class HealthResponse(BaseModel):
    """Liveness payload for the microservice."""

    status: str


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    """Return service liveness — used by compose/CI, never gates the API boot."""
    return HealthResponse(status="ok")


@app.post("/facturx/generate", status_code=status.HTTP_501_NOT_IMPLEMENTED)
def generate_facturx() -> JSONResponse:
    """Generate a Factur-X (PDF/A-3b + EN16931 CII) from a precomputed payload.

    Stub until Plan 03-05: keeps the OpenAPI contract visible without doing any
    generation work yet. The pipeline (render -> embed -> validate) is proven in
    Plan 03-01 via the conformance test, then wired to this route in 03-05.
    """
    return JSONResponse(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        content={"detail": "Factur-X generation not implemented yet (Plan 03-05)."},
    )
