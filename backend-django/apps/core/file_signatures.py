"""Magic-byte (file signature) validation for uploaded images, audio, and videos.

Used alongside MIME type and extension allowlists so disguised payloads (HTML/SVG/scripts/
executables renamed to .jpg/.mp3/.mp4) are rejected before hitting disk or downstream parsers.
"""
from __future__ import annotations

from typing import BinaryIO

_ISOBMFF_BOXES = (b"ftyp", b"moov", b"mdat", b"wide", b"free", b"skip")


def read_header(source: bytes | bytearray | memoryview | BinaryIO, size: int = 32) -> bytes:
    """Read up to ``size`` leading bytes from a file-like upload or bytes buffer without consuming it."""
    if isinstance(source, (bytes, bytearray, memoryview)):
        return bytes(source[:size])
    pos = None
    try:
        pos = source.tell()
    except Exception:
        pos = 0
    try:
        source.seek(0)
    except Exception:
        pass
    header = source.read(size) or b""
    try:
        source.seek(pos if pos is not None else 0)
    except Exception:
        try:
            source.seek(0)
        except Exception:
            pass
    return bytes(header)


def matches_image_signature(header: bytes, extension: str | None = None) -> bool:
    """Return True if leading bytes match an allowed raster image signature (JPEG, PNG, WEBP, GIF)."""
    if not header:
        return False
    is_jpeg = len(header) >= 3 and header[:3] == b"\xff\xd8\xff"
    is_png = len(header) >= 8 and header[:8] == b"\x89PNG\r\n\x1a\n"
    is_gif = len(header) >= 6 and header[:6] in (b"GIF87a", b"GIF89a")
    is_webp = len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP"

    if not extension:
        return is_jpeg or is_png or is_gif or is_webp

    ext = extension.lower()
    if ext in (".jpg", ".jpeg"):
        return is_jpeg
    if ext == ".png":
        return is_png
    if ext == ".gif":
        return is_gif
    if ext == ".webp":
        return is_webp
    return False


def matches_audio_signature(header: bytes, extension: str | None = None) -> bool:
    """Return True if leading bytes match a supported audio container signature."""
    if len(header) < 2:
        return False
    is_wav = len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WAVE"
    is_ogg = len(header) >= 4 and header[:4] == b"OggS"
    is_ebml = len(header) >= 4 and header[:4] == b"\x1a\x45\xdf\xa3"
    is_isobmff = len(header) >= 8 and header[4:8] in _ISOBMFF_BOXES
    is_id3 = len(header) >= 3 and header[:3] == b"ID3"
    is_adif = len(header) >= 4 and header[:4] == b"ADIF"
    stripped = header.lstrip(b"\x00")
    is_mpeg_or_adts = (
        (header[0] == 0xFF and (header[1] & 0xE0) == 0xE0)
        or (len(stripped) >= 2 and stripped[0] == 0xFF and (stripped[1] & 0xE0) == 0xE0)
    )

    if not (is_wav or is_ogg or is_ebml or is_isobmff or is_id3 or is_adif or is_mpeg_or_adts):
        return False
    if extension and extension.lower() not in (".mp3", ".m4a", ".wav", ".ogg", ".aac", ".webm", ".mp4"):
        return False
    return True


def matches_video_signature(header: bytes, extension: str | None = None) -> bool:
    """Return True if leading bytes match an allowed video container signature (MP4/MOV/M4V/WEBM/MKV)."""
    if len(header) < 4:
        return False
    is_ebml = header[:4] == b"\x1a\x45\xdf\xa3"
    is_isobmff = len(header) >= 8 and header[4:8] in _ISOBMFF_BOXES

    if not extension:
        return is_ebml or is_isobmff

    ext = extension.lower()
    if ext in (".webm", ".mkv"):
        return is_ebml
    if ext in (".mp4", ".m4v", ".mov"):
        return is_isobmff
    return False
