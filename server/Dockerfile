FROM golang:1.26.11-bookworm AS build
WORKDIR /src
ENV GOTOOLCHAIN=local CGO_ENABLED=0 GOPROXY=https://proxy.golang.org
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY cmd ./cmd
COPY db/migrations ./db/migrations
COPY internal ./internal
RUN go build -mod=readonly -trimpath -buildvcs=false -o /out/api ./cmd/api \
    && go build -mod=readonly -trimpath -buildvcs=false -o /out/migrate ./cmd/migrate \
    && go build -mod=readonly -trimpath -buildvcs=false -o /out/media-worker ./cmd/media-worker

FROM golang:1.26.11-bookworm AS native-probe
COPY scripts/install-ffprobe.sh /tmp/install-ffprobe.sh
RUN sed -i 's/\r$//' /tmp/install-ffprobe.sh \
    && FFPROBE_PACKAGE_VERSION=7:5.1.9-0+deb12u1 sh /tmp/install-ffprobe.sh \
    && mkdir -p /probe-root/usr/local/bin /probe-root/usr/local/share/screen-track \
    && cp /usr/local/bin/ffprobe /probe-root/usr/local/bin/ffprobe \
    && cp -R /usr/local/share/screen-track/ffprobe /probe-root/usr/local/share/screen-track/ffprobe \
    && ldd /usr/local/bin/ffprobe | awk '/=> \/|^[[:space:]]*\/lib/ {for(i=1;i<=NF;i++) if($i ~ /^\//) print $i}' | sort -u > /tmp/probe-libraries \
    && while read -r library; do cp --parents -L "$library" /probe-root; done < /tmp/probe-libraries \
    && cp --parents -L /lib64/ld-linux-x86-64.so.2 /probe-root \
    && mkdir -p /probe-root/tmp \
    && chmod 1777 /probe-root/tmp

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=native-probe /probe-root/ /
COPY --from=build /out/api /out/migrate /out/media-worker /
USER 65532:65532
ENV APP_ENV=production HTTP_ADDR=0.0.0.0:8080 MEDIA_FFPROBE=/usr/local/bin/ffprobe
EXPOSE 8080
ENTRYPOINT ["/api"]
