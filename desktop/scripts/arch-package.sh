#!/usr/bin/env bash
# Makes the Arch Linux package (Arch, CachyOS, Manjaro, EndeavourOS) from the .deb that `tauri build` made, so both
# hold the same files. Needs only ar, tar and zstd, so it also runs on Ubuntu:
#
#   desktop/scripts/arch-package.sh Bolo_2.3.0_amd64.deb [output folder]
#
# Install the result with: sudo pacman -U <file>
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
deb=$(realpath "${1:?usage: arch-package.sh <package.deb> [output folder]}")
out=$(realpath "${2:-$(dirname "$deb")}")
name=bolo-transcriber
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir "$work/deb" "$work/pkg"

(cd "$work/deb" && ar x "$deb")
tar xf "$work"/deb/data.tar.* -C "$work/pkg"
version=$(tar xOf "$work"/deb/control.tar.* --wildcards '*control' | sed -n 's/^Version: //p')
[ -n "$version" ] || { echo "no version in $deb" >&2; exit 1; }
version=${version//-/_}-1 # pacman allows no "-" in a version; -1 is the package's own revision

echo pacman > "$work/pkg/usr/lib/Bolo/installer" # tells the app's updater to use pacman (src/updates.rs)
# KDE on Wayland finds a window's icon by this file's name, which must be the program's
mv "$work/pkg/usr/share/applications/Bolo.desktop" "$work/pkg/usr/share/applications/transcriber.desktop"
install -Dm644 "$here/../../LICENSE" "$work/pkg/usr/share/licenses/$name/LICENSE"
chmod -R u=rwX,go=rX "$work/pkg"

cat > "$work/pkg/.PKGINFO" <<END
pkgname = $name
pkgbase = $name
pkgver = $version
pkgdesc = Local Whisper transcription with exact speaker names, AI and study tools
url = https://github.com/MATRIX-02/bolo-transcriber
builddate = $(date +%s)
packager = Bolo
size = $(du -sb "$work/pkg/usr" | cut -f1)
arch = x86_64
license = GPL-3.0-or-later
depend = webkit2gtk-4.1
depend = gtk3
depend = libsoup3
depend = alsa-lib
depend = libpulse
depend = libglvnd
depend = wayland
depend = xdg-utils
depend = python
depend = ffmpeg
depend = gst-plugins-good
depend = gst-libav
optdepend = python312: the engine needs Python 3.10-3.12 if the system's is newer (AUR)
optdepend = libpipewire: screen recording on Wayland
optdepend = libva: recording with an AMD or Intel graphics chip
optdepend = polkit: updating from the About page
END

file="$out/$name-$version-x86_64.pkg.tar.zst"
# .PKGINFO first: pacman reads it without unpacking the rest
tar -C "$work/pkg" --owner=0 --group=0 --numeric-owner --sort=name -cf - .PKGINFO usr | zstd -q -19 -T0 -f -o "$file"
echo "$file"
