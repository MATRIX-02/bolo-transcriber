# Replaces plugins/CMakeLists.txt of OBS: only what a recorder needs (no browser, streaming services, websocket, ...).
cmake_minimum_required(VERSION 3.28...3.30)
foreach(plugin linux-capture linux-pipewire linux-pulseaudio linux-v4l2 obs-ffmpeg obs-filters obs-nvenc obs-outputs obs-x264)
  add_subdirectory(${plugin})
endforeach()
