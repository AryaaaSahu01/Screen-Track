#!/bin/sh
# Only create the new private child. Existing content/ownership is never repaired.
set -eu
umask 077
if [ ! -e /media/private ] && [ ! -L /media/private ]; then
 test -z "$(find /media -mindepth 1 -maxdepth 1 -print -quit)" || { echo 'Unexpected media volume contents; preserved.' >&2;exit 1; }
 mkdir -m 700 /media/private
 chown 65532:65532 /media/private
fi
test -d /media/private && test ! -L /media/private
[ "$(stat -c '%u:%g:%a' /media/private)" = '65532:65532:700' ] || { echo 'Existing private media permissions mismatch; preserved.' >&2;exit 1; }
