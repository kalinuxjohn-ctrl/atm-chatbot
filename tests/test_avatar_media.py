"""
Image et vidéos des avatars (scripts/render_avatar_videos.py) : chaque avatar
déclaré avec un champ `media` dans avatar.js doit avoir tous ses fichiers, et
chaque fichier doit rester léger.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AVATAR_SCRIPT = ROOT / "frontend/public/js/components/avatar.js"
MEDIA_DIRECTORY = ROOT / "frontend/public/assets/avatars/videos"
MAX_FILE_BYTES = 1_000_000  # 1 Mo par fichier
MAX_AVATAR_BYTES = 3_000_000  # image + 3 vidéos (un seul format téléchargé)
VIDEO_SUFFIXES = ("reflexion", "erreur", "parole")


def declared_media_names():
    return re.findall(r'media:\s*"([\w-]+)"', AVATAR_SCRIPT.read_text(encoding="utf-8"))


def test_every_avatar_declares_its_media():
    assert declared_media_names() == ["technicienne", "technicien", "robot"]


def test_every_avatar_has_its_still_image_and_three_videos_in_both_formats():
    for name in declared_media_names():
        expected = [f"{name}-repos.webp"]
        expected += [f"{name}-{suffix}.{extension}" for suffix in VIDEO_SUFFIXES for extension in ("webm", "mp4")]
        missing = [file for file in expected if not (MEDIA_DIRECTORY / file).is_file()]
        assert not missing, f"Fichiers manquants : {missing}"


def test_media_files_stay_light():
    for path in MEDIA_DIRECTORY.iterdir():
        assert path.stat().st_size <= MAX_FILE_BYTES, f"{path.name} dépasse 1 Mo"
    for name in declared_media_names():
        for extension in ("webm", "mp4"):
            files = [MEDIA_DIRECTORY / f"{name}-repos.webp"]
            files += [MEDIA_DIRECTORY / f"{name}-{suffix}.{extension}" for suffix in VIDEO_SUFFIXES]
            assert sum(path.stat().st_size for path in files) <= MAX_AVATAR_BYTES
