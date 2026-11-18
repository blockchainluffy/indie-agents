# syntax=docker/dockerfile:1
# The feedback judge: the webhook receiver that queues feedback from Indie Box
# apps, judges each report in a throwaway runner container (Dockerfile.runner)
# and files the real ones on GitHub. It starts those containers through the
# host's docker socket, so it needs the socket and the docker CLI; the runner
# containers never get either. Built from the REPO ROOT (it uses lib/):
#   docker build -f judge/Dockerfile -t indie-feedback-judge .
FROM node:22-bookworm-slim@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
 && apt-get update && apt-get install -y --no-install-recommends \
      git ca-certificates curl

# Docker CLI only (no daemon), the same static client and pin as the app's
# Dockerfile: the runner containers are started on the host's daemon through
# the mounted socket.
ARG DOCKER_CLI_VERSION=27.5.1
RUN curl -fsSL https://download.docker.com/linux/static/stable/x86_64/docker-${DOCKER_CLI_VERSION}.tgz \
      | tar xz -C /tmp && mv /tmp/docker/docker /usr/local/bin/docker && rm -rf /tmp/docker

WORKDIR /svc
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund
COPY lib ./lib
COPY judge ./judge
ENV PORT=3060
EXPOSE 3060
CMD ["node", "judge/server.js"]
