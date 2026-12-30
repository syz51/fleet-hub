#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Usage: $0 <image-ref> [timeout-secs]" >&2
  exit 2
fi

IMAGE="$1"
TIMEOUT_SECS="${2:-30}"
if ! [[ "${TIMEOUT_SECS}" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid timeout-secs: ${TIMEOUT_SECS}" >&2
  exit 2
fi

CID=""
cleanup() {
  if [[ -n "${CID}" ]]; then
    docker rm -f "${CID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "Checking entrypoint (--version) on ${IMAGE}..."
VERSION_OUT="$(docker run --rm "${IMAGE}" --version)"
echo "Version output: ${VERSION_OUT}"
if [[ "${VERSION_OUT}" != fleet-hub* ]]; then
  echo "Unexpected --version output: ${VERSION_OUT}" >&2
  exit 1
fi

echo "Starting container from ${IMAGE}..."
CID="$(docker run -d --rm -p 127.0.0.1::9490 "${IMAGE}")"

HOST_ADDR=""
for _ in $(seq 1 20); do
  PORT_LINE="$(docker port "${CID}" 9490/tcp 2>/dev/null | head -n 1 || true)"
  if [[ -n "${PORT_LINE}" ]]; then
    HOST_ADDR="${PORT_LINE}"
    break
  fi
  sleep 0.25
done

if [[ -z "${HOST_ADDR}" ]]; then
  echo "Failed to resolve published port for container ${CID}" >&2
  docker logs "${CID}" >&2 || true
  exit 1
fi

HEALTH_URL="http://${HOST_ADDR}/v1/healthz"
echo "Polling ${HEALTH_URL} (timeout ${TIMEOUT_SECS}s)..."

RESPONSE=""
DEADLINE=$((SECONDS + TIMEOUT_SECS))
while (( SECONDS < DEADLINE )); do
  RUNNING="$(docker inspect -f '{{.State.Running}}' "${CID}" 2>/dev/null || echo false)"
  if [[ "${RUNNING}" != "true" ]]; then
    echo "Container exited prematurely before passing /v1/healthz:" >&2
    docker logs "${CID}" >&2 || true
    exit 1
  fi

  if RESPONSE="$(curl -fsS --max-time 2 "${HEALTH_URL}" 2>/dev/null)"; then
    break
  fi
  sleep 0.5
done

if [[ -z "${RESPONSE}" ]]; then
  echo "Timed out waiting for ${HEALTH_URL}" >&2
  docker logs "${CID}" >&2 || true
  exit 1
fi

echo "Host /v1/healthz response: ${RESPONSE}"

python3 - "${RESPONSE}" <<'PY'
import json
import sys

payload = json.loads(sys.argv[1])
if payload.get("ok") is not True:
    raise SystemExit(f"expected ok=true in /v1/healthz payload, got: {payload!r}")
if not isinstance(payload.get("version"), str) or not payload["version"]:
    raise SystemExit(f"expected non-empty version in /v1/healthz payload, got: {payload!r}")
PY

CONTAINER_UID="$(docker exec "${CID}" id -u)"
if [[ "${CONTAINER_UID}" != "11095" ]]; then
  echo "Expected non-root UID 11095 inside container, got: ${CONTAINER_UID}" >&2
  exit 1
fi

echo "Verifying in-container HEALTHCHECK probe (curl http://127.0.0.1:9490/v1/healthz)..."
INNER_RESPONSE="$(docker exec "${CID}" curl -fsS http://127.0.0.1:9490/v1/healthz)"
echo "In-container /v1/healthz response: ${INNER_RESPONSE}"

echo "Container smoke test passed for ${IMAGE}"
