#!/usr/bin/env python3
"""Reference implementation of the Mole packet obfuscation (MEncrypt/MDecrypt).

Reverse-engineered from
  dll/TaomeeCoreDLL.swf  com/fcc/MEncrypt.as, com/fcc/MDecrypt.as
  dll/TaomeeCoreDLL.swf  sample/MEncrypt/F__Z15MEncrypt_x86_32PKhiS0_iPi.as
  dll/ClientCommonDLL.swf com/core/socketlogic/baseSocket/MessageEncrypt.as

The "encryption" is a fixed-key XOR plus a byte-level fold; it is obfuscation,
not cryptography. Key bytes were located in the FlasCC data section
(re/target/mirror-binaries/dll/TaomeeCoreDLL.swf/0008.bin @0x0d0): the 20-byte
ASCII string below followed by its C NUL terminator (keyLen = 21).

Wire format: encrypt(data) -> len(data)+1 bytes, and the first byte has its low
two bits forced to 1.  decrypt() is the inverse the client uses.

Both directions are only active while
`com.taomee.mole.net.ConnectionServerAgent.size == 5477` (anti-tamper guard;
the class sets size=5477 in its initializer).

Usage:
    uv run msgcrypt.py            # self-test + demo
"""
from __future__ import annotations

KEY = b"^FStx,wl6NquAVRF@f%6\x00"  # 21 bytes, NUL-terminated
KEYLEN = 21


def key_cycle(n: int) -> bytes:
    """The client's key index walk.

    Decompiled logic: `if (ki != 21) { use key[ki]; ki++ } else { use key[0]; ki = 0 }`
    => period 22: key[0..20] followed by another key[0].
    """
    out = bytearray()
    ki = 0
    for _ in range(n):
        out.append(KEY[ki] if ki != KEYLEN else KEY[0])
        ki = ki + 1 if ki != KEYLEN else 0
    return bytes(out)


def encrypt(data: bytes) -> bytes:
    n = len(data)
    buf = bytearray(n + 1)
    ks = key_cycle(n)
    for i in range(n):
        buf[i] = data[i] ^ ks[i]
    buf[n] = 0
    # byte fold, walking from the end back to index 1
    for i in range(n, 0, -1):
        buf[i] = ((buf[i - 1] >> 3) | buf[i]) & 0xFF
        buf[i - 1] = (buf[i - 1] << 5) & 0xFF
    buf[0] |= 3
    return bytes(buf)


def decrypt(buf: bytes) -> bytes:
    n = len(buf) - 1
    tmp = bytearray(n)
    for j in range(n):
        tmp[j] = ((buf[j + 1] << 3) | (buf[j] >> 5)) & 0xFF
    ks = key_cycle(n)
    return bytes(tmp[j] ^ ks[j] for j in range(n))


def _selftest() -> None:
    import os
    for size in list(range(1, 40)) + [255, 256, 1024]:
        data = os.urandom(size)
        assert decrypt(encrypt(data)) == data, f"roundtrip failed at size {size}"
    assert decrypt(encrypt(b"hello mole")) == b"hello mole"
    assert len(encrypt(b"x")) == 2
    assert encrypt(b"x")[0] & 3 == 3
    print("msgcrypt self-test ok")


if __name__ == "__main__":
    _selftest()
    demo = bytes(range(16))
    enc = encrypt(demo)
    print(f"in  {demo.hex()}")
    print(f"out {enc.hex()}")
    print(f"rt  {decrypt(enc).hex()}")
