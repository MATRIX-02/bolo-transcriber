#!/bin/bash
# Builds Bolo's screen recorder for Linux. Needs Docker; the first run compiles FFmpeg and OBS (about 5 minutes),
# later runs only what changed.
#   dist/  the program with its libraries, used by development builds of Bolo (another folder: build.sh <folder>)
#   pack/  the same as one file, for the packages: Bolo unpacks it on first use. (As loose files, the AppImage
#          tools would rewrite its libraries.) Add it with: npx tauri build --config src-tauri/tauri.recorder.conf.json
set -e
cd "$(dirname "$0")"
out=${1:-dist}
docker build --progress=plain --target build -t bolo-recorder-build . 2>&1 | tail -n ${LINES_SHOWN:-15}
rm -rf "$out.new"; docker build -q --target dist --output "type=local,dest=$out.new" . >/dev/null
rm -rf "$out"; mv "$out.new" "$out"
if [ "$out" = dist ]; then
  mkdir -p pack
  tar -C dist --sort=name --owner=0 --group=0 --mtime=@0 -c . | gzip -9n > pack/recorder.tar.gz
  sha256sum pack/recorder.tar.gz | cut -c1-16 > pack/id
fi
echo "Built $out"
