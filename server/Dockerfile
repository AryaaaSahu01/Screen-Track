FROM golang:1.26.11-bookworm AS build
WORKDIR /src
ENV GOTOOLCHAIN=local CGO_ENABLED=0
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY cmd ./cmd
COPY db/migrations ./db/migrations
COPY internal ./internal
RUN go build -mod=readonly -trimpath -buildvcs=false -o /out/api ./cmd/api \
    && go build -mod=readonly -trimpath -buildvcs=false -o /out/migrate ./cmd/migrate
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/api /out/migrate /
USER 65532:65532
ENV APP_ENV=production HTTP_ADDR=0.0.0.0:8080
EXPOSE 8080
ENTRYPOINT ["/api"]