FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5

# The real locale producer compiles the vendored Zopfli encoder in its private runtime cache.
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc-13 libc6-dev \
    && rm -rf /var/lib/apt/lists/*
ENV HOST_CC=/usr/bin/gcc-13

WORKDIR /opt/daikin-browser
COPY tools/browser/package.json tools/browser/package-lock.json ./
# The pre-push snapshot can be created with umask 077. Playwright runs as UID 1000.
RUN chmod 0644 package.json package-lock.json \
    && npm ci --ignore-scripts --no-audit --no-fund \
    && node -e 'require("node:fs").symlinkSync(require("playwright").chromium.executablePath(), "/opt/daikin-browser/chromium")' \
    && npm cache clean --force

ENV DAIKIN_BROWSER_CONTAINER=1
ENV CI=true
ENV HOME=/tmp
WORKDIR /project
COPY . /project/
RUN chmod -R a+rX /project
