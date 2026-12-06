"""Minimal Garmin FIT reader for trackpoints (record messages).

Python 3, standard library only. Returns rows in the same
[lat, lng, ele, ts, spd_kmh] shape as build_data.py's parse_gpx so FIT
files can be used as drop-in alternatives to GPX inputs.

Supported: FIT protocol 1.x/2.x basics — both endiannesses, normal and
compressed-timestamp record headers, developer-field skipping, enhanced
speed/altitude variants. Not verified: file CRC. Field arrays take the
first value only.
"""
import struct

FIT_EPOCH = 631065600          # seconds between 1970-01-01 and 1989-12-31 UTC
SEMICIRCLE = 180.0 / (1 << 31)
MESG_RECORD = 20

BASE_TYPES = {
    0: ("B", 1),       # enum
    1: ("b", 1),       # sint8
    2: ("B", 1),       # uint8
    0x83: ("<h", 2),   # sint16
    0x84: ("<H", 2),   # uint16
    0x85: ("<i", 4),   # sint32
    0x86: ("<I", 4),   # uint32
    7: (None, 1),      # string
    0x88: ("<f", 4),   # float32
    0x89: ("<d", 8),   # float64
    0x0A: ("B", 1),    # uint8z
    0x8B: ("<H", 2),   # uint16z
    0x8C: ("<I", 4),   # uint32z
    0x8E: ("<h", 2),   # sint16z
    0x8F: ("<i", 4),   # sint32z
}


def _field_value(raw, base_type):
    fmt, size = BASE_TYPES.get(base_type, ("B", 1))
    if fmt is None:
        return raw.rstrip(b"\x00").decode("utf-8", "replace")
    if len(raw) > size and len(raw) % size == 0:
        raw = raw[:size]  # array of values: take the first
    (v,) = struct.unpack(fmt, raw)
    return v


def _field_size(base_type):
    return BASE_TYPES.get(base_type, ("B", 1))[1]


def parse_fit(path):
    """Return trackpoint rows [lat, lng, ele, ts, spd_kmh] from a FIT file."""
    data = open(path, "rb").read()
    if data[8:12] != b".FIT":
        raise ValueError(f"{path}: not a FIT file")
    pos = data[0] if data[0] >= 12 else 14
    end = len(data)

    local_defs = {}  # local type -> (global message number, field list)
    last_ts = None
    records = []

    while pos < end:
        h = data[pos]
        pos += 1

        if h & 0x80:  # compressed-timestamp data message
            lt = (h >> 5) & 0x03
            off = h & 0x1F
            gnum, fields = local_defs.get(lt, (None, []))
            rec, pos = _read_data(data, pos, fields)
            if last_ts is not None:
                ts = (last_ts & ~0x1F) + off
                if ts <= last_ts:
                    ts += 0x20
                rec[253] = ts
                last_ts = ts
                if gnum == MESG_RECORD:
                    pt = _trackpoint(rec)
                    if pt:
                        records.append(pt)
            continue

        lt = h & 0x0F
        if h & 0x40:  # definition message
            arch = data[pos + 1]
            gnum = struct.unpack("<H" if arch == 0 else ">H", data[pos + 2:pos + 4])[0]
            nf = data[pos + 4]
            fields = []
            fp = pos + 5
            for _ in range(nf):
                fields.append((data[fp], data[fp + 1], data[fp + 2]))
                fp += 3
            if h & 0x20:  # developer fields: count byte + 3 bytes each, skipped
                fp += 1 + 3 * data[fp]
            local_defs[lt] = (gnum, fields)
            pos = fp
            continue

        gnum, fields = local_defs.get(lt, (None, []))
        rec, pos = _read_data(data, pos, fields)
        last_ts = rec.get(253, last_ts)
        if gnum == MESG_RECORD:
            pt = _trackpoint(rec)
            if pt:
                records.append(pt)

    return records


def _read_data(data, pos, fields):
    rec = {}
    for num, size, base in fields:
        raw = data[pos:pos + size]
        pos += size
        if len(raw) < _field_size(base):
            break  # truncated message: ignore the rest
        rec[num] = _field_value(raw, base)
    return rec, pos


def _trackpoint(rec):
    """Normalise a record message to [lat, lng, ele, ts, spd_kmh]."""
    if 0 not in rec or 1 not in rec:
        return None  # no position in this record
    lat, lng = rec[0] * SEMICIRCLE, rec[1] * SEMICIRCLE
    if abs(lat) > 90 or abs(lng) > 180:
        return None
    ts = rec.get(253)
    ts = ts + FIT_EPOCH if ts is not None else None
    ele = rec.get(2, rec.get(3))  # enhanced_altitude, else altitude
    if ele is not None:
        ele = round(ele / 5.0 - 500, 1)
    spd = rec.get(73, rec.get(6))  # enhanced_speed, else speed
    if spd is not None:
        spd = round(spd / 1000.0 * 3.6, 1)
    return [round(lat, 6), round(lng, 6), ele, ts, spd]
