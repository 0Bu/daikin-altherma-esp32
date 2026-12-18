FROM mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199

# The real asset/locale producers run on Python 3 and compile the vendored Zopfli encoder.
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc-13 libc6-dev python3 \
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
