"""Minimal Garmin FIT reader for trackpoints (record messages).

Python 3, standard library only. Returns rows in the same
[lat, lng, ele, ts, spd_kmh] shape as build_data.py's parse_gpx so FIT
files can be used as drop-in alternatives to GPX inputs.

Supported: FIT protocol 1.x/2.x basics — both endiannesses, normal and
compressed-timestamp record headers, developer fields (data bytes are
skipped via their definition sizes), invalid-value sentinels, enhanced
speed/altitude variants. Not verified: file CRC. Field arrays take the
first value only.
"""
import struct

FIT_EPOCH = 631065600          # seconds between 1970-01-01 and 1989-12-31 UTC
SEMICIRCLE = 180.0 / (1 << 31)
MESG_RECORD = 20

# base type -> (struct format for ONE value without endian prefix, size)
BASE_TYPES = {
    0: ("B", 1),       # enum
    1: ("b", 1),       # sint8
    2: ("B", 1),       # uint8
    0x83: ("h", 2),    # sint16
    0x84: ("H", 2),    # uint16
    0x85: ("i", 4),    # sint32
    0x86: ("I", 4),    # uint32
    7: (None, 1),      # string
    0x88: ("f", 4),    # float32
    0x89: ("d", 8),    # float64
    0x0A: ("B", 1),    # uint8z
    0x8B: ("H", 2),    # uint16z
    0x8C: ("I", 4),    # uint32z
    0x0D: ("B", 1),    # byte
    0x8E: ("q", 8),    # sint64
    0x8F: ("Q", 8),    # uint64
    0x90: ("Q", 8),    # uint64z
}

# invalid-value sentinels per base type ("z" types use 0)
SENTINELS = {
    0: 0xFF, 1: 0x7F, 2: 0xFF,
    0x83: 0x7FFF, 0x84: 0xFFFF, 0x85: 0x7FFFFFFF, 0x86: 0xFFFFFFFF,
    0x88: None, 0x89: None,  # float32/float64: invalid == NaN, caught below
    0x0A: 0x00, 0x8B: 0x0000, 0x8C: 0x00000000, 0x0D: 0xFF,
    0x8E: 0x7FFFFFFFFFFFFFFF, 0x8F: 0xFFFFFFFFFFFFFFFF, 0x90: 0x0000000000000000,
}


def _field_value(raw, base_type, endian):
    fmt, size = BASE_TYPES.get(base_type, ("B", 1))
    if fmt is None:
        return raw.rstrip(b"\x00").decode("utf-8", "replace")
    if len(raw) < size:
        return None  # truncated field
    if len(raw) > size:
        if len(raw) % size != 0:
            return None  # malformed field
        raw = raw[:size]  # array of values: take the first
    (v,) = struct.unpack(endian + fmt, raw)
    sentinel = SENTINELS.get(base_type)
    if sentinel is not None and v == sentinel:
        return None
    if base_type == 0x89 and v != v:  # float64 NaN
        return None
    if base_type == 0x88 and v != v:  # float32 NaN
        return None
    return v


def _field_size(base_type):
    return BASE_TYPES.get(base_type, ("B", 1))[1]


def parse_fit(path):
    """Return trackpoint rows [lat, lng, ele, ts, spd_kmh] from a FIT file."""
    with open(path, "rb") as fh:
        data = fh.read()
    if len(data) < 12 or data[8:12] != b".FIT":
        raise ValueError(f"{path}: not a FIT file")
    pos = data[0] if data[0] >= 12 else 14
    # records end before the trailing 2-byte file CRC
    end = min(len(data) - 2, pos + struct.unpack("<I", data[4:8])[0])

    # local type -> (global message number, field list, dev field bytes,
    #                endian prefix)
    local_defs = {}
    last_ts = None
    records = []

    while pos < end:
        h = data[pos]
        pos += 1

        if h & 0x80:  # compressed-timestamp data message
            lt = (h >> 5) & 0x03
            off = h & 0x1F
            gnum, fields, dev_bytes, _e = local_defs.get(lt, (None, [], 0, "<"))
            rec, pos = _read_data(data, pos, fields, dev_bytes, _e)
            if last_ts is not None:
                ts = (last_ts & ~0x1F) + off
                if ts < last_ts:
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
            endian = ">" if data[pos + 1] else "<"
            gnum = struct.unpack(endian + "H", data[pos + 2:pos + 4])[0]
            nf = data[pos + 4]
            fields = []
            dev_bytes = 0
            fp = pos + 5
            for _ in range(nf):
                fields.append((data[fp], data[fp + 1], data[fp + 2]))
                fp += 3
            if h & 0x20:  # developer fields: count byte + 3-byte descriptors
                nd = data[fp]
                fp += 1
                for _ in range(nd):
                    dev_bytes += data[fp + 1]  # dev field data size
                    fp += 3
            local_defs[lt] = (gnum, fields, dev_bytes, endian)
            pos = fp
            continue

        gnum, fields, dev_bytes, _e = local_defs.get(lt, (None, [], 0, "<"))
        rec, pos = _read_data(data, pos, fields, dev_bytes, _e)
        last_ts = rec.get(253, last_ts)
        if gnum == MESG_RECORD:
            pt = _trackpoint(rec)
            if pt:
                records.append(pt)

    return records


def _read_data(data, pos, fields, dev_bytes, endian):
    rec = {}
    for num, size, base in fields:
        raw = data[pos:pos + size]
        pos += size
        if len(raw) < _field_size(base):
            break  # truncated message: ignore the rest
        val = _field_value(raw, base, endian)
        if val is not None:
            rec[num] = val
    return rec, pos + dev_bytes


def _trackpoint(rec):
    """Normalise a record message to [lat, lng, ele, ts, spd_kmh]."""
    if 0 not in rec or 1 not in rec:
        return None  # no position in this record
    lat, lng = rec[0] * SEMICIRCLE, rec[1] * SEMICIRCLE
    if abs(lat) > 90 or abs(lng) > 180:
        return None
    ts = rec.get(253)
    ts = ts + FIT_EPOCH if ts is not None else None
    ele = rec.get(78, rec.get(2))  # enhanced_altitude, else altitude
    if ele is not None:
        ele = round(ele / 5.0 - 500, 1)
    spd = rec.get(73, rec.get(6))  # enhanced_speed, else speed
    if spd is not None:
        spd = round(spd / 1000.0 * 3.6, 1)
    return [round(lat, 6), round(lng, 6), ele, ts, spd]
