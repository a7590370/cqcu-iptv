#!/bin/sh
# Build a signed apk-tools v3 package (ADB format) for QWRT/OpenWrt on
# aarch64_cortex-a53. Run this INSIDE an Alpine 3.23+ container (apk-tools 3.x).
#
# Usage:
#   sh scripts/build_apk.sh [SIGNING_KEY]
#
# SIGNING_KEY defaults to $APK_SIGNING_KEY (env, holds PEM content) or
# keys/cqcu-iptv.rsa (local developer copy, NOT committed). In CI the private
# key comes from the GitHub Actions secret and is never written to the repo.
#
# Output: cqitv-1.0-r1.apk in the repository root (unsigned if no key given).
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PKG="cqitv"
VERSION="1.0-r1"
ARCH="aarch64_cortex-a53"
OUT="$ROOT/${PKG}-${VERSION}.apk"
BUILD="$ROOT/.apkbuild"

# Resolve signing key: explicit arg (path) > APK_SIGNING_KEY env (PEM content)
# > local developer key path. The env form is written to a temp file because
# apk adbsign expects a file path, and CI secrets are injected as content.
SIGN_KEY="${1:-}"
TMP_KEY=""
if [ -z "$SIGN_KEY" ] && [ -n "${APK_SIGNING_KEY:-}" ]; then
    case "$APK_SIGNING_KEY" in
        *"PRIVATE KEY"*)
            TMP_KEY="$(mktemp)"
            printf '%s\n' "$APK_SIGNING_KEY" > "$TMP_KEY"
            chmod 600 "$TMP_KEY"
            SIGN_KEY="$TMP_KEY"
            ;;
        *)  # treat as a path
            SIGN_KEY="$APK_SIGNING_KEY"
            ;;
    esac
elif [ -z "$SIGN_KEY" ]; then
    SIGN_KEY="$ROOT/keys/cqcu-iptv.rsa"
fi
trap 'rm -f "$TMP_KEY"' EXIT INT TERM

# apk-tools 3.x is required (apk mkpkg / apk adbsign subcommands).
echo "apk-tools: $(apk --version 2>&1 | head -1)"
if ! apk --help 2>&1 | grep -q mkpkg; then
    echo "ERROR: apk-tools 3.x with mkpkg required. Use Alpine 3.23+." >&2
    exit 1
fi

rm -rf "$BUILD"
mkdir -p "$BUILD"

# -- Assemble the payload tree (paths relative to /) ------------------------
copy() {  # copy SRC to DEST under build root
    mkdir -p "$BUILD/$(dirname "$2")"
    cp "$1" "$BUILD/$2"
}

copy files/etc/config/cqitv                    etc/config/cqitv
copy files/etc/init.d/cqitv                    etc/init.d/cqitv
copy files/etc/hotplug.d/iface/99-cqitv        etc/hotplug.d/iface/99-cqitv
copy files/usr/bin/cqitv-mode                  usr/bin/cqitv-mode
copy files/www/luci-static/resources/view/cqitv/main.js www/luci-static/resources/view/cqitv/main.js
copy files/www/luci-static/resources/cqitv/cqitv.css    www/luci-static/resources/cqitv/cqitv.css
copy files/usr/share/luci/menu.d/luci-app-cqitv.json    usr/share/luci/menu.d/luci-app-cqitv.json
copy files/usr/share/rpcd/acl.d/luci-app-cqitv.json     usr/share/rpcd/acl.d/luci-app-cqitv.json
copy files/www/cqitv.m3u                       usr/share/cqitv/cqitv.m3u
copy scripts/udpxy                             usr/bin/udpxy

chmod 755 "$BUILD/etc/init.d/cqitv" \
          "$BUILD/etc/hotplug.d/iface/99-cqitv" \
          "$BUILD/usr/bin/cqitv-mode" \
          "$BUILD/usr/bin/udpxy"

# -- post-install: drop legacy LuCI files, enable autostart, start -----------
# Written outside the payload so it is stored as package metadata, not a file.
cat > "$BUILD/post-install" <<'EOF'
#!/bin/sh
rm -f /usr/lib/lua/luci/controller/cqitv.lua /usr/lib/lua/luci/model/cbi/cqitv.lua
rm -rf /tmp/luci-* /tmp/luci-modulecache 2>/dev/null
[ -x /etc/init.d/cqitv ] && /etc/init.d/cqitv enable >/dev/null 2>&1 || true
/etc/init.d/cqitv restart >/dev/null 2>&1 || true
EOF
chmod 755 "$BUILD/post-install"

# -- pre-deinstall: stop service and disable autostart ----------------------
cat > "$BUILD/pre-deinstall" <<'EOF'
#!/bin/sh
/etc/init.d/cqitv stop >/dev/null 2>&1 || true
/etc/init.d/cqitv disable >/dev/null 2>&1 || true
EOF
chmod 755 "$BUILD/pre-deinstall"

# -- Build the v3 package (signed at creation time) --------------------------
# Signing is done via mkpkg's --sign-key generation option rather than a
# separate `apk adbsign` pass: the latter recompresses in place and, on some
# apk-tools 3.x builds, can drop the data segment when rewriting.
rm -f "$OUT"
if [ -n "$SIGN_KEY" ] && [ -s "$SIGN_KEY" ]; then
    apk mkpkg --sign-key "$SIGN_KEY" \
        -F "$BUILD" \
        -I "name:$PKG" \
        -I "version:$VERSION" \
        -I "arch:$ARCH" \
        -I "depends:libc" \
        -I "description:ITV multicast-to-HTTP helper (IGMPv2 + udpxy on PPPoE); dual-mode, watchdog self-healing, LuCI page" \
        -I "maintainer:cqcu-iptv contributors" \
        -I "license:MIT" \
        -I "url:https://github.com/a7590370/cqcu-iptv" \
        -I "origin:$PKG" \
        -s "post-install:$BUILD/post-install" \
        -s "pre-deinstall:$BUILD/pre-deinstall" \
        -o "$OUT"
    echo "built + signed: $OUT"
else
    apk mkpkg \
        -F "$BUILD" \
        -I "name:$PKG" \
        -I "version:$VERSION" \
        -I "arch:$ARCH" \
        -I "depends:libc" \
        -I "description:ITV multicast-to-HTTP helper (IGMPv2 + udpxy on PPPoE); dual-mode, watchdog self-healing, LuCI page" \
        -I "maintainer:cqcu-iptv contributors" \
        -I "license:MIT" \
        -I "url:https://github.com/a7590370/cqcu-iptv" \
        -I "origin:$PKG" \
        -s "post-install:$BUILD/post-install" \
        -s "pre-deinstall:$BUILD/pre-deinstall" \
        -o "$OUT"
    echo "NOTE: no signing key - package is UNSIGNED (install with --allow-untrusted)"
fi

echo "done: $OUT ($(wc -c < "$OUT") bytes)"

rm -rf "$BUILD"
