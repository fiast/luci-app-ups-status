#!/usr/bin/env python3
"""Сборка .apk (apk-tools v3, формат ADB) для luci-app-ups-status.

Пакетный менеджер OpenWrt 24.10+ — apk, формат пакета — ADB.
В apk-tools 3.0.5 команды mkpkg нет, поэтому писатель ADB реализован здесь:
ADB-заголовок с метаданными, DATA-блоки с содержимым файлов, обёртка deflate.

Использование:
    python tools/build-apk.py [--out dist]
"""

import argparse
import hashlib
import os
import shutil
import struct
import sys
import tempfile
import time
import zlib

PKG_NAME = "luci-app-ups-status"
PKG_VERSION = "1.1.0"
PKG_RELEASE = "1"
PKG_ARCH = "noarch"
PKG_DESCRIPTION = "LuCI UPS status widget for the overview page (NUT upsc)"
PKG_LICENSE = "MIT"
PKG_MAINTAINER = "Ivan Kononov <ivan.kononov5@gmail.com>"
PKG_URL = "https://github.com/fiast/luci-app-ups-status"
PKG_DEPENDS = ("nut-upsc", "luci-mod-status", "rpcd-mod-file")

# rpcd читает ACL только при старте — после установки его надо перезапустить
POSTINST = """#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
[ -x /etc/init.d/rpcd ] && /etc/init.d/rpcd restart >/dev/null 2>&1
exit 0
"""

SCHEMA_PACKAGE = 0x676B6370  # "pckg"

NULL, INT, INT32, INT64 = 0x00000000, 0x10000000, 0x20000000, 0x30000000
BLOB8, BLOB16, BLOB32 = 0x80000000, 0x90000000, 0xA0000000
ARRAY, OBJECT = 0xD0000000, 0xE0000000
BLOCK_ADB, BLOCK_DATA = 0, 2


class AdbWriter:
    """Писатель значений ADB. Смещения — от начала ADB-блока (struct adb_hdr)."""

    def __init__(self):
        self.buf = bytearray(8)  # struct adb_hdr: compat, ver, reserved, root

    def _align(self, a):
        while len(self.buf) % a:
            self.buf.append(0)

    def _put(self, data, align=1):
        self._align(align)
        off = len(self.buf)
        self.buf.extend(data)
        return off

    def blob(self, data):
        if not data:
            return NULL
        n = len(data)
        if n <= 0xFF:
            return BLOB8 | self._put(bytes([n]) + data)
        if n <= 0xFFFF:
            return BLOB16 | self._put(struct.pack("<H", n) + data)
        return BLOB32 | self._put(struct.pack("<I", n) + data)

    def integer(self, v):
        if v < 0x10000000:
            return INT | v
        if v < 0x100000000:
            return INT32 | self._put(struct.pack("<I", v), 4)
        return INT64 | self._put(struct.pack("<Q", v), 4)

    def container(self, fields, is_array=False):
        fields = list(fields)
        while fields and fields[-1] == NULL:
            fields.pop()
        if not fields:
            return NULL
        data = struct.pack("<I", len(fields) + 1) + b"".join(struct.pack("<I", f) for f in fields)
        return (ARRAY if is_array else OBJECT) | self._put(data, 4)

    def obj(self, fields):
        return self.container(fields, False)

    def arr(self, items):
        return self.container(items, True)

    def set_root(self, tag):
        struct.pack_into("<I", self.buf, 4, tag)


def adb_block(btype, payload):
    ts = (btype << 30) | (len(payload) + 4)
    out = struct.pack("<I", ts) + payload
    out += b"\x00" * ((8 - len(out) % 8) % 8)
    return out


def deflate_raw(data, level=9):
    c = zlib.compressobj(level, zlib.DEFLATED, -15)
    return c.compress(data) + c.flush()


def stage_tree(repo_root, stage):
    htdocs = os.path.join(repo_root, "htdocs")
    root = os.path.join(repo_root, "root")
    if os.path.isdir(htdocs):
        shutil.copytree(htdocs, os.path.join(stage, "www"), dirs_exist_ok=True)
    if os.path.isdir(root):
        shutil.copytree(root, stage, dirs_exist_ok=True)


