#!/bin/sh
# Native ffprobe only. Extract it from the distribution-authenticated package;
# install only its shared runtime dependencies, never the ffmpeg encoder binary.
set -eu
if [ "$(id -u)" != 0 ]; then echo 'ffprobe provisioning requires root in the build/CI environment' >&2; exit 1; fi
work=$(mktemp -d /tmp/screen-track-ffprobe.XXXXXX)
trap 'rm -rf "$work"' EXIT HUP INT TERM
cd "$work"
apt-get update
version=${FFPROBE_PACKAGE_VERSION:-$(apt-cache policy ffmpeg | awk '/Candidate:/ {print $2; exit}')}
case "$version" in ''|'(none)'|*[!a-zA-Z0-9.+:~_-]*) echo 'No valid native ffprobe package version' >&2; exit 1;; esac
apt-get download "ffmpeg=$version"
set -- ./*.deb
[ "$#" = 1 ] && [ -f "$1" ] || { echo 'Expected one ffprobe source package' >&2; exit 1; }
package=$1
dependencies=$(dpkg-deb -f "$package" Depends | sed -E 's/\([^)]*\)//g; s/\|[^,]*//g; s/,/ /g')
for dependency in $dependencies; do
 case "$dependency" in
  lib*) case "$dependency" in *[!a-z0-9.+-]*) echo 'Invalid native runtime dependency' >&2; exit 1;; esac;;
  *) echo 'Unexpected native runtime dependency' >&2; exit 1;;
 esac
done
# Intentional splitting: validated package names, never user flags or a shell command.
# shellcheck disable=SC2086
apt-get install -y --no-install-recommends $dependencies
dpkg-deb -x "$package" extracted
install -m 0755 extracted/usr/bin/ffprobe /usr/local/bin/ffprobe
mkdir -p /usr/local/share/screen-track/ffprobe
cp extracted/usr/share/doc/ffmpeg/copyright /usr/local/share/screen-track/ffprobe/copyright
{
 dpkg-deb -f "$package" Package Version Architecture
 sha256sum "$package"
 /usr/local/bin/ffprobe -version
 /usr/local/bin/ffprobe -buildconf
} > /usr/local/share/screen-track/ffprobe/provenance.txt
cat /usr/local/share/screen-track/ffprobe/provenance.txt
