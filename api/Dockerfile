# Skeler Labs API - multi-stage container image.
#
# Build from the api directory:
#   docker build -t skeler-labs-api .
#
# The runtime image contains only the statically linked Go binary, CA roots and
# tzdata. All configuration is supplied at runtime through environment
# variables; no .env file or credential is copied into a layer.

FROM golang:1.24-alpine AS build

WORKDIR /src

# Dependencies are cached separately from application source.
COPY go.mod go.sum ./
RUN go mod download

COPY . .

ENV CGO_ENABLED=0 \
    GOOS=linux

RUN go build -trimpath -ldflags="-s -w" -o /out/skeler-api ./cmd/api

FROM alpine:3.21

# CA roots are required for Postgres TLS, mail relay and the Fly/Northflank
# control-plane APIs. Busybox wget powers the container health check.
RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S app \
    && adduser -S -G app -h /app app

WORKDIR /app

COPY --from=build /out/skeler-api /app/skeler-api

USER app

ENV PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:${PORT}/api/ping" >/dev/null || exit 1

ENTRYPOINT ["/app/skeler-api"]
