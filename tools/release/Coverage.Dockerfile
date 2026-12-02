FROM ubuntu:26.04@sha256:59ece4bf6b7ecc5850550e13c2703fd252715fa4b0108bddb402651f68274c4c
RUN apt-get update \
    && apt-get install -y --no-install-recommends g++ git nodejs python3 \
    && rm -rf /var/lib/apt/lists/*
