"""Minimal, dependency-free readers for the raw formats this project ingests.

* ESRI shapefile (.shp/.dbf) -- point and polygon geometries, attribute table.
* Office Open XML spreadsheet (.xlsx) -- first sheet as rows of strings.

They exist because GDAL/Fiona/openpyxl are not installed in this environment.
Only the subset of each format needed here is implemented; anything else raises.
"""
from __future__ import annotations

import struct
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path


def read_dbf(path: str | Path) -> tuple[list[dict], list[tuple]]:
    """Return (records, field_specs). Numeric fields become float/int, blanks None."""
    data = Path(path).read_bytes()
    n_rec, hdr_len, rec_len = struct.unpack("<IHH", data[4:12])
    fields = []
    pos = 32
    while data[pos] != 0x0D:
        name = data[pos:pos + 11].split(b"\x00")[0].decode("latin-1")
        ftype = chr(data[pos + 11])
        flen, fdec = data[pos + 16], data[pos + 17]
        fields.append((name, ftype, flen, fdec))
        pos += 32
    out = []
    off = hdr_len
    for _ in range(n_rec):
        rec = data[off:off + rec_len]
        off += rec_len
        if rec[:1] == b"*":  # deleted
            continue
        p = 1
        row = {}
        for name, ftype, flen, fdec in fields:
            raw = rec[p:p + flen].decode("latin-1").replace("\x00", "").strip()
            p += flen
            if ftype in "NF":
                if raw in ("", "*" * len(raw)):
                    row[name] = None
                else:
                    v = float(raw)
                    row[name] = int(v) if (fdec == 0 and v.is_integer() and ftype == "N") else v
            else:
                row[name] = raw or None
        out.append(row)
    return out, fields


def read_shp(path: str | Path) -> list:
    """Return a list of geometries.

    Points -> (x, y). Polygons -> list of rings, each ring a list of (x, y).
    Null shapes -> None.
    """
    data = Path(path).read_bytes()
    shape_type = struct.unpack("<i", data[32:36])[0]
    pos = 100
    geoms = []
    while pos < len(data):
        _rec, content_len = struct.unpack(">ii", data[pos:pos + 8])
        pos += 8
        body = data[pos:pos + content_len * 2]
        pos += content_len * 2
        st = struct.unpack("<i", body[:4])[0]
        if st == 0:
            geoms.append(None)
        elif st in (1, 11, 21):
            geoms.append(struct.unpack("<dd", body[4:20]))
        elif st in (5, 15, 25, 3, 13, 23):
            n_parts, n_pts = struct.unpack("<ii", body[36:44])
            parts = list(struct.unpack(f"<{n_parts}i", body[44:44 + 4 * n_parts]))
            pts_off = 44 + 4 * n_parts
            pts = struct.unpack(f"<{2 * n_pts}d", body[pts_off:pts_off + 16 * n_pts])
            xy = list(zip(pts[0::2], pts[1::2]))
            parts.append(n_pts)
            geoms.append([xy[parts[k]:parts[k + 1]] for k in range(n_parts)])
        else:
            raise ValueError(f"unsupported shape type {st} (file type {shape_type})")
    return geoms


def read_xlsx_rows(path: str | Path, sheet_index: int = 0) -> list[list[str]]:
    """Read one worksheet as a list of rows of cell strings (no formatting)."""
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as z:
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", ns):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{ns['m']}}}t")))
        sheets = sorted(n for n in z.namelist() if n.startswith("xl/worksheets/sheet"))
        root = ET.fromstring(z.read(sheets[sheet_index]))
    rows = []
    for r in root.iter(f"{{{ns['m']}}}row"):
        row = {}
        for c in r.findall("m:c", ns):
            ref = c.get("r", "")
            col = 0
            for ch in ref:
                if ch.isalpha():
                    col = col * 26 + (ord(ch.upper()) - 64)
            v = c.find("m:v", ns)
            if v is None:
                isv = c.find("m:is", ns)
                text = "".join(t.text or "" for t in isv.iter(f"{{{ns['m']}}}t")) if isv is not None else ""
            elif c.get("t") == "s":
                text = shared[int(v.text)]
            else:
                text = v.text or ""
            row[col - 1] = text
        if row:
            width = max(row) + 1
            rows.append([row.get(i, "") for i in range(width)])
    return rows
