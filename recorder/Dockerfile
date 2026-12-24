# Builds bolo-recorder and the parts of OBS it needs, for any Linux from Ubuntu 22.04 (glibc 2.35) on.
# Run it with recorder/build.sh, which puts the result in recorder/dist.
FROM ubuntu:22.04 AS build
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends build-essential ca-certificates curl git ninja-build pkg-config nasm patchelf python3-pip \
 extra-cmake-modules libglib2.0-dev libpipewire-0.3-dev libpulse-dev libwayland-dev libxkbcommon-dev libgl1-mesa-dev libegl1-mesa-dev libgles2-mesa-dev libglvnd-dev \
 libx11-dev libx11-xcb-dev libxcb1-dev libxcb-randr0-dev libxcb-shm0-dev libxcb-xinerama0-dev libxcb-composite0-dev libxcb-xfixes0-dev libxcb-xinput-dev libxinerama-dev libxss-dev \
 libjansson-dev libmbedtls-dev uthash-dev libsimde-dev uuid-dev zlib1g-dev libva-dev libdrm-dev libpci-dev libv4l-dev libudev-dev libx264-dev libspeexdsp-dev libopus-dev \
 && pip3 install -q cmake==3.30.5
ARG JOBS=6
ARG FFMPEG=n7.1.5
ARG NVHEADERS=n12.1.14.0
ARG OBS=32.1.0
RUN git clone -q --depth 1 -b $NVHEADERS https://github.com/FFmpeg/nv-codec-headers /b/nv && make -C /b/nv install PREFIX=/usr
# Encoding and writing files only, plus the decoders webcams need
RUN git clone -q --depth 1 -b $FFMPEG https://github.com/FFmpeg/FFmpeg /b/ff && cd /b/ff && ./configure --prefix=/opt/libobs --enable-shared --disable-static --disable-doc \
  --disable-autodetect --disable-network --enable-gpl --enable-version3 --enable-libx264 --enable-libopus --enable-vaapi --enable-libdrm --enable-zlib \
  --disable-programs --enable-ffmpeg --enable-ffprobe --disable-decoders --enable-decoder=mjpeg,h264,hevc,rawvideo,aac,opus,flac,alac,pcm_s16le,pcm_s24le,pcm_f32le \
  --disable-demuxers --enable-demuxer=mov,matroska,wav,aac,flac,ogg,concat --disable-indevs --disable-outdevs --disable-postproc \
  && make -j$JOBS >/dev/null && make install >/dev/null
RUN git clone -q --depth 1 -b $OBS https://github.com/obsproject/obs-studio /b/obs
COPY libobs/plugins.cmake /b/obs/plugins/CMakeLists.txt
COPY libobs/glib-compat.h /b/glib-compat.h
RUN cd /b/obs && sed -i 's/find_package(Gio 2.76 REQUIRED)/find_package(Gio REQUIRED)/' plugins/linux-pipewire/CMakeLists.txt \
 && sed -i '1i #include "/b/glib-compat.h"' $(grep -l g_clear_fd plugins/linux-pipewire/*.c) \
 && sed -i '/add_subdirectory(test\/test-input)/d; /add_subdirectory(frontend)/d' CMakeLists.txt \
 && PKG_CONFIG_PATH=/opt/libobs/lib/pkgconfig cmake -S . -B /b/out -G Ninja -DCMAKE_BUILD_TYPE=RelWithDebInfo -DCMAKE_INSTALL_PREFIX=/opt/libobs -DCMAKE_PREFIX_PATH=/opt/libobs \
  -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_COMPILE_WARNING_AS_ERROR=OFF -DOBS_VERSION_OVERRIDE=$OBS -DENABLE_FRONTEND=OFF -DENABLE_SCRIPTING=OFF -DENABLE_NEW_MPEGTS_OUTPUT=OFF \
  -DENABLE_RELOCATABLE=ON -DENABLE_VIRTUALCAM=OFF -DENABLE_RNNOISE=ON -DENABLE_SPEEXDSP=ON \
 && cmake --build /b/out -j$JOBS && cmake --install /b/out

COPY bolo-recorder.c collect.sh /b/
RUN cd /b && gcc -O2 -g1 -Wall -Wextra -o /opt/libobs/bin/bolo-recorder bolo-recorder.c -I/opt/libobs/include -I/opt/libobs/include/obs -L/opt/libobs/lib \
  -lobs -lavcodec -lavutil -lswscale -lX11 -lwayland-client $(pkg-config --cflags --libs glib-2.0) -lm -lpthread -Wl,-rpath,'$ORIGIN/../lib' \
 && bash collect.sh /opt/libobs /dist

FROM scratch AS dist
COPY --from=build /dist /
