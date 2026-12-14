# Nolvi Factur-X microservice image.
#
# Bundles everything the PDF/A-3b conformance gate needs and that must NOT live
# on the dev host:
#   - WeasyPrint system libs (pango/cairo/gdk-pixbuf) for the base PDF/A-3b
#   - Ghostscript             the OQ-1 fallback base engine (-dPDFA=3)
#   - Eclipse Temurin 17 JRE  runtime for saxonche (schematron) + veraPDF
#   - veraPDF CLI             the real `verapdf -f 3b` gate (FX-01)
#
# CMD runs uvicorn; the CI/test entrypoint is `uv run pytest`.
FROM python:3.13-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    VERAPDF_VERSION=1.26.2 \
    VERAPDF_SHA256=b6c50ab65d574bff0cbc0449ffacf587e325a3a53f8a6ecc0d578966abc800ec

# --- System dependencies ---------------------------------------------------
RUN apt-get update && apt-get install -y --no-install-recommends \
        # WeasyPrint runtime (base PDF/A-3b render)
        libpango-1.0-0 \
        libpangocairo-1.0-0 \
        libcairo2 \
        libgdk-pixbuf-2.0-0 \
        libffi-dev \
        fonts-dejavu \
        # Ghostscript fallback engine (OQ-1)
        ghostscript \
        # install helpers
        curl \
        unzip \
        gnupg \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# --- JRE (Eclipse Temurin) -------------------------------------------------
# NOTE: Debian's own OpenJDK (default-jre / -headless) crashes the veraPDF
# IzPack installer with an ArrayIndexOutOfBoundsException during unpacking.
# Eclipse Temurin runs both the installer and veraPDF/saxonche cleanly.
RUN mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://packages.adoptium.net/artifactory/api/gpg/key/public \
        | gpg --dearmor -o /etc/apt/keyrings/adoptium.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/adoptium.gpg] https://packages.adoptium.net/artifactory/deb $(. /etc/os-release && echo $VERSION_CODENAME) main" \
        > /etc/apt/sources.list.d/adoptium.list \
    && apt-get update && apt-get install -y --no-install-recommends temurin-17-jre \
    && rm -rf /var/lib/apt/lists/*

# Supply chain (T-01-SC) : archive verifiee par SHA-256 epingle avant unzip.
# Mettre a jour VERAPDF_SHA256 en meme temps que VERAPDF_VERSION.
# --- veraPDF CLI (headless IzPack auto-install into /opt/verapdf) -----------
RUN curl -fsSL "https://software.verapdf.org/rel/${VERAPDF_VERSION%.*}/verapdf-greenfield-${VERAPDF_VERSION}-installer.zip" -o /tmp/verapdf.zip \
    && echo "${VERAPDF_SHA256}  /tmp/verapdf.zip" | sha256sum -c - \
    && unzip -q /tmp/verapdf.zip -d /tmp/verapdf-installer \
    && printf '%s\n' \
        '<?xml version="1.0" encoding="UTF-8" standalone="no"?>' \
        '<AutomatedInstallation langpack="eng">' \
        '  <com.izforge.izpack.panels.htmlhello.HTMLHelloPanel id="welcome"/>' \
        '  <com.izforge.izpack.panels.target.TargetPanel id="install_dir">' \
        '    <installpath>/opt/verapdf</installpath>' \
        '  </com.izforge.izpack.panels.target.TargetPanel>' \
        '  <com.izforge.izpack.panels.packs.PacksPanel id="sdk_pack_select"/>' \
        '  <com.izforge.izpack.panels.install.InstallPanel id="install"/>' \
        '  <com.izforge.izpack.panels.finish.FinishPanel id="finish"/>' \
        '</AutomatedInstallation>' > /tmp/verapdf-auto-install.xml \
    && java -jar /tmp/verapdf-installer/verapdf-greenfield-${VERAPDF_VERSION}/verapdf-izpack-installer-${VERAPDF_VERSION}.jar /tmp/verapdf-auto-install.xml \
    && ln -s /opt/verapdf/verapdf /usr/local/bin/verapdf \
    && rm -rf /tmp/verapdf.zip /tmp/verapdf-installer \
    && verapdf --version

# --- uv --------------------------------------------------------------------
# Pinned uv release (no floating tag in a release image); Dependabot (docker ecosystem) keeps it fresh.
COPY --from=ghcr.io/astral-sh/uv:0.13.10 /uv /uvx /usr/local/bin/

WORKDIR /app

# Dependency layer (cached unless lock/pyproject change)
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-install-project

# Application code
COPY app ./app
COPY tests ./tests

EXPOSE 8000

# Default: serve the API straight from the synced venv. `uv run` would stay resident as a parent
# process for the container's whole life (extra memory, no benefit). Test entrypoint (CI): `uv run pytest`.
ENV PATH="/app/.venv/bin:$PATH"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
