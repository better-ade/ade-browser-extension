#!/usr/bin/env python3
"""Draws ADE Browser's Chrome Web Store pictures (story BX11), so they can be made again.

    python3 tools/store-pictures/draw.py

- The icons are not drawn here: they are the ADE logo, from ade-terminal's brand/logo.svg (0.2.0).
- extension/store/promo-tile.png (440x280) and screenshot-1..3.png (1280x800): local fixture pages in this folder,
  taken in a headless Google Chrome or Brave (CHROME=/path/to/browser picks one). The popup in the screenshots is the
  real popup.html, drawn by the real popup.js from a made-up state; the page behind it is a fixture on example.test.
- The browser runs with a throwaway profile in a temporary folder, removed afterwards: never a real or signed-in
  profile, never a real site. The pages are served on 127.0.0.1 only, and only this folder and extension/.
- Screenshots and the promo tile are saved as 24-bit PNG with no alpha, as the store asks.
Needs Pillow. CI needs neither: the tests read only the PNG headers (store_assets_sized).
"""
import functools
import http.server
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading

from PIL import Image

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent.parent
STORE = REPO / "extension" / "store"
SERVED = ("/extension/", "/tools/store-pictures/")
ROOTS = (REPO / "extension", HERE)  # the fixture pages, and the real popup and icons they show


class FixtureHandler(http.server.SimpleHTTPRequestHandler):
    """Serves only files inside this folder and extension/, quietly: the path is resolved first, so ../ or a link
    cannot reach anything else in the repo."""

    def allowed(self):
        if not self.path.split("?", 1)[0].startswith(SERVED):
            return False
        try:
            target = pathlib.Path(self.translate_path(self.path)).resolve()
        except (OSError, ValueError):
            return False
        return any(target == root or root in target.parents for root in ROOTS)

    def do_GET(self):
        if not self.allowed():
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self):
        if not self.allowed():
            self.send_error(404)
            return
        super().do_HEAD()

    def log_message(self, *args):
        pass


def find_browser():
    wanted = os.environ.get("CHROME")
    names = [wanted] if wanted else [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "brave-browser",
    ]
    for name in names:
        found = name if os.path.isfile(name) and os.access(name, os.X_OK) else shutil.which(name)
        if found:
            return found
    sys.exit("draw.py: no Google Chrome or Brave found; set CHROME=/path/to/browser")


def shot(browser, profile, url, out, width, height, work):
    raw = pathlib.Path(work) / (out.stem + ".raw.png")
    subprocess.run([
        browser, "--headless=new", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", "--disable-sync", "--disable-background-networking", "--hide-scrollbars",
        "--force-device-scale-factor=1", f"--window-size={width},{height}", "--virtual-time-budget=4000",
        "--screenshot=" + str(raw), url,
    ], check=True, capture_output=True, timeout=120)
    img = Image.open(raw)
    if img.size != (width, height):
        sys.exit(f"draw.py: {out.name} came out {img.size[0]}x{img.size[1]}, not {width}x{height}")
    img.convert("RGB").save(out, optimize=True)
    print("wrote", out.relative_to(REPO))


def main():
    STORE.mkdir(exist_ok=True)
    browser = find_browser()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(FixtureHandler, directory=str(REPO)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/tools/store-pictures/"
    work = tempfile.mkdtemp(prefix="ade-store-pictures-")
    try:
        profile = os.path.join(work, "profile")  # throwaway: made here, removed below
        shot(browser, profile, base + "promo.html", STORE / "promo-tile.png", 440, 280, work)
        for n, view in enumerate(("share", "shared", "paused"), start=1):
            shot(browser, profile, base + "screenshot.html?view=" + view, STORE / f"screenshot-{n}.png", 1280, 800, work)
    finally:
        server.shutdown()
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
