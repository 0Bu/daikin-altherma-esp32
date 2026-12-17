ARG IDF_IMAGE_VERSION
FROM ghcr.io/0bu/idf:${IDF_IMAGE_VERSION}
RUN apt-get update \
    && apt-get install -y --no-install-recommends clang-18 libclang-rt-18-dev \
    && rm -rf /var/lib/apt/lists/*
