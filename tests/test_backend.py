import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
import main as backend  # noqa: E402


def test_ffmpeg_command_builder():
    cmd_mp4 = backend.build_ffmpeg_command(
        ffmpeg_bin="ffmpeg",
        input_path=Path("in.webm"),
        output_path=Path("out.mp4"),
        start_sec=10.0,
        end_sec=25.0,
        fmt="mp4",
        aspect="9:16",
        quality="720p",
        compression="balanced",
        crop_x=0.5,
        crop_y=0.5,
    )
    assert "-ss" in cmd_mp4 and "10.000" in cmd_mp4
    assert "-t" in cmd_mp4 and "15.000" in cmd_mp4
    assert "libx264" in cmd_mp4 and "aresample=async=1" in cmd_mp4
    assert any("9/16" in part for part in cmd_mp4)

    cmd_mp3 = backend.build_ffmpeg_command(
        ffmpeg_bin="ffmpeg",
        input_path=Path("in.webm"),
        output_path=Path("out.mp3"),
        start_sec=0,
        end_sec=12,
        fmt="mp3",
        aspect="original",
        quality="original",
        compression="balanced",
        crop_x=0.5,
        crop_y=0.5,
    )
    assert "-vn" in cmd_mp3 and "libmp3lame" in cmd_mp3

    cmd_sq = backend.build_ffmpeg_command(
        ffmpeg_bin="ffmpeg",
        input_path=Path("in.webm"),
        output_path=Path("out.mp4"),
        start_sec=None,
        end_sec=None,
        fmt="mp4",
        aspect="1:1",
        quality="original",
        compression="small",
        crop_x=0.2,
        crop_y=0.5,
    )
    assert any("min(iw,ih)" in part for part in cmd_sq)
    assert "29" in cmd_sq  # small CRF


def test_sanitization_and_workspace_guard():
    assert backend.sanitize_filename("../../bad:file?", "mp4").endswith(".mp4")
    assert ".." not in backend.sanitize_filename("../../bad", "mp4")

    # Reject path outside workspace
    try:
        backend._resolve_workspace_file(Path(r"C:\Windows\System32\cmd.exe"))
        raise AssertionError("Should have rejected outside path")
    except backend.HTTPException as exc:
        assert exc.status_code == 400


def test_invalid_duration_rejected():
    try:
        backend.build_ffmpeg_command("ffmpeg", Path("a.webm"), Path("b.mp4"), 20, 10, "mp4", "original", "original", "balanced", 0.5, 0.5)
        raise AssertionError("Should reject end <= start")
    except ValueError:
        pass


def test_validate_media_file_rejects_corrupt_header():
    import tempfile
    bins = backend.detect_ffmpeg_binaries()
    assert bins["ffmpeg"] and bins["ffprobe"], "FFmpeg/FFprobe must be available for validation tests"
    with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as tf:
        tf.write(b"opus;base64,GkXfo59ChoEB")
        tmp_path = Path(tf.name)
    try:
        try:
            backend.validate_media_file(bins["ffprobe"], bins["ffmpeg"], tmp_path, True, True, True)
            raise AssertionError("Should have rejected non-EBML WebM")
        except ValueError as exc:
            assert "EBML" in str(exc)
    finally:
        tmp_path.unlink(missing_ok=True)


def test_crop_mode_filter_builder():
    f_auto = backend.build_crop_mode_filter("auto", "crop=1920:800:0:140")
    assert "crop=1920:800:0:140" in f_auto and "setsar=1" in f_auto

    f_vp = backend.build_crop_mode_filter("auto", None, (1312, 738, 24, 82))
    assert f_vp.startswith("crop=1312:738:24:82,")

    f_916 = backend.build_crop_mode_filter("9:16", None)
    assert "ih*9/16" in f_916 and "setsar=1" in f_916

    f_11 = backend.build_crop_mode_filter("1:1", None)
    assert "min(iw,ih)" in f_11


def test_viewport_to_recorded_pixel_scaling():
    # 1:1 scale
    meta_1x = {
        "viewportWidth": 1916,
        "viewportHeight": 912,
        "cssRect": {"left": 24, "top": 82, "width": 1312, "height": 738},
    }
    assert backend.compute_ffmpeg_crop_from_viewport(1916, 912, meta_1x) == (1312, 738, 24, 82)

    # 1.5x HiDPI / zoom scaling (recorded 2874x1368 from 1916x912 CSS viewport)
    crop_hi = backend.compute_ffmpeg_crop_from_viewport(2874, 1368, meta_1x)
    assert crop_hi == (1968, 1106, 36, 123)
    assert crop_hi[0] % 2 == 0 and crop_hi[1] % 2 == 0

    # Small viewport clamped safely within bounds
    meta_clamp = {
        "viewportWidth": 1280,
        "viewportHeight": 720,
        "cssRect": {"left": 100, "top": 80, "width": 1200, "height": 680},
    }
    w, h, x, y = backend.compute_ffmpeg_crop_from_viewport(1280, 720, meta_clamp)
    assert x + w <= 1280 and y + h <= 720 and w % 2 == 0 and h % 2 == 0

    # Missing/invalid metadata returns None (never silently exports full tab)
    assert backend.compute_ffmpeg_crop_from_viewport(1920, 1080, None) is None
    assert backend.compute_ffmpeg_crop_from_viewport(1920, 1080, {"viewportWidth": 0}) is None


if __name__ == "__main__":
    test_ffmpeg_command_builder()
    test_sanitization_and_workspace_guard()
    test_invalid_duration_rejected()
    test_validate_media_file_rejects_corrupt_header()
    test_crop_mode_filter_builder()
    test_viewport_to_recorded_pixel_scaling()
    print("ClipSnap backend unit checks: PASS")