def collect_files(stage):
    dirs = {"": []}
    for dirpath, _dirnames, filenames in os.walk(stage):
        rel = os.path.relpath(dirpath, stage).replace("\\", "/")
        rel = "" if rel == "." else rel
        dirs.setdefault(rel, [])
        for fn in sorted(filenames):
            with open(os.path.join(dirpath, fn), "rb") as f:
                dirs[rel].append((fn, f.read(), 0o644))
    for d in list(dirs):
        parts = d.split("/") if d else []
        for i in range(1, len(parts)):
            dirs.setdefault("/".join(parts[:i]), [])
    return dict(sorted(dirs.items()))


def build(stage, out_path):
    dirs = collect_files(stage)
    w = AdbWriter()
    mtime = int(time.time())

    hashes_tag = w.blob(b"\x00" * 20)
    hashes_off = hashes_tag & 0x0FFFFFFF

    depends_tag = w.arr([w.obj([w.blob(d.encode())]) for d in PKG_DEPENDS])
    installed_size = sum(len(c) for files in dirs.values() for (_n, c, _m) in files) or 1

    info = w.obj([
        w.blob(PKG_NAME.encode()),                       # name
        w.blob(f"{PKG_VERSION}-r{PKG_RELEASE}".encode()),  # version
        hashes_tag,                                      # hashes (uid)
        w.blob(PKG_DESCRIPTION.encode()),                # description
        w.blob(PKG_ARCH.encode()),                       # arch
        w.blob(PKG_LICENSE.encode()),                    # license
        w.blob(PKG_NAME.encode()),                       # origin
        w.blob(PKG_MAINTAINER.encode()),                 # maintainer
        w.blob(PKG_URL.encode()),                        # url
        NULL,                                            # repo-commit
        w.integer(int(time.time())),                     # build-time
        w.integer(installed_size),                       # installed-size
        NULL,                                            # file-size
        NULL,                                            # provider-priority
        depends_tag,                                     # depends
    ])

    path_tags = []
    file_blocks = []
    for path_idx, (d, files) in enumerate(dirs.items(), start=1):
        acl = w.obj([w.integer(0o755), w.blob(b"root"), w.blob(b"root")])
        file_tags = []
        for file_idx, (fn, content, mode) in enumerate(files, start=1):
            facl = w.obj([w.integer(mode), w.blob(b"root"), w.blob(b"root")])
            file_tags.append(w.obj([
                w.blob(fn.encode()),
                facl,
                w.integer(len(content)),
                w.integer(mtime),
                w.blob(hashlib.sha256(content).digest()),
            ]))
            if content:
                file_blocks.append((path_idx, file_idx, content))
        fields = [w.blob(d.encode()), acl]
        if file_tags:
            fields.append(w.arr(file_tags))
        path_tags.append(w.obj(fields))

    paths = w.arr(path_tags)

    scripts_obj = w.obj([NULL, NULL, w.blob(POSTINST.encode()), NULL, w.blob(POSTINST.encode()), NULL, NULL])
    pkg = w.obj([info, paths, scripts_obj])
    w.set_root(pkg)

    digest = hashlib.sha256(bytes(w.buf)).digest()
    w.buf[hashes_off + 1:hashes_off + 21] = digest[:20]

    inner = struct.pack("<II", 0x2E424441, SCHEMA_PACKAGE) + adb_block(BLOCK_ADB, bytes(w.buf))
    for path_idx, file_idx, content in file_blocks:
        inner += adb_block(BLOCK_DATA, struct.pack("<II", path_idx, file_idx) + content)

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(b"ADBd")
        f.write(deflate_raw(inner))


def main():
    ap = argparse.ArgumentParser(description="Build luci-app-ups-status .apk")
    ap.add_argument("--out", default="dist", help="output directory (default: dist)")
    args = ap.parse_args()

    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    name = f"{PKG_NAME}-{PKG_VERSION}-r{PKG_RELEASE}.apk"
    out_path = os.path.join(repo_root, args.out, name)

    # staging рядом с репозиторием: не зависим от системного TEMP
    stage = os.path.join(repo_root, ".build-stage")
    shutil.rmtree(stage, ignore_errors=True)
    os.makedirs(stage, exist_ok=True)
    try:
        stage_tree(repo_root, stage)
        build(stage, out_path)
    finally:
        shutil.rmtree(stage, ignore_errors=True)

    print(f"built {os.path.relpath(out_path, repo_root)} ({os.path.getsize(out_path)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
