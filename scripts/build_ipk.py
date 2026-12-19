#!/usr/bin/env python3
"""Build an OpenWrt .ipk package compatible with opkg on ImmortalWrt/QWRT.

Newer opkg (as shipped on the target router) accepts a gzip-compressed tar
container holding three members:
    ./debian-binary
    ./data.tar.gz     (files to install, paths relative to /)
    ./control.tar.gz  (control metadata)
This is the format produced by recent OpenWrt/ImmortalWrt build systems.

No OpenWrt SDK, no external `ar`, no third-party Python modules required.
"""
import gzip
import io
import tarfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "cqitv_1.0-1_aarch64_cortex-a53.ipk"

PKG = "cqitv"
VERSION = "1.0-1"
ARCH = "aarch64_cortex-a53"

CONTROL = f"""Package: {PKG}
Version: {VERSION}
Depends: libc
Architecture: {ARCH}
Maintainer: cqcu-iptv contributors
Section: multimedia
Priority: optional
Conffiles:
 /etc/config/cqitv
 /usr/share/cqitv/cqitv.m3u
Description: ITV multicast-to-HTTP helper (IGMPv2 + udpxy on PPPoE)
 Wraps udpxy for PPPoE-encapsulated IPTV multicast. Provides IGMPv2 forcing,
 STB-direct / router(udpxy) dual mode, watchdog self-healing, and a LuCI page.
 Configure your own ITV PPPoE dial-up in /etc/config/network before use.
"""

# (source file relative to repo root, target path inside the package, mode)
FILES = [
    ("files/etc/config/cqitv",                    "etc/config/cqitv",                 0o644),
    ("files/etc/init.d/cqitv",                    "etc/init.d/cqitv",                 0o755),
    ("files/etc/hotplug.d/iface/99-cqitv",        "etc/hotplug.d/iface/99-cqitv",     0o755),
    ("files/usr/bin/cqitv-mode",                  "usr/bin/cqitv-mode",               0o755),
    ("files/www/luci-static/resources/view/cqitv/main.js",
                                                  "www/luci-static/resources/view/cqitv/main.js", 0o644),
    ("files/www/luci-static/resources/cqitv/cqitv.css",
                                                  "www/luci-static/resources/cqitv/cqitv.css",    0o644),
    ("files/usr/share/luci/menu.d/luci-app-cqitv.json",
                                                  "usr/share/luci/menu.d/luci-app-cqitv.json",    0o644),
    ("files/usr/share/rpcd/acl.d/luci-app-cqitv.json",
                                                  "usr/share/rpcd/acl.d/luci-app-cqitv.json",     0o644),
    ("files/www/cqitv.m3u",                       "usr/share/cqitv/cqitv.m3u",       0o644),
    ("scripts/udpxy",                             "usr/bin/udpxy",                    0o755),
]

# postinst: drop the legacy Lua CBI page (would duplicate the menu on modern
# LuCI), enable autostart and restart the service.
POSTINST = """#!/bin/sh
rm -f /usr/lib/lua/luci/controller/cqitv.lua /usr/lib/lua/luci/model/cbi/cqitv.lua
rm -rf /tmp/luci-* /tmp/luci-modulecache 2>/dev/null
[ -x /etc/init.d/cqitv ] && /etc/init.d/cqitv enable >/dev/null 2>&1 || true
/etc/init.d/cqitv restart >/dev/null 2>&1 || true
exit 0
"""


def make_tar_gz(entries):
    """entries: list of (arcname, bytes, mode) -> gzip-compressed tar bytes.
    Paths use the './' prefix, matching the reference ipk from the router.
    """
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.GNU_FORMAT) as tf:
        for arcname, content, mode in entries:
            info = tarfile.TarInfo(name="./" + arcname)
            info.size = len(content)
            info.mode = mode
            info.mtime = 0
            info.uid = 0
            info.gid = 0
            info.uname = "root"
            info.gname = "root"
            tf.addfile(info, io.BytesIO(content))
    return gzip.compress(raw.getvalue(), mtime=0)


def main():
    control_tar = make_tar_gz([
        ("control", CONTROL.encode("utf-8"), 0o644),
        ("postinst", POSTINST.encode("utf-8"), 0o755),
    ])

    data_entries = []
    skipped_udpxy = False
    for src, dest, mode in FILES:
        p = ROOT / src
        if not p.exists():
            if src == "scripts/udpxy":
                # Binary is not shipped in git (arch-specific). Users must
                # supply their own or opkg-install udpxy before using.
                skipped_udpxy = True
                continue
            print(f"ERROR: missing {p}")
            return 1
        data_entries.append((dest, p.read_bytes(), mode))
    if skipped_udpxy:
        print("NOTE: scripts/udpxy not found — ipk omits the binary.")
        print("      Put your arch's udpxy there, or 'opkg install udpxy' first,")
        print("      and remove the +udpxy Depends line if using an external one.")
    data_tar = make_tar_gz(data_entries)

    # Outer container: a tar with these three members, then gzip-compressed.
    outer = io.BytesIO()
    with tarfile.open(fileobj=outer, mode="w", format=tarfile.GNU_FORMAT) as tf:
        for name, content in [
            ("debian-binary", b"2.0\n"),
            ("data.tar.gz", data_tar),
            ("control.tar.gz", control_tar),
        ]:
            info = tarfile.TarInfo(name="./" + name)
            info.size = len(content)
            info.mode = 0o644
            info.mtime = 0
            info.uid = 0
            info.gid = 0
            info.uname = "root"
            info.gname = "root"
            tf.addfile(info, io.BytesIO(content))

    ipk = gzip.compress(outer.getvalue(), mtime=0)
    OUT.write_bytes(ipk)
    print(f"OK: {OUT} ({len(ipk)} bytes)")
    print(f"  files: {len(FILES)}  arch: {ARCH}  version: {VERSION}")
    print("  format: gzip -> tar(debian-binary, data.tar.gz, control.tar.gz)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
