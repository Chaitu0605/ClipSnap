"""
ClipSnap Local FastAPI + FFmpeg Backend (127.0.0.1:8766).
PodSense uses port 8765 — ClipSnap uses port 8766 so both run side-by-side cleanly.

Features:
- Strictly localhost binding (127.0.0.1:8766)
- Token authentication on all processing endpoints (X-ClipSnap-Token header, constant-time compare)
- Auto-detects FFmpeg & FFprobe (PATH, env override, standard Windows install paths)
- Supports authorized local file & recorded tab WebM processing:
  * Accurate video trimming (start / end timestamps)
  * MP4 / WebM conversion
  * Audio-only export (MP3 / M4A)
  * Video compression (balanced / small / high CRF presets)
  * Aspect ratios: original, vertical 9:16 crop, square 1:1 crop with adjustable X/Y anchor
  * Quality selection up to source resolution (original, 1080p, 720p, 480p)
- Strict allowlists + UUID workspace paths (zero shell injection, zero path traversal)
- Cancellable background processing jobs (POST /jobs/{job_id}/cancel)
- Automatic temporary file cleanup after TTL expiry
- Never bypasses DRM or downloads protected streams
"""

import asyncio
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

try:
    from dotenv import load_dotenv
    _env_path = Path(__file__).resolve().parent / ".env"
    if _env_path.is_file():
        load_dotenv(dotenv_path=_env_path)
except (ImportError, OSError):
    pass

app = FastAPI(title="ClipSnap Local Processing Backend", version="1.0.0")

# Allow requests from Chrome extensions and local dev origins only
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(chrome-extension://.*|https://(www|m)\.youtube\.com|http://localhost(:\d+)?|http://127\.0\.0\.1(:\d+)?)$",
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-ClipSnap-Token"],
)


@app.middleware("http")
async def add_pna_header(request, call_next):
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response

BACKEND_DIR = Path(__file__).resolve().parent
WORKSPACE_DIR = BACKEND_DIR / "workspace"
WORKSPACE_DIR.mkdir(parents=True, exist_ok=True)

MAX_UPLOAD_BYTES = int(os.getenv("CLIPSNAP_MAX_UPLOAD_MB", "512")) * 1024 * 1024
TEMP_FILE_TTL_SECONDS = int(os.getenv("CLIPSNAP_TEMP_TTL_SECONDS", "1800"))  # 30 min

# Auth token: read strictly from env/.env; generate an ephemeral token warning if unset
def _load_or_init_token() -> str:
    env_tok = os.getenv("CLIPSNAP_AUTH_TOKEN", "").strip()
    if len(env_tok) >= 16:
        return env_tok
    token_file = BACKEND_DIR / ".clipsnap-token"
    if token_file.is_file():
        existing = token_file.read_text(encoding="ascii").strip()
        if len(existing) >= 16:
            return existing
    generated = secrets.token_urlsafe(24)
    try:
        token_file.write_text(generated, encoding="ascii")
    except OSError:
        pass
    return generated

AUTH_TOKEN = _load_or_init_token()

ALLOWED_FORMATS = {"mp4", "webm", "mp3", "m4a"}
ALLOWED_ASPECTS = {"original", "9:16", "1:1"}
ALLOWED_CROP_MODES = {"auto", "manual", "original", "16:9", "9:16", "1:1", "full_tab"}
ALLOWED_QUALITIES = {"original", "1080p", "720p", "480p"}
ALLOWED_COMPRESSION = {"high", "balanced", "small"}
SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._ -]+")


def _is_full_ffmpeg(binary: str) -> bool:
    """Reject stripped binaries (such as bundled game-streamer ffmpeg builds) lacking standard codecs."""
    try:
        res = subprocess.run(
            [binary, "-version"],
            capture_output=True,
            text=True,
            timeout=4,
            check=False,
        )
        out = (res.stdout or "") + (res.stderr or "")
        return res.returncode == 0 and "--disable-decoders" not in out
    except Exception:
        return False


