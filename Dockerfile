# ---- Base Node ----
FROM node:22-bookworm-slim AS base
WORKDIR /app
# Pin npm >= 11.10 so it honors min-release-age/engine-strict from .npmrc.
# Pick a release older than the 5-day cooldown (this global install isn't
# lockfile-pinned). --ignore-scripts since the project .npmrc isn't in the image yet.
RUN npm install -g npm@11.15.0 --ignore-scripts

# ---- Dependencies ----
FROM base AS dependencies
COPY package*.json ./
# Skip prepare script (husky) for production dependencies
RUN npm ci --only=production --ignore-scripts

# ---- Build ----
FROM base AS build
COPY package*.json ./
# Copy server code and built React app
COPY server/ ./server/
COPY client/build/ ./client/build/
COPY migrations/ ./migrations/

# ---- Python deps for the runtime image ----
# Keep this on the same Python minor as node:22-bookworm-slim's python3 (3.11);
# curl_cffi ships compiled extensions.
FROM python:3.11-slim AS apprise
RUN pip install --no-cache-dir --target=/opt/apprise apprise
# yt-dlp wants an impersonation target for YouTube subtitle requests and the
# zipimport binary doesn't bundle one. Pinned one minor behind the newest
# version yt-dlp accepts (yt_dlp/networking/_curlcffi.py) so an older
# self-updated yt-dlp still loads it.
RUN pip install --no-cache-dir --target=/opt/curl_cffi "curl-cffi>=0.10,<0.16"

# Tributary: the platform helper needs yt-dlp as a Python package and curl_cffi 0.16;
# kept apart from the YouTube yt-dlp binary's PYTHONPATH so YouTube is unchanged.
FROM python:3.11-slim AS helperdeps
COPY helper/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --target=/opt/helper-py -r /tmp/requirements.txt

# ---- Release ----
FROM node:22-bookworm-slim AS release
WORKDIR /app

# Lets tools like Renovate resolve the source repo (and CHANGELOG) for this image
# Tributary: the image is published from Tributary's repository
LABEL org.opencontainers.image.source="https://github.com/iamprivacy/tributary"

# Install runtime dependencies. Tributary: on x86, the VA-API drivers for
# hardware encoding on Intel graphics (Quick Sync): intel-media for Broadwell
# and newer chips, i965 for older ones, both from Debian main
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    atomicparsley \
    curl \
    unzip \
    python3 \
    ca-certificates \
    && if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
        apt-get install -y --no-install-recommends intel-media-va-driver i965-va-driver; \
    fi \
    && rm -rf /var/lib/apt/lists/*

# Download the latest yt-dlp release to a dedicated writable directory
# so non-root users (YOUTARR_UID/YOUTARR_GID) can self-update at runtime
RUN mkdir -p /opt/yt-dlp && \
    curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /opt/yt-dlp/yt-dlp && \
    chmod 0777 /opt/yt-dlp /opt/yt-dlp/yt-dlp
ENV PATH="/opt/yt-dlp:${PATH}"

# Install Deno
ENV DENO_INSTALL="/usr/local"
RUN curl -fsSL https://deno.land/install.sh | sh

# Copy Apprise and curl_cffi from the Python deps stage
COPY --from=apprise /opt/apprise /opt/apprise
COPY --from=apprise /opt/curl_cffi /opt/curl_cffi
# Tributary: platform helper and its own Python packages (see runHelper)
COPY --from=helperdeps /opt/helper-py /opt/helper-py
ENV TRIBUTARY_HELPER_PYTHONPATH="/opt/helper-py"
ENV PYTHONPATH="/opt/apprise:/opt/curl_cffi"

# Create apprise wrapper (the pip-installed script has wrong shebang for this image)
RUN printf '#!/bin/sh\nexec python3 -c "from apprise.cli import main; main()" "$@"\n' > /usr/local/bin/apprise && \
    chmod +x /usr/local/bin/apprise

# Copy production node_modules
COPY --from=dependencies /app/node_modules ./node_modules

# Copy application files
COPY --from=build /app/server ./server
COPY --from=build /app/client/build ./client/build
COPY --from=build /app/migrations ./migrations
COPY helper/ ./helper/
COPY --from=build /app/package.json ./package.json
# Tributary: the Changelog page serves this file
COPY CHANGELOG.md ./CHANGELOG.md

# Copy config.example.json to server directory (guaranteed to exist and accessible)
COPY config/config.example.json /app/server/config.example.json

# Copy the new simplified entrypoint script
COPY scripts/docker-entrypoint-simple.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Tributary: a first step that switches to the videos folder's owner, then
# hands over to the script above (docker-entrypoint-simple.sh is its name there)
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint-tributary.sh
RUN chmod +x /usr/local/bin/docker-entrypoint-tributary.sh && \
    ln -s docker-entrypoint.sh /usr/local/bin/docker-entrypoint-simple.sh

# Expose port for the application
EXPOSE 3011

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD curl --fail --silent --show-error --output /dev/null http://localhost:3011/api/health || exit 1

# Use the entrypoint script
# Tributary: start with the user switch
ENTRYPOINT ["/usr/local/bin/docker-entrypoint-tributary.sh"]
