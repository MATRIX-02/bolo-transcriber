#!/bin/bash
# collect.sh <libobs prefix> <out>: the recorder with only the files it uses, without debug symbols.
set -e
in=$1 out=$2
mkdir -p $out/bin $out/lib/obs-plugins $out/lib/fallback $out/share/obs/obs-plugins
cp $in/bin/{bolo-recorder,obs-nvenc-test,obs-ffmpeg-mux} $out/bin/
for f in $in/lib/lib*.so.*; do [ -L $f ] || cp $f $out/lib/$(patchelf --print-soname $f); done
cp $out/lib/libobs-opengl.so.30 $out/lib/libobs-opengl.so && rm $out/lib/libobs-opengl.so.30   # loaded by this name
cp -r $in/share/obs/libobs $out/share/obs/
for p in linux-capture linux-pipewire linux-pulseaudio linux-v4l2 obs-ffmpeg obs-nvenc obs-outputs obs-x264; do
  cp $in/lib/obs-plugins/$p.so $out/lib/obs-plugins/
  mkdir -p $out/share/obs/obs-plugins/$p/locale
  cp $in/share/obs/obs-plugins/$p/locale/en-US.ini $out/share/obs/obs-plugins/$p/locale/ 2>/dev/null || true
  find $in/share/obs/obs-plugins/$p -maxdepth 1 -type f -exec cp {} $out/share/obs/obs-plugins/$p/ \; 2>/dev/null || true
done
# Libraries that differ between distributions or are often missing go along. The rest (graphics drivers, X11,
# Wayland, PipeWire, PulseAudio, GLib) must be the system's own.
take='libx264|libopus|libjansson|libmbed|libv4l|libjpeg|libpci|libuuid|libxcb-(xinput|composite|xinerama|shm|randr|xfixes)|libX11-xcb'
ldd $in/bin/bolo-recorder $in/bin/obs-ffmpeg-mux $out/lib/obs-plugins/*.so | grep -E "^\s+($take)" | awk '{print $3}' | sort -u | while read f; do cp -L $f $out/lib/$(basename $f); done
# a newer graphics driver needs the system's libva; this copy is only for systems without any (see capture.rs)
cp -L /usr/lib/x86_64-linux-gnu/libva.so.2 /usr/lib/x86_64-linux-gnu/libva-drm.so.2 $out/lib/fallback/
find $out -type f \( -name '*.so*' -o -path '*/bin/*' \) -exec strip --strip-unneeded {} +
for f in $out/lib/*.so*; do patchelf --set-rpath '$ORIGIN' $f; done
for f in $out/lib/obs-plugins/*.so; do patchelf --set-rpath '$ORIGIN/..' $f; done
for f in $out/bin/*; do patchelf --set-rpath '$ORIGIN/../lib' $f; done
echo "== not included, taken from the system:"
find $out -type f \( -name '*.so*' -o -path '*/bin/*' \) -exec readelf -d {} + | grep NEEDED | grep -oE '\[.*\]' | tr -d '[]' | sort -u | while read l; do [ -e $out/lib/$l ] || echo $l; done | tr '\n' ' '
echo; du -sh $out
