#!/usr/bin/env python3
"""Разбор ADB-пакета (apk-tools v3) для понимания кодировки."""
import struct
import sys
import zlib

SPECIAL, INT, INT32, INT64 = 0x00000000, 0x10000000, 0x20000000, 0x30000000
BLOB8, BLOB16, BLOB32 = 0x80000000, 0x90000000, 0xa0000000
ARRAY, OBJECT = 0xd0000000, 0xe0000000

TYPE_MASK = 0xF0000000
VAL_MASK = 0x0FFFFFFF

PI = ["name", "version", "hashes", "description", "arch", "license", "origin",
      "maintainer", "url", "repo-commit", "build-time", "installed-size",
      "file-size", "provider-priority", "depends", "provides", "replaces",
      "install-if", "recommends", "layer", "tags"]
ACL = ["mode", "user", "group", "xattrs"]
FI = ["name", "acl", "size", "mtime", "hash", "target"]
DI = ["name", "acl", "files"]
DEP = ["name", "version", "match"]
SCRIPTS = ["trigger", "pre-install", "post-install", "pre-deinstall",
           "post-deinstall", "pre-upgrade", "post-upgrade"]
PKG = ["info", "paths", "scripts", "triggers", "replaces-priority"]


class Adb:
    def __init__(self, payload):
        self.p = payload
        self.compat, self.ver, self.reserved, self.root = struct.unpack("<BBHI", payload[:8])

    def val(self, tag):
        t, v = tag & TYPE_MASK, tag & VAL_MASK
        if t == SPECIAL:
            return {0: None, 1: True, 2: False}.get(v, ("special", v))
        if t == INT:
            return v
        if t in (INT32, INT64):
            return struct.unpack("<I" if t == INT32 else "<Q", self.p[v:v + (4 if t == INT32 else 8)])[0]
        if t in (BLOB8, BLOB16, BLOB32):
            n = {BLOB8: 1, BLOB16: 2, BLOB32: 4}[t]
            ln = self.p[v] if n == 1 else struct.unpack("<H" if n == 2 else "<I", self.p[v:v + n])[0]
            return self.p[v + n:v + n + ln]
        if t in (ARRAY, OBJECT):
            cnt = struct.unpack("<I", self.p[v:v + 4])[0]
            return [struct.unpack("<I", self.p[v + 4 + 4 * i:v + 8 + 4 * i])[0] for i in range(cnt - 1)]
        return ("?", hex(tag))

    def obj(self, tag):
        t = tag & TYPE_MASK
        assert t in (ARRAY, OBJECT), hex(tag)
        return self.val(tag)


def show(name, tag, db, indent=1):
    v = db.val(tag)
    pad = "  " * indent
    if isinstance(v, list):
        print(f"{pad}{name}: list[{len(v)}]")
        for i, item in enumerate(v):
            show(f"[{i}]", item, db, indent + 2)
    else:
        print(f"{pad}{name}: {v!r}")


def schema(tag, fields, db, indent=1):
    vals = db.obj(tag)
    print("  " * indent + "{" + f"{len(vals)} slots" + "}")
    for i, v in enumerate(vals):
        name = fields[i] if i < len(fields) else f"#{i}"
        show(name, v, db, indent + 1)


def main(path):
    d = open(path, "rb").read()
    print("file magic:", d[:4])
    payload = zlib.decompressobj(-15).decompress(d[4:])
    print("decompressed:", len(payload))
    print("inner magic:", payload[:4], "schema:", payload[4:8])

    pos = 8
    while pos + 4 <= len(payload):
        ts = struct.unpack("<I", payload[pos:pos + 4])[0]
        btype = ts >> 30
        length = (ts & 0x3FFFFFFF) - 4
        body = payload[pos + 4:pos + 4 + length]
        print(f"\nblock @{pos}: type={btype} len={length}")
        if btype == 0:
            db = Adb(body)
            print(f"  compat={db.compat} ver={db.ver} root={hex(db.root)}")
            print("  --- package object ---")
            schema(db.root, PKG, db, 1)
        else:
            print("  data head:", body[:40])
        pos += (4 + length + 7) & ~7


if __name__ == "__main__":
    main(sys.argv[1])
