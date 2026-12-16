#!/usr/bin/env python3
"""Synthetic recovery rehearsal envelope only; does not touch Docker or volumes."""
import argparse
import hashlib
import io
import os
from pathlib import Path
import re
import stat
import sys
import tarfile
import tempfile

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

PAYLOADS = ("deployment.env", "data.tar.gz", "SHA256SUMS", "app-image.tar", "fixture.json")
LIMITS = {"deployment.env": 65536, "SHA256SUMS": 200,
          "fixture.json": 4096, "data.tar.gz": 128 * 1024**2, "app-image.tar": 3 * 1024**3}
MARKER = "control-ai-chat-synthetic-recovery-v1"
CHUNK = 1024 * 1024


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def key_stdin():
    key = sys.stdin.buffer.read(66)
    require(re.fullmatch(rb"[a-f0-9]{64}\n", key) is not None, "missing single-use rehearsal key")
    return key


def private_dir(path):
    s = path.lstat()
    require(stat.S_ISDIR(s.st_mode) and stat.S_IMODE(s.st_mode) == 0o700
            and s.st_uid == os.getuid(), "require caller-owned mode-700 directory")


def file_info(path, maximum):
    s = path.lstat()
    require(stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode) == 0o600
            and s.st_uid == os.getuid() and 0 < s.st_size <= maximum,
            "require bounded caller-owned mode-600 input")
    return s.st_size


def original_checks(root):
    first = (root / "SHA256SUMS").read_bytes()
    patterns = rb"([a-f0-9]{64})  deployment\.env\n([a-f0-9]{64})  data\.tar\.gz\n"
    match = re.fullmatch(patterns, first)
    require(match is not None, "invalid original two-entry SHA256SUMS")
    for i, name in enumerate(PAYLOADS[:2], 1):
        require(digest(root / name) == match[i].decode(), "snapshot hash mismatch")


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(CHUNK):
            h.update(block)
    return h.hexdigest()


def context(args):
    require(re.fullmatch(r"[a-f0-9]{40}", args.source) is not None, "invalid source pin")
    require(re.fullmatch(r"sha256:[a-f0-9]{64}", args.image) is not None, "invalid image pin")
    require(re.fullmatch(r"control-recovery-e2e-[a-z0-9]{8}", args.project) is not None,
            "not a generated rehearsal project")
    require(re.fullmatch(r"[a-f0-9]{32}", args.nonce) is not None, "invalid one-shot nonce")
    return f"{MARKER}\n{args.source}\n{args.image}\n{args.project}\n{args.nonce}\n".encode()


HEADER = b"CONTROL-RECOVERY-01\x00"
IV_SIZE = 12
TAG_SIZE = 16


def envelope(key_line, source, destination, encrypt):
    # A fresh random 256-bit key is used for one ciphertext only.
    key = bytes.fromhex(key_line[:-1].decode("ascii"))
    with source.open("rb") as f, destination.open("xb") as out:
        if encrypt:
            iv = os.urandom(IV_SIZE)
            out.write(HEADER + iv)
            op = Cipher(algorithms.AES(key), modes.GCM(iv)).encryptor()
            op.authenticate_additional_data(HEADER)
            while block := f.read(CHUNK):
                out.write(op.update(block))
            out.write(op.finalize())
            out.write(op.tag)
        else:
            require(f.read(len(HEADER)) == HEADER, "unrecognized envelope")
            iv = f.read(IV_SIZE)
            require(len(iv) == IV_SIZE, "missing IV")
            cursor = f.tell()
            tag_start = f.seek(-TAG_SIZE, os.SEEK_END)
            require(tag_start > cursor, "truncated ciphertext")
            tag = f.read(TAG_SIZE)
            f.seek(cursor)
            op = Cipher(algorithms.AES(key), modes.GCM(iv, tag)).decryptor()
            op.authenticate_additional_data(HEADER)
            remaining = tag_start - cursor
            while remaining:
                block = f.read(min(CHUNK, remaining))
                require(bool(block), "truncated ciphertext")
                out.write(op.update(block))
                remaining -= len(block)
            # No archive parsing or exposed output unless the AEAD tag verifies.
            out.write(op.finalize())


def tar_entry(tar, name, size, stream):
    member = tarfile.TarInfo(name)
    member.mode = 0o600
    member.size = size
    tar.addfile(member, stream)


def seal(args, key, work, expected):
    private_dir(args.payload)
    sizes = {name: file_info(args.payload / name, LIMITS[name]) for name in PAYLOADS}
    original_checks(args.payload)
    image_hash = digest(args.payload / "app-image.tar").encode()
    meta = expected + image_hash + b"\n"
    package = work / "plaintext.tar"
    with tarfile.open(package, "w", format=tarfile.USTAR_FORMAT) as tar:
        tar_entry(tar, "CONTEXT", len(meta), io.BytesIO(meta))
        for name in PAYLOADS:
            with (args.payload / name).open("rb") as f:
                tar_entry(tar, name, sizes[name], f)
    sealed = work / "sealed"
    envelope(key, package, sealed, True)
    # Same filesystem; never replace an existing output.
    os.link(sealed, args.envelope)


def opened(args, key, work, expected):
    file_info(args.envelope, sum(LIMITS.values()) + 32 * 1024**2)
    staging = work / "checked"
    staging.mkdir(mode=0o700)
    plaintext = work / "plaintext.tar"
    envelope(key, args.envelope, plaintext, False)
    with tarfile.open(plaintext, "r|") as tar:
        for name in ("CONTEXT", *PAYLOADS):
            member = tar.next()
            maximum = 300 if name == "CONTEXT" else LIMITS[name]
            require(member is not None and member.name == name and member.isreg()
                    and member.mode == 0o600 and 0 < member.size <= maximum,
                    "unexpected envelope member")
            with tar.extractfile(member) as f:
                if name == "CONTEXT":
                    meta = f.read()
                    require(meta.startswith(expected)
                            and re.fullmatch(rb"[a-f0-9]{64}\n", meta[len(expected):]) is not None,
                            "envelope context mismatch")
                    image_hash = meta[len(expected):-1].decode()
                else:
                    with (staging / name).open("xb") as dest:
                        while block := f.read(CHUNK):
                            dest.write(block)
        require(tar.next() is None, "unexpected additional envelope member")
    original_checks(staging)
    require(digest(staging / "app-image.tar") == image_hash, "saved-image hash mismatch")
    require(not args.payload.exists() and not args.payload.is_symlink(), "output already exists")
    # Publish only authenticated, checked payloads; the parent is private and owned.
    staging.rename(args.payload)


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=("seal", "open"))
    p.add_argument("--source", required=True)
    p.add_argument("--image", required=True)
    p.add_argument("--project", required=True)
    p.add_argument("--nonce", required=True)
    p.add_argument("payload", type=Path)
    p.add_argument("envelope", type=Path)
    args = p.parse_args()
    try:
        require(args.payload.is_absolute() and args.envelope.is_absolute(), "absolute paths required")
        work_parent = (args.envelope if args.action == "seal" else args.payload).parent
        private_dir(work_parent)
        expected = context(args)
        key = key_stdin()
        with tempfile.TemporaryDirectory(prefix=".rehearsal-", dir=work_parent) as work:
            (seal if args.action == "seal" else opened)(args, key, Path(work), expected)
        print(f"synthetic envelope {args.action}: PASS")
    except (OSError, ValueError, tarfile.TarError, InvalidTag) as exc:
        # Avoid printing filenames or subprocess status from unexpected local inputs.
        print(f"synthetic envelope {args.action}: FAIL ({type(exc).__name__})", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

