"""POST /facturx/generate: HTTP contract, boundary guards, SSRF-safe render.

Guard tests (422 / 413) run on any host. Tests that render a PDF need WeasyPrint's
native libs (pango/cairo) and are skipped when those are absent (host); they run
for real in the service image.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest

import app.render as render_module
from app.main import MAX_BODY_BYTES, app

try:
    import weasyprint  # noqa: F401

    HAS_RENDER_STACK = True
except Exception:  # OSError when pango/cairo are missing
    HAS_RENDER_STACK = False

needs_render_stack = pytest.mark.skipif(
    not HAS_RENDER_STACK, reason="WeasyPrint native libs only exist in the service image"
)


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        yield http


@needs_render_stack
async def test_valid_payload_returns_pdf(client: httpx.AsyncClient, regime_payload: dict[str, Any]) -> None:
    res = await client.post("/facturx/generate", json=regime_payload)
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "application/pdf"
    assert res.content.startswith(b"%PDF")


@needs_render_stack
async def test_credit_note_is_rendered(client: httpx.AsyncClient, make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["docType"] = "CREDIT_NOTE"
    res = await client.post("/facturx/generate", json=payload)
    assert res.status_code == 200, res.text
    assert res.content.startswith(b"%PDF")


async def test_invalid_payload_is_422(client: httpx.AsyncClient, make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["htTotal"] = 99.95  # float money is rejected at the boundary
    res = await client.post("/facturx/generate", json=payload)
    assert res.status_code == 422
    assert "detail" in res.json()


async def test_missing_fields_is_422(client: httpx.AsyncClient) -> None:
    res = await client.post("/facturx/generate", json={})
    assert res.status_code == 422


async def test_non_json_body_is_422(client: httpx.AsyncClient) -> None:
    res = await client.post(
        "/facturx/generate", content=b"not json", headers={"content-type": "application/json"}
    )
    assert res.status_code == 422


async def test_missing_buyer_is_422_not_500(client: httpx.AsyncClient, make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["buyer"] = None
    res = await client.post("/facturx/generate", json=payload)
    assert res.status_code == 422
    assert "buyer" in res.json()["detail"]


async def test_422_does_not_echo_payload_input(client: httpx.AsyncClient, make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["htTotal"] = "SECRET-LEAK-MARKER"
    res = await client.post("/facturx/generate", json=payload)
    assert res.status_code == 422
    assert "SECRET-LEAK-MARKER" not in res.text


async def test_oversized_content_length_is_413(client: httpx.AsyncClient) -> None:
    res = await client.post(
        "/facturx/generate",
        content=b"x" * (MAX_BODY_BYTES + 1),
        headers={"content-type": "application/json"},
    )
    assert res.status_code == 413


async def test_oversized_chunked_body_is_413(client: httpx.AsyncClient) -> None:
    async def chunks() -> AsyncIterator[bytes]:
        for _ in range(MAX_BODY_BYTES // 65536 + 2):
            yield b"x" * 65536

    res = await client.post(
        "/facturx/generate", content=chunks(), headers={"content-type": "application/json"}
    )
    assert res.status_code == 413


async def test_openapi_documents_the_generate_contract(client: httpx.AsyncClient) -> None:
    spec = (await client.get("/openapi.json")).json()
    op = spec["paths"]["/facturx/generate"]["post"]
    assert "application/pdf" in op["responses"]["200"]["content"]
    assert "application/json" in op["requestBody"]["content"]


def test_url_fetcher_refuses_every_external_url() -> None:
    for url in ("http://127.0.0.1/secret", "https://example.com/x.png", "file:///etc/passwd"):
        with pytest.raises(ValueError, match="SSRF"):
            render_module._blocking_url_fetcher(url)


@needs_render_stack
async def test_hostile_description_triggers_no_fetch(
    client: httpx.AsyncClient, make_payload: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Markup in free text is escaped; any fetch WeasyPrint does attempt is blocked."""
    attempted: list[str] = []
    real = render_module._blocking_url_fetcher

    def recording(url: str, *args: object, **kwargs: object) -> dict:
        attempted.append(url)
        return real(url, *args, **kwargs)

    monkeypatch.setattr(render_module, "_blocking_url_fetcher", recording)

    payload = make_payload("normal_mono")
    payload["lines"][0]["description"] = (
        '<img src="http://127.0.0.1:9/ssrf.png"><link rel="stylesheet" href="file:///etc/passwd">'
        + "A" * 1500
    )
    res = await client.post("/facturx/generate", content=json.dumps(payload),
                            headers={"content-type": "application/json"})
    assert res.status_code == 200, res.text
    assert res.content.startswith(b"%PDF")
    assert attempted == []


@needs_render_stack
def test_injected_external_resource_is_blocked_by_fetcher(monkeypatch: pytest.MonkeyPatch) -> None:
    """If a template ever referenced a remote asset, the fetcher must be invoked and deny it."""
    attempted: list[str] = []
    real = render_module._blocking_url_fetcher

    def recording(url: str, *args: object, **kwargs: object) -> dict:
        attempted.append(url)
        return real(url, *args, **kwargs)

    monkeypatch.setattr(render_module, "_blocking_url_fetcher", recording)
    monkeypatch.setattr(
        render_module,
        "render_html",
        lambda _payload: '<html><body><img src="http://127.0.0.1:9/ssrf.png">x</body></html>',
    )
    render_module.render_pdfa3b_weasyprint({})
    assert attempted == ["http://127.0.0.1:9/ssrf.png"]
