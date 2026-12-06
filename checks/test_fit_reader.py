#!/usr/bin/env python3
"""Unit tests for fit_reader.py — stdlib unittest, self-contained.

Builds minimal synthetic FIT files (FileId + record messages) exercising
the protocol edge cases: trailing CRC, enhanced vs standard fields,
developer fields, big-endian records, invalid-value sentinels and
compressed-timestamp rollover.

Run: python3 checks/test_fit_reader.py
"""
import struct
import sys
import unittest
from pathlib import Path
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import fit_reader

FIT_EPOCH = fit_reader.FIT_EPOCH
SEM = (1 << 31) / 180.0


def field_def(num, size, base):
    return bytes([num, size, base])


def definition(lt, gnum, fields, arch=0, dev_sizes=None):
    h = 0x40 | (0x20 if dev_sizes is not None else 0) | lt
    b = bytes([h, 0, arch]) + struct.pack(">H" if arch else "<H", gnum) + bytes([len(fields)])
    for num, size, base in fields:
        b += field_def(num, size, base)
    if dev_sizes is not None:
        b += bytes([len(dev_sizes)])
        for i, size in enumerate(dev_sizes):
            b += bytes([100 + i, size, 0])  # num, size, dev data index
    return b


def data(lt, payload, compressed_off=None):
    if compressed_off is None:
        return bytes([lt]) + payload
    return bytes([0x80 | (lt << 5) | compressed_off]) + payload


def fit_file(*messages, first_crc_byte=0x00):
    body = b"".join(messages)
    # trailing file CRC whose first byte triggers the (0x40 | ...) parse bug
    crc = bytes([first_crc_byte, first_crc_byte | 0x41])
    return (
        bytes([14, 32]) + struct.pack("<H", 2120)
        + struct.pack("<I", len(body)) + b".FIT" + struct.pack("<H", 0)
        + body + crc
    )


def file_id(lt=0):
    return (
        definition(lt, 0, [(0, 1, 0), (1, 4, 0x86), (2, 2, 0x84), (3, 2, 0x84)])
        + data(lt, bytes([4]) + struct.pack("<IHH", 100, 1, 42))
    )


def record_msg(lt, ts, lat, lng, ele=None, spd=None, arch=0):
    e = ">" if arch else "<"
    fields = [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85)]
    payload = struct.pack(e + "Iii", ts, int(lat * SEM), int(lng * SEM))
    if ele is not None:
        fields.append((78, 4, 0x86))  # enhanced_altitude (uint32, scale 5)
        payload += struct.pack(e + "I", int((ele + 500) * 5))
    if spd is not None:
        fields.append((73, 4, 0x86))  # enhanced_speed (uint32, m/s * 1000)
        payload += struct.pack(e + "I", int(spd * 1000))
    return definition(lt, 20, fields, arch=arch), data(lt, payload)


def write_and_parse(tmp, raw, name="t.fit"):
    p = Path(tmp) / name
    p.write_bytes(raw)
    return fit_reader.parse_fit(p)


class FitReaderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def test_basic_decode_and_trailing_crc(self):
        # CRC first byte 0x45 looks like a definition header (0x40|0x05):
        # must be excluded from the record stream, not crash the parser
        raw = fit_file(
            file_id(),
            *record_msg(1, 1000, 52.2, 17.1, ele=50.0, spd=9.5),
            first_crc_byte=0x45,
        )
        pts = write_and_parse(self.tmp, raw)
        self.assertEqual(len(pts), 1)
        lat, lng, ele, ts, spd = pts[0]
        self.assertEqual((lat, lng), (52.2, 17.1))
        self.assertEqual(ele, 50.0)
        self.assertEqual(ts, FIT_EPOCH + 1000)
        self.assertEqual(spd, 34.2)

    def test_enhanced_altitude_beats_altitude_and_ignores_heart_rate(self):
        # field 78 (enhanced_altitude) present alongside heart_rate (field 3):
        # elevation must come from 78; a missing 78 must NOT fall back to HR
        fields = [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85), (3, 1, 2), (78, 4, 0x86)]
        rec = struct.pack("<Iii", 1000, int(52.2 * SEM), int(17.1 * SEM))
        rec += bytes([150]) + struct.pack("<I", int((1234.6 + 500) * 5))
        raw = fit_file(file_id(), definition(1, 20, fields), data(1, rec))
        pts = write_and_parse(self.tmp, raw)
        self.assertEqual(pts[0][2], 1234.6)

        # only heart_rate set (no 78, no 2): elevation must be None
        fields = [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85), (3, 1, 2)]
        rec = struct.pack("<Iii", 1000, int(52.2 * SEM), int(17.1 * SEM)) + bytes([150])
        raw = fit_file(file_id(), definition(1, 20, fields), data(1, rec))
        pts = write_and_parse(self.tmp, raw)
        self.assertIsNone(pts[0][2])

    def test_standard_altitude_fallback(self):
        # no enhanced_altitude: fall back to field 2 (altitude, uint16)
        fields = [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85), (2, 2, 0x84)]
        rec = struct.pack("<Iii", 1000, int(52.2 * SEM), int(17.1 * SEM))
        rec += struct.pack("<H", int((60 + 500) * 5))
        raw = fit_file(file_id(), definition(1, 20, fields), data(1, rec))
        pts = write_and_parse(self.tmp, raw)
        self.assertEqual(pts[0][2], 60.0)

    def test_developer_fields_stay_in_sync(self):
        # FIT 2.0: dev fields add bytes to every data message of that local
        # type; the parser must skip them and keep decoding later records
        def_fields = [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85)]
        d1 = definition(1, 20, def_fields, dev_sizes=[2])
        rec1 = struct.pack("<Iii", 1000, int(52.2 * SEM), int(17.1 * SEM)) + b"\xde\xad"
        rec2 = struct.pack("<Iii", 1005, int(52.2001 * SEM), int(17.1001 * SEM)) + b"\xbe\xef"
        raw = fit_file(file_id(), d1, data(1, rec1), data(1, rec2))
        pts = write_and_parse(self.tmp, raw)
        self.assertEqual(len(pts), 2)
        self.assertEqual((pts[1][0], pts[1][3]), (52.2001, FIT_EPOCH + 1005))

    def test_big_endian_records(self):
        defn, msg = record_msg(1, 1000, 52.2, 17.1, ele=50.0, spd=9.5, arch=1)
        raw = fit_file(file_id(), defn, msg)
        pts = write_and_parse(self.tmp, raw)
        self.assertEqual(len(pts), 1)
        self.assertEqual((pts[0][0], pts[0][1], pts[0][2], pts[0][4]), (52.2, 17.1, 50.0, 34.2))

    def test_sentinel_values_become_none_or_skipped(self):
        # invalid lng (sint32 sentinel) -> row skipped; invalid alt/speed
        # sentinels -> None, not garbage; invalid ts must not poison
        # subsequent compressed-timestamp records
        d = definition(1, 20, [(0, 4, 0x85), (1, 4, 0x85),
                               (78, 4, 0x86), (73, 4, 0x86)])
        d_full = definition(2, 20, [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85),
                                    (78, 4, 0x86), (73, 4, 0x86)])
        bad_lng = (struct.pack("<Iii", 0xFFFFFFFF, int(52.2 * SEM), 0x7FFFFFFF)
                   + struct.pack("<II", 0xFFFFFFFF, 0xFFFFFFFF))
        bad_rest = struct.pack("<Iii", 1005, int(52.2 * SEM), int(17.1 * SEM))
        bad_rest += struct.pack("<II", 0xFFFFFFFF, 0xFFFFFFFF)
        # no timestamp field in the compressed message (offset 5 s later)
        comp = (struct.pack("<ii", int(52.2002 * SEM), int(17.1002 * SEM))
                + struct.pack("<I", int((61 + 500) * 5))
                + struct.pack("<I", int(8.0 * 1000)))
        raw = fit_file(file_id(), d_full, data(2, bad_lng), data(2, bad_rest),
                       d, data(1, comp, compressed_off=18))
        pts = write_and_parse(self.tmp, raw)
        self.assertEqual(len(pts), 2)  # row with invalid lng skipped
        self.assertEqual(pts[0][2], None)      # invalid alt sentinel
        self.assertEqual(pts[0][4], None)      # invalid speed sentinel
        self.assertEqual(pts[0][3], FIT_EPOCH + 1005)
        # compressed-timestamp expansion is relative to the last VALID ts
        self.assertEqual(pts[1][3], FIT_EPOCH + 1010)
        self.assertEqual((pts[1][0], pts[1][2], pts[1][4]),
                         (52.2002, 61.0, 28.8))

    def test_compressed_timestamp_same_second_no_rollover(self):
        # two data messages one second apart: the second uses a compressed
        # header whose offset equals the previous second (no +32 rollover)
        fields = [(0, 4, 0x85), (1, 4, 0x85)]  # no ts field: header carries it
        d = definition(2, 20, fields)
        t = 1020
        r1 = struct.pack("<ii", int(52.2 * SEM), int(17.1 * SEM))
        r2 = struct.pack("<ii", int(52.2001 * SEM), int(17.1001 * SEM))
        # seed last_ts via a normal record on local type 1
        seed_def, seed = record_msg(1, t, 52.2, 17.1)
        raw = fit_file(file_id(), seed_def, seed,
                       d, data(2, r1, compressed_off=t & 0x1F),
                       d, data(2, r2, compressed_off=(t + 1) & 0x1F))
        pts = write_and_parse(self.tmp, raw)
        self.assertEqual([p[3] for p in pts],
                         [FIT_EPOCH + t, FIT_EPOCH + t, FIT_EPOCH + t + 1])

    def test_not_a_fit_file(self):
        p = Path(self.tmp) / "bad.fit"
        p.write_bytes(b"garbagegarbagegarbage")
        with self.assertRaises(ValueError):
            fit_reader.parse_fit(p)


if __name__ == "__main__":
    unittest.main()
