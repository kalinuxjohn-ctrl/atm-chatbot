"""
Génère l'image et les vidéos de chaque avatar de l'ATM-Chatbot à partir de
son dessin (frontend/public/js/components/avatar.js).

Fichiers produits dans frontend/public/assets/avatars/videos/ :

    <nom>-repos.webp                image fixe, affichée au repos
    <nom>-reflexion.webm / .mp4     en boucle pendant que l'ATM-Chatbot réfléchit
    <nom>-erreur.webm / .mp4        jouée une fois quand une erreur survient
    <nom>-parole.webm / .mp4        en boucle pendant que l'ATM-Chatbot parle

WebM (VP9) est lu par Chrome, Edge et Firefox ; MP4 (H.264) sert à Safari.
Le navigateur n'en télécharge qu'un des deux.

Principe : un navigateur affiche l'avatar avec ses animations CSS
(css/components.css), les met en pause, puis avance le temps image par image.
Chaque image est capturée en double résolution (contours nets), puis ffmpeg
encode la vidéo. Un fichier de plus de MAX_FILE_BYTES est réencodé, plus
compressé, jusqu'à passer sous la limite.

Usage, depuis la racine du dépôt (inutile de lancer le frontend) :

    python scripts/render_avatar_videos.py
    python scripts/render_avatar_videos.py --ffmpeg C:/outils/ffmpeg.exe

Dépendances : playwright (avec Edge ou Chromium) et ffmpeg, pris dans cet
ordre : option --ffmpeg, paquet Python imageio-ffmpeg, commande du PATH.
"""

from __future__ import annotations

import argparse
import functools
import http.server
import shutil
import subprocess
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_DIRECTORY = ROOT / "frontend" / "public"
OUTPUT_DIRECTORY = PUBLIC_DIRECTORY / "assets" / "avatars" / "videos"

# Clé de AVATARS (avatar.js) -> nom des fichiers (champ `media` de l'avatar).
AVATAR_MEDIA_NAMES = {"female": "technicienne", "male": "technicien", "robot": "robot"}

VIDEO_SIZE = 256  # côté de la vidéo, en pixels (l'avatar le plus grand s'affiche en ~200 px)
CAPTURE_SCALE = 2  # capture en 512 px, réduite ensuite : contours plus nets
FRAMES_PER_SECOND = 30
MAX_FILE_BYTES = 1_000_000  # 1 Mo par fichier, au maximum

# Qualité, de la meilleure à la plus légère : on garde la première sous la limite.
# (Plus le nombre est grand, plus le fichier est compressé.)
WEBM_QUALITY_STEPS = (34, 40, 46, 52)
MP4_QUALITY_STEPS = (24, 28, 32, 36)


@dataclass(frozen=True)
class Clip:
    state: str  # valeur de data-state qui déclenche l'animation CSS
    file_suffix: str
    seconds: float  # durée d'un cycle complet des animations de cet état
    loops: bool


CLIPS = (
    Clip("thinking", "reflexion", 6.0, loops=True),  # avatar-think-* : 6 s
    Clip("error", "erreur", 2.8, loops=False),  # avatar-error-* : 2,8 s, une seule fois
    Clip("speaking", "parole", 4.2, loops=True),  # avatar-talk : aller-retour de 1,4 s, 3 fois
)

# Page « studio » : l'avatar seul, sur un disque de couleur chaude. Le même fond
# sert à l'image de repos et aux vidéos : le passage de l'une à l'autre est invisible.
STUDIO_HTML = f"""<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="css/components.css">
  <style>
    html, body {{ margin: 0; }}
    #stage {{
      width: {VIDEO_SIZE}px;
      height: {VIDEO_SIZE}px;
      background: radial-gradient(circle at 50% 36%, #fdf6ee 0%, #f3e4d4 55%, #e2c7ad 100%);
    }}
    #stage .avatar {{ border-radius: 0; }}
  </style>
</head>
<body>
  <div id="stage"></div>
  <script type="module">
    import {{ renderAvatarDrawing }} from "./js/components/avatar.js";

    // Affiche l'avatar dans l'état demandé, animations en pause au temps 0.
    window.showAvatar = (avatarKey, state) => {{
      const avatar = renderAvatarDrawing(avatarKey);
      if (state) avatar.dataset.state = state;
      document.querySelector("#stage").replaceChildren(avatar);
      document.getAnimations().forEach((animation) => animation.pause());
    }};

    // Place toutes les animations au même instant (en millisecondes).
    window.seekAnimations = (milliseconds) => {{
      document.getAnimations().forEach((animation) => {{ animation.currentTime = milliseconds; }});
    }};

    window.studioReady = true;
  </script>
</body>
</html>"""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--ffmpeg", help="chemin de ffmpeg (sinon imageio-ffmpeg, puis le PATH)")
    arguments = parser.parse_args()

    ffmpeg = find_ffmpeg(arguments.ffmpeg)
    OUTPUT_DIRECTORY.mkdir(parents=True, exist_ok=True)

    with serve_public_directory() as base_url, sync_playwright() as playwright:
        browser = launch_browser(playwright)
        page = browser.new_page(
            viewport={"width": VIDEO_SIZE, "height": VIDEO_SIZE},
            device_scale_factor=CAPTURE_SCALE,
        )
        studio_url = f"{base_url}/__avatar_studio.html"
        page.route(studio_url, lambda route: route.fulfill(content_type="text/html", body=STUDIO_HTML))
        page.goto(studio_url)
        page.wait_for_function("window.studioReady === true")

        for avatar_key, media_name in AVATAR_MEDIA_NAMES.items():
            with tempfile.TemporaryDirectory() as temporary:
                frames_directory = Path(temporary)
                render_still_image(page, ffmpeg, avatar_key, media_name, frames_directory)
                for clip in CLIPS:
                    capture_frames(page, avatar_key, clip, frames_directory)
                    for extension in ("webm", "mp4"):
                        encode_video(ffmpeg, frames_directory, OUTPUT_DIRECTORY / f"{media_name}-{clip.file_suffix}.{extension}")
        browser.close()

    print_summary()


