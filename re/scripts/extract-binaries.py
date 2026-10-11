#!/usr/bin/env python3
"""Extract DefineBinaryData payloads from SWF files without FFDec.

FFDec refuses to export some payloads whose symbol names exceed the OS
filename limit (TaomeeCoreDLL.swf contains FlasCC/Crossbridge symbols that do).
This extractor is path-agnostic: it numbers payloads and records their tag
symbol names, sizes and hashes in manifest.json.

Usage: extract-binaries.py <swf> <outdir>
"""
import hashlib
import json
import os
import struct
import sys
import zlib

TAG_DEFINE_BINARY_DATA = 87
TAG_SYMBOL_CLASS = 76


def swf_body(data: bytes) -> bytes:
    magic = data[:3]
    if magic == b"CWS":
        return zlib.decompress(data[8:])
    if magic == b"FWS":
        return data[8:]
    if magic == b"ZWS":
        raise SystemExit("LZMA-compressed SWF (ZWS) not supported")
    raise SystemExit(f"not a SWF: {magic!r}")


def skip_rect(body: bytes) -> int:
    nbits = body[0] >> 3
    return (5 + 4 * nbits + 7) // 8


def iter_tags(body: bytes):
    p = skip_rect(body) + 4  # Rect + frameRate(2) + frameCount(2)
    while p + 2 <= len(body):
        code_len = struct.unpack("<H", body[p:p + 2])[0]
        p += 2
        code, length = code_len >> 6, code_len & 0x3F
        if length == 0x3F:
            length = struct.unpack("<I", body[p:p + 4])[0]
            p += 4
        yield code, body[p:p + length]
        p += length
        if code == 0:
            return


def symbol_classes(body: bytes) -> list[str]:
    names = []
    for code, payload in iter_tags(body):
        if code != TAG_SYMBOL_CLASS or len(payload) < 2:
            continue
        count = struct.unpack("<H", payload[:2])[0]
        p = 2
        for _ in range(count):
            end = payload.index(b"\x00", p)
            names.append(payload[p:end].decode("utf-8", "replace"))
            p = end + 1 + 2  # nul + character id
    return names


def main() -> None:
    swf_path, outdir = sys.argv[1], sys.argv[2]
    raw = open(swf_path, "rb").read()
    body = swf_body(raw)
    os.makedirs(outdir, exist_ok=True)
    manifest = []
    for index, (code, payload) in enumerate(iter_tags(body)):
        if code != TAG_DEFINE_BINARY_DATA:
            continue
        if len(payload) < 6:
            continue
        character_id = struct.unpack("<H", payload[:2])[0]
        blob = payload[6:]  # charId(2) + reserved(4)
        name = f"{character_id:04d}.bin"
        dest = os.path.join(outdir, name)
        with open(dest, "wb") as fh:
            fh.write(blob)
        manifest.append({
            "character_id": character_id,
            "file": name,
            "size": len(blob),
            "sha256": hashlib.sha256(blob).hexdigest(),
        })
    if manifest:
        with open(os.path.join(outdir, "manifest.json"), "w") as fh:
            json.dump({
                "source": os.path.basename(swf_path),
                "symbols": symbol_classes(body),
                "payloads": manifest,
            }, fh, indent=2)
    print(f"{os.path.basename(swf_path)}: {len(manifest)} payloads -> {outdir}")


if __name__ == "__main__":
    main()
