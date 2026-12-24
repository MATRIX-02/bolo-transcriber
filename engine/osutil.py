"""What differs between Windows, Linux and macOS for the engine."""
import os, sys, glob, shutil, subprocess
from pathlib import Path

WIN, MAC = os.name == "nt", sys.platform == "darwin"


def _run(*cmd): subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _output(*cmd):
    try: return subprocess.run(cmd, capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError): return ""


_gpu_mb = None
def gpu_memory_mb():
    """Memory of the smallest NVIDIA card. Plenty when it can't be read, so nothing is held back."""
    global _gpu_mb
    if _gpu_mb is None:
        rows = [int(x) for x in _output("nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits").split() if x.isdigit()]
        _gpu_mb = min(rows) if rows else 1 << 20
    return _gpu_mb


def open_path(p):
    """Open a file or folder with its default program."""
    if WIN: os.startfile(p)
    else: _run("open" if MAC else "xdg-open", p)


def reveal(p):
    """Show a file in the file manager, selected where the file manager can do that."""
    if WIN: _run("explorer", "/select,", os.path.normpath(p))
    elif MAC: _run("open", "-R", p)
    else:
        try:
            ok = subprocess.run(["dbus-send", "--session", "--print-reply", "--dest=org.freedesktop.FileManager1",
                                 "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems",
                                 # commas separate array items in dbus-send, so they must be escaped too
                                 "array:string:" + Path(p).absolute().as_uri().replace(",", "%2C"), "string:"],
                                capture_output=True, timeout=5).returncode == 0
        except (OSError, subprocess.SubprocessError): ok = False
        if not ok: _run("xdg-open", os.path.dirname(os.path.abspath(p)))


def videos_dir():
    home = os.path.expanduser("~")
    if MAC: return os.path.join(home, "Movies")
    if not WIN:
        d = _output("xdg-user-dir", "VIDEOS")   # localised name; prints the home folder when unset
        if d and os.path.normpath(d) != os.path.normpath(home): return d
    return os.path.join(home, "Videos")


def wait_for_exit(pid):
    """Block until the desktop app (our parent) is gone."""
    if WIN:
        import ctypes
        k = ctypes.windll.kernel32
        h = k.OpenProcess(0x00100000, False, pid)   # SYNCHRONIZE
        if h: k.WaitForSingleObject(h, 0xFFFFFFFF)
    else:
        import time
        while os.getppid() == pid: time.sleep(1)    # an orphan gets a new parent


def load_cuda(site_dirs):
    """Make the CUDA libraries shipped as pip wheels visible to ctranslate2."""
    if WIN:
        for sp in site_dirs:
            for d in glob.glob(os.path.join(sp, "nvidia", "*", "bin")):
                try: os.add_dll_directory(d)
                except OSError: pass
                os.environ["PATH"] = d + os.pathsep + os.environ["PATH"]
    elif not MAC and os.path.exists("/proc/driver/nvidia"):
        # LD_LIBRARY_PATH is only read at process start: load them now, and later lookups by name find them
        import ctypes
        for name in ("cublas/lib/libcublasLt.so.12", "cublas/lib/libcublas.so.12", "cudnn/lib/libcudnn.so.9"):
            for sp in site_dirs:
                p = os.path.join(sp, "nvidia", name)
                if not os.path.exists(p): continue
                try: ctypes.CDLL(p, mode=ctypes.RTLD_GLOBAL); break
                except OSError: pass


def pdf_fonts():
    """(regular, bold, fallbacks for Hindi/symbols/CJK): paths of installed fonts, for PDF export."""
    if WIN:
        d = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")
        return (os.path.join(d, "arial.ttf"), os.path.join(d, "arialbd.ttf"),
                [os.path.join(d, f) for f in ("Nirmala.ttc", "Nirmala.ttf", "seguisym.ttf", "msyh.ttc")])
    if MAC:
        d = "/System/Library/Fonts/Supplemental"
        return f"{d}/Arial.ttf", f"{d}/Arial Bold.ttf", [f"{d}/Arial Unicode.ttf", "/Library/Fonts/Arial Unicode.ttf"]
    def match(q): return _output("fc-match", "-f", "%{file}", q)
    return (match("sans:fontformat=TrueType:variable=false"), match("sans:bold:fontformat=TrueType:variable=false"),
            list(dict.fromkeys(filter(None, (match(f"sans:lang={x}") for x in ("hi", "zh-cn", "ja", "ko", "ta", "te", "bn"))))))


FFMPEG_FIX = "winget install Gyan.FFmpeg" if WIN else "brew install ffmpeg" if MAC else \
    next((f"sudo {c} ffmpeg" for t, c in (("apt", "apt install"), ("dnf", "dnf install"), ("pacman", "pacman -S"), ("zypper", "zypper install"))
          if shutil.which(t)), "install ffmpeg with your package manager")