def detect_ffmpeg_binaries() -> Dict[str, Optional[str]]:
    ff_env = os.getenv("CLIPSNAP_FFMPEG_PATH", "").strip()
    fp_env = os.getenv("CLIPSNAP_FFPROBE_PATH", "").strip()

    ff_candidates = [ff_env, shutil.which("ffmpeg") or "", r"C:\ffmpeg\bin\ffmpeg.exe"]
    fp_candidates = [fp_env, shutil.which("ffprobe") or "", r"C:\ffmpeg\bin\ffprobe.exe"]

    # Scan WinGet packages directory if present
    local_app = os.getenv("LOCALAPPDATA", "")
    if local_app:
        winget_pkgs = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
        if winget_pkgs.is_dir():
            for match in winget_pkgs.glob("Gyan.FFmpeg*/**/bin/ffmpeg.exe"):
                ff_candidates.append(str(match))
            for match in winget_pkgs.glob("Gyan.FFmpeg*/**/bin/ffprobe.exe"):
                fp_candidates.append(str(match))

    ffmpeg_path = next((c for c in ff_candidates if c and os.path.isfile(c) and _is_full_ffmpeg(c)), None)
    ffprobe_path = next((c for c in fp_candidates if c and os.path.isfile(c)), None)
    return {"ffmpeg": ffmpeg_path, "ffprobe": ffprobe_path}


def sanitize_filename(name: str, ext: str) -> str:
    cleaned = SAFE_FILENAME_RE.sub("_", (name or "clipsnap-export").strip()).strip(" ._")
    if not cleaned:
        cleaned = "clipsnap-export"
    cleaned = cleaned[:80]
    if cleaned.lower().endswith(f".{ext}"):
        return cleaned
    return f"{cleaned}.{ext}"


def build_video_filter(aspect: str, quality: str, crop_x: float, crop_y: float) -> Optional[str]:
    filters: List[str] = []
    cx = max(0.0, min(1.0, float(crop_x)))
    cy = max(0.0, min(1.0, float(crop_y)))

    if aspect == "9:16":
        # Center/adjustable vertical crop preserving max available height
        filters.append(
            f"crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':'(iw-ow)*{cx:.3f}':'(ih-oh)*{cy:.3f}'"
        )
    elif aspect == "1:1":
        filters.append(
            f"crop='min(iw,ih)':'min(iw,ih)':'(iw-ow)*{cx:.3f}':'(ih-oh)*{cy:.3f}'"
        )

    if quality in {"1080p", "720p", "480p"}:
        height = int(quality[:-1])
        # Scale down only if larger than target, keeping even dimensions for H.264
        filters.append(f"scale=-2:'min({height},ih)'")
    else:
        # Ensure even dimensions for yuv420p compatibility
        filters.append("scale='trunc(iw/2)*2':'trunc(ih/2)*2'")

    return ",".join(filters) if filters else None


def build_ffmpeg_command(
    ffmpeg_bin: str,
    input_path: Path,
    output_path: Path,
    start_sec: Optional[float],
    end_sec: Optional[float],
    fmt: str,
    aspect: str,
    quality: str,
    compression: str,
    crop_x: float,
    crop_y: float,
) -> List[str]:
    """Build a strictly typed, shell-free FFmpeg argument list."""
    if fmt not in ALLOWED_FORMATS:
        raise ValueError(f"Unsupported format: {fmt}")
    if aspect not in ALLOWED_ASPECTS:
        raise ValueError(f"Unsupported aspect ratio: {aspect}")
    if quality not in ALLOWED_QUALITIES:
        raise ValueError(f"Unsupported quality: {quality}")
    if compression not in ALLOWED_COMPRESSION:
        raise ValueError(f"Unsupported compression preset: {compression}")

    cmd: List[str] = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error"]

    # Input-side accurate seek before decoding, with re-encode for frame-accurate trim + A/V sync
    if start_sec is not None and start_sec > 0:
        cmd.extend(["-ss", f"{start_sec:.3f}"])
    cmd.extend(["-i", str(input_path)])
    if end_sec is not None and end_sec > 0:
        start_val = start_sec or 0.0
        duration = end_sec - start_val
        if duration <= 0.1:
            raise ValueError("End time must be greater than start time.")
        cmd.extend(["-t", f"{duration:.3f}"])

    crf_map = {"high": "18", "balanced": "23", "small": "29"}
    crf = crf_map[compression]

    if fmt == "mp3":
        cmd.extend(["-vn", "-c:a", "libmp3lame", "-b:a", "192k", str(output_path)])
    elif fmt == "m4a":
        cmd.extend(["-vn", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(output_path)])
    elif fmt == "webm":
        vf = build_video_filter(aspect, quality, crop_x, crop_y)
        if vf:
            cmd.extend(["-vf", vf])
        cmd.extend(["-c:v", "libvpx-vp9", "-crf", crf, "-b:v", "0", "-c:a", "libopus", "-b:a", "128k", str(output_path)])
    else:  # mp4
        vf = build_video_filter(aspect, quality, crop_x, crop_y)
        if vf:
            cmd.extend(["-vf", vf])
        cmd.extend([
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", crf,
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            "-b:a", "160k",
            "-af", "aresample=async=1",  # Keeps audio strictly synced after trim/re-encode
            "-movflags", "+faststart",
            str(output_path),
        ])
    return cmd


