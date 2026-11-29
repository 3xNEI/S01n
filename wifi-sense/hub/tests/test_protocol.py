import numpy as np
import pytest

from wifisense.protocol import (
    LINKS_PER_PKT,
    BootInfo,
    LinkReport,
    ProtocolError,
    Report,
    crc16,
    format_line,
    parse_line,
    split_report,
)


def make_link(tx, motion=0.0123, cv=0.0456):
    return LinkReport(
        tx=tx,
        n_frames=25,
        rssi=-61,
        rssi_sd=1.3,
        motion=motion,
        cv=cv,
        profile=np.linspace(0.5, 1.5, 26),
    )


def test_crc_matches_firmware_vector():
    # Same check value as the firmware's host test (CRC-16/CCITT-FALSE).
    assert crc16(b"123456789") == 0x29B1


def test_report_round_trip():
    report = Report(
        src=0xA4F2,
        seq=7,
        boot=200,
        window_ms=500,
        uptime_ms=123456,
        n_peers=3,
        links=[make_link(0x1A01), make_link(0x1A02, motion=None)],
        ttl=1,
    )
    parsed = parse_line(format_line(report.to_bytes()))
    assert isinstance(parsed, Report)
    assert (parsed.src, parsed.seq, parsed.boot, parsed.window_ms, parsed.uptime_ms, parsed.n_peers) == (
        0xA4F2,
        7,
        200,
        500,
        123456,
        3,
    )
    first, second = parsed.links
    assert first.tx == 0x1A01 and first.rssi == -61 and first.n_frames == 25
    assert first.motion == pytest.approx(0.0123, abs=1e-5)
    assert first.cv == pytest.approx(0.0456, abs=1e-4)
    assert first.rssi_sd == pytest.approx(1.3)
    np.testing.assert_allclose(first.profile, np.linspace(0.5, 1.5, 26), atol=1 / 64)
    assert second.motion is None


def test_corrupt_lines_are_rejected():
    line = format_line(
        Report(src=1, seq=1, boot=1, window_ms=500, uptime_ms=1, n_peers=1, links=[make_link(2)]).to_bytes()
    )
    flipped = line[:20] + ("0" if line[20] != "0" else "1") + line[21:]
    with pytest.raises(ProtocolError, match="CRC"):
        parse_line(flipped)
    with pytest.raises(ProtocolError):
        parse_line("WS1 zz")
    with pytest.raises(ProtocolError):
        parse_line(line[:-10])


def test_other_console_output_is_ignored():
    assert parse_line("I (523) wifi:mode : sta (24:0a:c4:00:00:01)") is None
    assert parse_line("") is None
    assert parse_line("ets Jun  8 2016 00:22:57") is None


def test_boot_line():
    info = parse_line("WSB id=a4f2 fw=1.0 proto=1 ch=6 ping_hz=50 report_ms=500 hops=1 target=esp32")
    assert isinstance(info, BootInfo)
    assert info.node_id == 0xA4F2
    assert info.fields["target"] == "esp32"
    assert info.proto == 1


def test_wrong_protocol_version_is_reported():
    packet = bytearray(Report(src=1, seq=1, boot=1, window_ms=500, uptime_ms=1, n_peers=0).to_bytes())
    packet[1] = 99
    with pytest.raises(ProtocolError, match="protocol version"):
        parse_line(format_line(bytes(packet)))


def test_split_report_matches_firmware_packet_limit():
    report = Report(
        src=1, seq=10, boot=1, window_ms=500, uptime_ms=1, n_peers=15, links=[make_link(i + 2) for i in range(15)]
    )
    parts = split_report(report)
    assert [len(p.links) for p in parts] == [6, 6, 3]
    assert LINKS_PER_PKT == 6
    assert all(len(p.to_bytes()) <= 250 for p in parts)
    assert [p.seq for p in parts] == [10, 11, 12]