def find_ffmpeg(explicit_path: str | None) -> str:
    if explicit_path:
        return explicit_path
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        pass
    found = shutil.which("ffmpeg")
    if not found:
        raise SystemExit("ffmpeg introuvable : installez-le, ou `pip install imageio-ffmpeg`, ou passez --ffmpeg.")
    return found


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args) -> None:  # pas de journal pour chaque fichier servi
        pass


class serve_public_directory:
    """Sert frontend/public sur un port libre le temps du rendu (les modules JS exigent HTTP)."""

    def __enter__(self) -> str:
        handler = functools.partial(_QuietHandler, directory=str(PUBLIC_DIRECTORY))
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{self.server.server_port}"

    def __exit__(self, *exception) -> None:
        self.server.shutdown()


def launch_browser(playwright):
    """Edge s'il est installé (Windows), sinon le Chromium de Playwright."""
    try:
        return playwright.chromium.launch(channel="msedge")
    except Exception:
        return playwright.chromium.launch()


def capture_stage(page: Page, path: Path) -> None:
    page.locator("#stage").screenshot(path=path, animations="allow")


def render_still_image(page: Page, ffmpeg: str, avatar_key: str, media_name: str, frames_directory: Path) -> None:
    page.evaluate("([key]) => window.showAvatar(key, null)", [avatar_key])
    page.evaluate("window.seekAnimations(0)")  # yeux ouverts
    capture = frames_directory / "repos.png"
    capture_stage(page, capture)
    output = OUTPUT_DIRECTORY / f"{media_name}-repos.webp"
    run_ffmpeg(ffmpeg, ["-i", str(capture), "-vf", scale_filter(), "-c:v", "libwebp", "-quality", "88", str(output)])
    print(f"  {output.name:32} {output.stat().st_size / 1024:6.1f} Ko")


def capture_frames(page: Page, avatar_key: str, clip: Clip, frames_directory: Path) -> None:
    """Une capture par image. Une boucle s'arrête juste avant de revenir à l'image 0."""
    for old_frame in frames_directory.glob("frame-*.png"):
        old_frame.unlink()
    page.evaluate("([key, state]) => window.showAvatar(key, state)", [avatar_key, clip.state])
    frame_count = round(clip.seconds * FRAMES_PER_SECOND) + (0 if clip.loops else 1)
    for index in range(frame_count):
        page.evaluate("(time) => window.seekAnimations(time)", index * 1000 / FRAMES_PER_SECOND)
        capture_stage(page, frames_directory / f"frame-{index:04d}.png")


def encode_video(ffmpeg: str, frames_directory: Path, output: Path) -> None:
    is_webm = output.suffix == ".webm"
    for quality in WEBM_QUALITY_STEPS if is_webm else MP4_QUALITY_STEPS:
        codec = (
            ["-c:v", "libvpx-vp9", "-crf", str(quality), "-b:v", "0", "-row-mt", "1"]
            if is_webm
            else ["-c:v", "libx264", "-crf", str(quality), "-preset", "slow", "-movflags", "+faststart"]
        )
        run_ffmpeg(ffmpeg, [
            "-framerate", str(FRAMES_PER_SECOND),
            "-i", str(frames_directory / "frame-%04d.png"),
            "-vf", f"{scale_filter()},format=yuv420p",
            *codec, "-an", str(output),
        ])
        if output.stat().st_size <= MAX_FILE_BYTES:
            print(f"  {output.name:32} {output.stat().st_size / 1024:6.1f} Ko (qualité {quality})")
            return
    raise SystemExit(f"{output.name} dépasse {MAX_FILE_BYTES} octets même à la compression maximale.")


def scale_filter() -> str:
    return f"scale={VIDEO_SIZE}:{VIDEO_SIZE}:flags=lanczos"


def run_ffmpeg(ffmpeg: str, arguments: list[str]) -> None:
    subprocess.run([ffmpeg, "-y", "-loglevel", "error", *arguments], check=True)


def print_summary() -> None:
    """Poids téléchargé par un navigateur : l'image + un seul format vidéo par état."""
    for media_name in AVATAR_MEDIA_NAMES.values():
        files = [OUTPUT_DIRECTORY / f"{media_name}-repos.webp"]
        files += [OUTPUT_DIRECTORY / f"{media_name}-{clip.file_suffix}.webm" for clip in CLIPS]
        total = sum(path.stat().st_size for path in files)
        print(f"{media_name} : {total / 1024:.0f} Ko au total (image + 3 vidéos)")


if __name__ == "__main__":
    main()