def validate_media_file(
    ffprobe_bin: str,
    ffmpeg_bin: str,
    file_path: Path,
    require_video: bool = True,
    require_audio: bool = True,
    check_ebml: bool = False,
) -> Dict:
    """Validate container, streams, and decodability using ffprobe + ffmpeg."""
    if not file_path.is_file() or file_path.stat().st_size == 0:
        raise ValueError("Media file is missing or empty.")

    if check_ebml:
        with open(file_path, "rb") as fh:
            sig = fh.read(4)
        if sig != b"\x1a\x45\xdf\xa3":
            raise ValueError(
                f"Invalid WebM container: expected EBML signature 1A 45 DF A3, got {sig.hex(' ').upper() or 'EOF'}."
            )

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    probe_cmd = [
        ffprobe_bin,
        "-v", "error",
        "-show_format",
        "-show_streams",
        "-of", "json",
        str(file_path),
    ]
    probe_res = subprocess.run(
        probe_cmd,
        capture_output=True,
        text=True,
        timeout=30,
        creationflags=creation_flags,
        check=False,
    )
    if probe_res.returncode != 0:
        err_msg = (probe_res.stderr or "ffprobe failed to parse media file.").strip()
        raise ValueError(f"ffprobe validation failed: {err_msg[-250:]}")

    try:
        info = json.loads(probe_res.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise ValueError(f"ffprobe returned invalid JSON: {exc}") from exc

    streams = info.get("streams") or []
    fmt_info = info.get("format") or {}
    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    if require_video and not video_stream:
        raise ValueError("Validation failed: no video stream found in recording.")
    if require_audio and not audio_stream:
        raise ValueError("Validation failed: no audio stream found in recording.")

    if video_stream:
        width = int(video_stream.get("width") or 0)
        height = int(video_stream.get("height") or 0)
        if width <= 0 or height <= 0:
            raise ValueError("Validation failed: video stream has invalid dimensions.")

    if audio_stream:
        sample_rate = int(audio_stream.get("sample_rate") or 0)
        channels = int(audio_stream.get("channels") or 0)
        if sample_rate <= 0 or channels <= 0:
            raise ValueError("Validation failed: audio stream has invalid sample rate or channels.")

    # Verify streams are actually decodable
    decode_cmd = [ffmpeg_bin, "-v", "error", "-i", str(file_path)]
    if video_stream:
        decode_cmd.extend(["-map", "0:v:0"])
    if audio_stream:
        decode_cmd.extend(["-map", "0:a:0"])
    decode_cmd.extend(["-f", "null", "-"])

    dec_res = subprocess.run(
        decode_cmd,
        capture_output=True,
        text=True,
        timeout=60,
        creationflags=creation_flags,
        check=False,
    )
    if dec_res.returncode != 0:
        dec_err = (dec_res.stderr or "Stream decode check failed.").strip()
        raise ValueError(f"Media decode verification failed: {dec_err[-250:]}")

    dur_raw = fmt_info.get("duration")
    try:
        duration_sec = round(float(dur_raw), 3) if dur_raw not in (None, "", "N/A") else 0.0
    except (TypeError, ValueError):
        duration_sec = 0.0

    return {
        "duration_sec": duration_sec,
        "width": int(video_stream.get("width") or 0) if video_stream else 0,
        "height": int(video_stream.get("height") or 0) if video_stream else 0,
        "video_codec": (video_stream or {}).get("codec_name", ""),
        "audio_codec": (audio_stream or {}).get("codec_name", ""),
        "format_name": fmt_info.get("format_name", ""),
    }


CROPDETECT_RE = re.compile(r"crop=(\d+):(\d+):(\d+):(\d+)")


def detect_black_bars(
    ffmpeg_bin: str,
    file_path: Path,
    src_w: int,
    src_h: int,
    duration_sec: float,
) -> Optional[str]:
    """Sample multiple frames with FFmpeg cropdetect and take the bounding union to avoid cropping dark scenes."""
    if src_w < 32 or src_h < 32:
        return None

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    sample_points = [0.0]
    if duration_sec > 2.0:
        sample_points = [round(duration_sec * f, 2) for f in (0.1, 0.3, 0.5, 0.7, 0.9)]

    detections: List[tuple[int, int, int, int]] = []
    for ts in sample_points:
        cmd = [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "info",
            "-ss", f"{ts:.2f}",
            "-i", str(file_path),
            "-frames:v", "5",
            "-vf", "cropdetect=limit=24:round=2:reset=0",
            "-an", "-f", "null", "-",
        ]
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=creation_flags,
            check=False,
        )
        for m in CROPDETECT_RE.finditer((res.stderr or "") + "\n" + (res.stdout or "")):
            cw, ch, cx, cy = int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))
            # Ignore degenerate/all-black detections (<40% of frame)
            if cw >= src_w * 0.4 and ch >= src_h * 0.4 and cx >= 0 and cy >= 0 and cx + cw <= src_w and cy + ch <= src_h:
                detections.append((cw, ch, cx, cy))

    if not detections:
        return None

    # Bounding union across all valid detections prevents over-cropping dark scenes
    min_x = min(d[2] for d in detections)
    min_y = min(d[3] for d in detections)
    max_r = max(d[2] + d[0] for d in detections)
    max_b = max(d[3] + d[1] for d in detections)

    union_w = ((max_r - min_x) // 2) * 2
    union_h = ((max_b - min_y) // 2) * 2
    if union_w < 16 or union_h < 16:
        return None

    # Only crop if meaningful black borders (>= 8px) are actually present
    if union_w <= src_w - 8 or union_h <= src_h - 8:
        return f"crop={union_w}:{union_h}:{min_x}:{min_y}"
    return None


def compute_ffmpeg_crop_from_viewport(
    recorded_w: int,
    recorded_h: int,
    crop_meta: Optional[Dict],
) -> Optional[tuple[int, int, int, int]]:
    """Map browser viewport CSS coordinates to actual recorded video pixels (w, h, x, y)."""
    if not crop_meta or recorded_w < 16 or recorded_h < 16:
        return None

    vw = float(crop_meta.get("viewportWidth") or 0)
    vh = float(crop_meta.get("viewportHeight") or 0)
    css_rect = crop_meta.get("cssRect") or {}
    left = float(css_rect.get("left") or 0)
    top = float(css_rect.get("top") or 0)
    width = float(css_rect.get("width") or 0)
    height = float(css_rect.get("height") or 0)

    if vw <= 0 or vh <= 0 or width <= 16 or height <= 16:
        return None

    scale_x = recorded_w / vw
    scale_y = recorded_h / vh

    px = max(0, min(recorded_w - 2, int(round(left * scale_x))))
    py = max(0, min(recorded_h - 2, int(round(top * scale_y))))
    pw = int(round(width * scale_x))
    ph = int(round(height * scale_y))

    # Clamp to recorded frame bounds and force even dimensions for H.264 yuv420p
    pw = max(2, min(recorded_w - px, (pw // 2) * 2))
    ph = max(2, min(recorded_h - py, (ph // 2) * 2))

    if pw < 64 or ph < 64:
        return None
    return (pw, ph, px, py)


def build_crop_mode_filter(
    crop_mode: str,
    black_bar_crop: Optional[str] = None,
    viewport_crop: Optional[tuple[int, int, int, int]] = None,
) -> str:
    """Build FFmpeg video filter preserving content aspect ratio without stretching."""
    filters: List[str] = []
    if viewport_crop and crop_mode != "full_tab":
        vw, vh, vx, vy = viewport_crop
        filters.append(f"crop={vw}:{vh}:{vx}:{vy}")
    if crop_mode == "auto" and black_bar_crop:
        filters.append(black_bar_crop)

    if crop_mode == "16:9":
        filters.append("crop='min(iw,ih*16/9)':'min(ih,iw*9/16)':'(iw-ow)/2':'(ih-oh)/2'")
    elif crop_mode == "9:16":
        filters.append("crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':'(iw-ow)/2':'(ih-oh)/2'")
    elif crop_mode == "1:1":
        filters.append("crop='min(iw,ih)':'min(iw,ih)':'(iw-ow)/2':'(ih-oh)/2'")

    filters.append("scale='trunc(iw/2)*2':'trunc(ih/2)*2'")
    filters.append("setsar=1")
    return ",".join(filters)


@dataclass
class JobState:
    job_id: str
    status: str = "queued"  # queued | processing | done | failed | cancelled
    filename: str = ""
    output_path: Optional[Path] = None
    input_path: Optional[Path] = None
    error: str = ""
    created_at: float = field(default_factory=time.time)
    completed_at: Optional[float] = None
    process: Optional[subprocess.Popen] = None


JOBS: Dict[str, JobState] = {}


def require_auth(x_clipsnap_token: Optional[str] = Header(default=None)):
    if not x_clipsnap_token or not hmac.compare_digest(x_clipsnap_token.strip(), AUTH_TOKEN):
        raise HTTPException(status_code=401, detail="Invalid or missing X-ClipSnap-Token header.")


def _cleanup_job_files(job: JobState):
    for p in (job.input_path, job.output_path):
        if p and p.exists():
            try:
                p.unlink()
            except OSError:
                pass


def cleanup_expired_jobs():
    now = time.time()
    expired = [
        jid for jid, job in JOBS.items()
        if job.status in {"done", "failed", "cancelled"} and (now - (job.completed_at or job.created_at)) > TEMP_FILE_TTL_SECONDS
    ]
    for jid in expired:
        _cleanup_job_files(JOBS.pop(jid))

    # Also remove orphaned temp files older than TTL
    for f in WORKSPACE_DIR.iterdir():
        if f.is_file() and (now - f.stat().st_mtime) > TEMP_FILE_TTL_SECONDS:
            try:
                f.unlink()
            except OSError:
                pass


def _resolve_workspace_file(path: Path) -> Path:
    resolved = path.resolve()
    if WORKSPACE_DIR.resolve() not in resolved.parents:
        raise HTTPException(status_code=400, detail="Invalid file path outside workspace.")
    return resolved


@app.get("/health")
async def health():
    cleanup_expired_jobs()
    bins = detect_ffmpeg_binaries()
    return {
        "status": "ok",
        "service": "clipsnap-backend",
        "version": "1.0.0",
        "port": 8766,
        "ffmpeg_available": bool(bins["ffmpeg"]),
        "ffprobe_available": bool(bins["ffprobe"]),
        "ffmpeg_install_hint": "" if bins["ffmpeg"] else "winget install Gyan.FFmpeg",
        "auth_required": True,
        "active_jobs": sum(1 for j in JOBS.values() if j.status == "processing"),
    }


@app.post("/jobs", dependencies=[Depends(require_auth)])
async def create_job(
    file: UploadFile = File(...),
    start_sec: Optional[float] = Form(default=None),
    end_sec: Optional[float] = Form(default=None),
    output_format: str = Form(default="mp4"),
    aspect: str = Form(default="original"),
    quality: str = Form(default="original"),
    compression: str = Form(default="balanced"),
    crop_x: float = Form(default=0.5),
    crop_y: float = Form(default=0.5),
    filename: str = Form(default="clipsnap-export"),
):
    cleanup_expired_jobs()
    bins = detect_ffmpeg_binaries()
    if not bins["ffmpeg"]:
        raise HTTPException(
            status_code=503,
            detail="Full FFmpeg is not installed or is stripped. Install via: winget install Gyan.FFmpeg",
        )

    fmt = output_format.strip().lower()
    ratio = aspect.strip().lower()
    qual = quality.strip().lower()
    comp = compression.strip().lower()
    if fmt not in ALLOWED_FORMATS or ratio not in ALLOWED_ASPECTS or qual not in ALLOWED_QUALITIES or comp not in ALLOWED_COMPRESSION:
        raise HTTPException(status_code=400, detail="Invalid export format, aspect, quality, or compression option.")

    if start_sec is not None and start_sec < 0:
        raise HTTPException(status_code=400, detail="Start time must be >= 0.")
    if end_sec is not None and start_sec is not None and end_sec <= start_sec:
        raise HTTPException(status_code=400, detail="End time must be greater than start time.")

    job_id = uuid.uuid4().hex
    in_ext = Path(file.filename or "input.webm").suffix.lower()
    if in_ext not in {".mp4", ".webm", ".mkv", ".mov", ".m4a", ".mp3", ".wav"}:
        in_ext = ".webm"

    input_path = _resolve_workspace_file(WORKSPACE_DIR / f"{job_id}_in{in_ext}")
    output_path = _resolve_workspace_file(WORKSPACE_DIR / f"{job_id}_out.{fmt}")
    safe_name = sanitize_filename(filename, fmt)

    # Stream upload to disk with strict size limit
    written = 0
    try:
        with open(input_path, "wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded file exceeds max allowed size.")
                out_f.write(chunk)
    except Exception:
        if input_path.exists():
            input_path.unlink(missing_ok=True)
        raise

    try:
        cmd = build_ffmpeg_command(
            ffmpeg_bin=bins["ffmpeg"],
            input_path=input_path,
            output_path=output_path,
            start_sec=start_sec,
            end_sec=end_sec,
            fmt=fmt,
            aspect=ratio,
            quality=qual,
            compression=comp,
            crop_x=crop_x,
            crop_y=crop_y,
        )
    except ValueError as exc:
        input_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc))

    job = JobState(
        job_id=job_id,
        status="processing",
        filename=safe_name,
        input_path=input_path,
        output_path=output_path,
    )
    JOBS[job_id] = job

    asyncio.create_task(_run_ffmpeg_job(job, cmd, bins, fmt))
    return {"job_id": job_id, "status": job.status, "filename": safe_name}


@app.post("/recordings/export", dependencies=[Depends(require_auth)])
async def export_recording(
    file: UploadFile = File(...),
    mode: str = Form(default="record"),
    crop_mode: str = Form(default="auto"),
    crop_meta: Optional[str] = Form(default=None),
    filename: str = Form(default="clipsnap-recording"),
    output_format: str = Form(default="mp4"),
    replay_seconds: float = Form(default=30.0),
):
    """Validate recorded WebM with ffprobe, map viewport coords to recorded pixels, crop with FFmpeg, and convert to MP4."""
    cleanup_expired_jobs()
    bins = detect_ffmpeg_binaries()
    if not bins["ffmpeg"] or not bins["ffprobe"]:
        raise HTTPException(
            status_code=503,
            detail="Full FFmpeg/FFprobe is not installed. Install via: winget install Gyan.FFmpeg",
        )

    rec_mode = mode.strip().lower()
    if rec_mode not in {"record", "replay"}:
        raise HTTPException(status_code=400, detail="Invalid recording mode.")
    c_mode = crop_mode.strip().lower()
    if c_mode not in ALLOWED_CROP_MODES:
        raise HTTPException(status_code=400, detail=f"Invalid crop mode: {crop_mode}")
    fmt = output_format.strip().lower()
    if fmt != "mp4":
        raise HTTPException(status_code=400, detail="Recording export requires mp4 output format.")

    job_id = uuid.uuid4().hex
    input_path = _resolve_workspace_file(WORKSPACE_DIR / f"{job_id}_rec_in.webm")
    remux_path = _resolve_workspace_file(WORKSPACE_DIR / f"{job_id}_rec_remux.webm")
    output_path = _resolve_workspace_file(WORKSPACE_DIR / f"{job_id}_rec_out.mp4")
    safe_name = sanitize_filename(filename, "mp4")

    written = 0
    try:
        with open(input_path, "wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded recording exceeds max allowed size.")
                out_f.write(chunk)

        # 1. Validate raw WebM container, EBML header, video+audio streams, and decodability
        try:
            in_meta = await asyncio.to_thread(
                validate_media_file,
                bins["ffprobe"],
                bins["ffmpeg"],
                input_path,
                True,
                True,
                True,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))

        creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        source_for_mp4 = input_path
        trim_start: Optional[float] = None
        probe_meta = in_meta

        # 2. Container-aware remuxing for replay buffer so timestamps reset cleanly and last N seconds are kept
        if rec_mode == "replay":
            remux_cmd = [
                bins["ffmpeg"], "-y", "-hide_banner", "-loglevel", "error",
                "-fflags", "+genpts",
                "-i", str(input_path),
                "-c", "copy",
                "-avoid_negative_ts", "make_zero",
                str(remux_path),
            ]
            remux_res = await asyncio.to_thread(
                subprocess.run,
                remux_cmd,
                capture_output=True,
                text=True,
                timeout=60,
                creationflags=creation_flags,
                check=False,
            )
            if remux_res.returncode == 0 and remux_path.exists():
                source_for_mp4 = remux_path
                probe_meta = await asyncio.to_thread(
                    validate_media_file,
                    bins["ffprobe"],
                    bins["ffmpeg"],
                    remux_path,
                    True,
                    True,
                    True,
                )
                dur = probe_meta.get("duration_sec") or 0.0
                if dur > replay_seconds:
                    trim_start = max(0.0, dur - replay_seconds)

        # 3. Map browser viewport coordinates -> recorded video pixels (via ffprobe resolution)
        parsed_meta: Optional[Dict] = None
        if crop_meta:
            try:
                parsed_meta = json.loads(crop_meta)
            except json.JSONDecodeError:
                parsed_meta = None

        rec_w = probe_meta.get("width", 0)
        rec_h = probe_meta.get("height", 0)
        viewport_crop = compute_ffmpeg_crop_from_viewport(rec_w, rec_h, parsed_meta) if c_mode != "full_tab" else None

        # Never silently export full-tab when Auto Video Only is selected and no valid crop was obtained
        needs_manual_crop = False
        if c_mode == "auto" and viewport_crop is None:
            needs_manual_crop = True

        # 4. Automatic black-bar detection across multiple frames (only if not falling back to manual)
        black_bar_crop = None
        if c_mode == "auto" and not needs_manual_crop and viewport_crop is None:
            black_bar_crop = await asyncio.to_thread(
                detect_black_bars,
                bins["ffmpeg"],
                source_for_mp4,
                rec_w,
                rec_h,
                probe_meta.get("duration_sec", 0.0),
            )

        vf_chain = build_crop_mode_filter(c_mode, black_bar_crop, viewport_crop)

        # 5. Convert to standard playable MP4 (H.264, AAC, yuv420p, +faststart)
        mp4_cmd = [bins["ffmpeg"], "-y", "-hide_banner", "-loglevel", "error", "-fflags", "+genpts"]
        if trim_start is not None and trim_start > 0:
            mp4_cmd.extend(["-ss", f"{trim_start:.3f}"])
        mp4_cmd.extend(["-i", str(source_for_mp4)])
        if rec_mode == "replay":
            mp4_cmd.extend(["-t", f"{replay_seconds:.3f}"])
        mp4_cmd.extend([
            "-vf", vf_chain,
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            "-b:a", "192k",
            "-af", "aresample=async=1",
            "-movflags", "+faststart",
            str(output_path),
        ])

        conv_res = await asyncio.to_thread(
            subprocess.run,
            mp4_cmd,
            capture_output=True,
            text=True,
            timeout=180,
            creationflags=creation_flags,
            check=False,
        )
        if conv_res.returncode != 0 or not output_path.exists():
            err_msg = (conv_res.stderr or "MP4 conversion failed.").strip()
            raise HTTPException(status_code=422, detail=f"MP4 conversion failed: {err_msg[-250:]}")

        # 5. Validate final MP4 output with ffprobe + decode check
        try:
            out_meta = await asyncio.to_thread(
                validate_media_file,
                bins["ffprobe"],
                bins["ffmpeg"],
                output_path,
                True,
                True,
                False,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=f"Converted MP4 validation failed: {exc}")

        job = JobState(
            job_id=job_id,
            status="done",
            filename=safe_name,
            output_path=output_path,
            completed_at=time.time(),
        )
        JOBS[job_id] = job
        crop_desc = (
            f"crop={viewport_crop[0]}:{viewport_crop[1]}:{viewport_crop[2]}:{viewport_crop[3]}"
            if viewport_crop
            else (black_bar_crop or c_mode)
        )
        return {
            "ok": True,
            "job_id": job_id,
            "filename": safe_name,
            "download_url": f"/jobs/{job_id}/download",
            "original_width": rec_w,
            "original_height": rec_h,
            "crop_applied": crop_desc,
            "needs_manual_crop": needs_manual_crop,
            **out_meta,
        }
    except HTTPException:
        if output_path.exists():
            output_path.unlink(missing_ok=True)
        raise
    finally:
        for tmp in (input_path, remux_path):
            if tmp.exists():
                tmp.unlink(missing_ok=True)


@app.post("/recordings/crop", dependencies=[Depends(require_auth)])
async def manual_crop_recording(
    job_id: str = Form(...),
    crop_x: float = Form(...),
    crop_y: float = Form(...),
    crop_w: float = Form(...),
    crop_h: float = Form(...),
    filename: str = Form(default="clipsnap-cropped"),
):
    """Apply user-selected manual crop rectangle (normalized [0..1]) to an existing recorded job."""
    cleanup_expired_jobs()
    bins = detect_ffmpeg_binaries()
    if not bins["ffmpeg"] or not bins["ffprobe"]:
        raise HTTPException(status_code=503, detail="Full FFmpeg/FFprobe is not installed.")

    src_job = JOBS.get(job_id)
    if not src_job or src_job.status != "done" or not src_job.output_path or not src_job.output_path.exists():
        raise HTTPException(status_code=404, detail="Source recording job not found or expired.")

    meta = await asyncio.to_thread(
        validate_media_file, bins["ffprobe"], bins["ffmpeg"], src_job.output_path, True, True, False
    )
    src_w = meta["width"]
    src_h = meta["height"]

    nx = max(0.0, min(0.95, float(crop_x)))
    ny = max(0.0, min(0.95, float(crop_y)))
    nw = max(0.05, min(1.0 - nx, float(crop_w)))
    nh = max(0.05, min(1.0 - ny, float(crop_h)))

    px = max(0, min(src_w - 2, int(round(src_w * nx))))
    py = max(0, min(src_h - 2, int(round(src_h * ny))))
    pw = max(2, min(src_w - px, (int(round(src_w * nw)) // 2) * 2))
    ph = max(2, min(src_h - py, (int(round(src_h * nh)) // 2) * 2))

    new_job_id = uuid.uuid4().hex
    out_path = _resolve_workspace_file(WORKSPACE_DIR / f"{new_job_id}_manual_crop.mp4")
    safe_name = sanitize_filename(filename, "mp4")

    cmd = [
        bins["ffmpeg"], "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(src_job.output_path),
        "-vf", f"crop={pw}:{ph}:{px}:{py},scale='trunc(iw/2)*2':'trunc(ih/2)*2',setsar=1",
        "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k", "-af", "aresample=async=1", "-movflags", "+faststart",
        str(out_path),
    ]
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    res = await asyncio.to_thread(
        subprocess.run, cmd, capture_output=True, text=True, timeout=180, creationflags=creation_flags, check=False
    )
    if res.returncode != 0 or not out_path.exists():
        out_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=f"Manual crop failed: {(res.stderr or '')[-250:]}")

    out_meta = await asyncio.to_thread(
        validate_media_file, bins["ffprobe"], bins["ffmpeg"], out_path, True, True, False
    )
    new_job = JobState(
        job_id=new_job_id,
        status="done",
        filename=safe_name,
        output_path=out_path,
        completed_at=time.time(),
    )
    JOBS[new_job_id] = new_job
    return {
        "ok": True,
        "job_id": new_job_id,
        "filename": safe_name,
        "download_url": f"/jobs/{new_job_id}/download",
        **out_meta,
    }


async def _run_ffmpeg_job(job: JobState, cmd: List[str], bins: Optional[Dict[str, Optional[str]]] = None, fmt: str = "mp4"):
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=creation_flags,
        )
        job.process = proc
        _, stderr = await asyncio.to_thread(proc.communicate)
        if job.status == "cancelled":
            return
        if proc.returncode == 0 and job.output_path and job.output_path.exists():
            if bins and bins.get("ffprobe") and bins.get("ffmpeg"):
                req_video = fmt not in {"mp3", "m4a"}
                req_audio = fmt in {"mp3", "m4a"}
                await asyncio.to_thread(
                    validate_media_file,
                    bins["ffprobe"],
                    bins["ffmpeg"],
                    job.output_path,
                    req_video,
                    req_audio,
                    fmt == "webm",
                )
            job.status = "done"
        else:
            job.status = "failed"
            job.error = (stderr.decode("utf-8", errors="ignore") or "FFmpeg processing failed.")[-300:]
    except Exception as exc:
        if job.status != "cancelled":
            job.status = "failed"
            job.error = str(exc)[:300]
    finally:
        job.process = None
        job.completed_at = time.time()
        # Clean up input immediately once processing finishes
        if job.input_path and job.input_path.exists():
            try:
                job.input_path.unlink()
            except OSError:
                pass


@app.get("/jobs/{job_id}", dependencies=[Depends(require_auth)])
async def get_job(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    size = job.output_path.stat().st_size if job.status == "done" and job.output_path and job.output_path.exists() else 0
    return {
        "job_id": job.job_id,
        "status": job.status,
        "filename": job.filename,
        "size_bytes": size,
        "error": job.error,
    }


@app.post("/jobs/{job_id}/cancel", dependencies=[Depends(require_auth)])
async def cancel_job(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    job.status = "cancelled"
    job.completed_at = time.time()
    if job.process and job.process.poll() is None:
        try:
            job.process.terminate()
        except OSError:
            pass
    _cleanup_job_files(job)
    return {"job_id": job.job_id, "status": "cancelled"}


@app.get("/jobs/{job_id}/download", dependencies=[Depends(require_auth)])
async def download_job(job_id: str):
    job = JOBS.get(job_id)
    if not job or job.status != "done" or not job.output_path or not job.output_path.exists():
        raise HTTPException(status_code=404, detail="Completed output file not available.")
    return FileResponse(
        path=str(job.output_path),
        filename=job.filename,
        media_type="application/octet-stream",
    )


@app.delete("/jobs/{job_id}", dependencies=[Depends(require_auth)])
async def delete_job(job_id: str):
    job = JOBS.pop(job_id, None)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    _cleanup_job_files(job)
    return {"deleted": True}
