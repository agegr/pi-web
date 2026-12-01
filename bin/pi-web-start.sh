#!/bin/sh
# Launch the local pi-web fork (production build) for the Pi desktop shell.
#
# The shell calls this with `--no-open --port 30141`; those flags belong to the
# upstream npm launcher. This one always binds 127.0.0.1:30141 and never opens a
# browser, so the arguments are ignored.
set -eu
PROJ=/home/yishi/AllInThis/All_Project/pi-web
cd "$PROJ" || exit 1
exec /usr/bin/node "$PROJ/node_modules/next/dist/bin/next" start -H 127.0.0.1 -p 30141
