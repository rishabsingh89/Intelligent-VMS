"""Exercise real codec binaries, not mocked extension/decoder-name checks."""

from services.recording_engine.codec_check import check_codecs


def test_supported_codec_pipeline():
    report = check_codecs()
    assert report["passed"]
    assert {case["fixture"] for case in report["cases"]} == {
        "h264", "hevc", "hevc10", "prores422", "prores4444", "rawvideo",
    }
