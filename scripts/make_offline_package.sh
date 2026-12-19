#!/bin/sh
# Build an offline install bundle for OpenWrt (no internet / no opkg needed).
# Output: cqitv-offline.tar.gz in the current directory.
#
# Requires a udpxy binary built for your router's architecture. Put it at
# ./udpxy next to this script before running, e.g. from an OpenWrt box:
#   scp root@router:/usr/bin/udpxy ./udpxy

set -e
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
STAGE=$(mktemp -d)
PKG="$STAGE/cqitv-offline"

mkdir -p "$PKG/files/etc/config" "$PKG/files/etc/init.d" \
         "$PKG/files/etc/hotplug.d/iface" "$PKG/files/usr/bin" \
         "$PKG/files/usr/share/cqitv" \
         "$PKG/files/usr/share/luci/menu.d" \
         "$PKG/files/usr/share/rpcd/acl.d" \
         "$PKG/files/www/luci-static/resources/view/cqitv" \
         "$PKG/files/www/luci-static/resources/cqitv"

cp "$ROOT/files/etc/config/cqitv"                          "$PKG/files/etc/config/"
cp "$ROOT/files/etc/init.d/cqitv"                         "$PKG/files/etc/init.d/"
cp "$ROOT/files/etc/hotplug.d/iface/99-cqitv"             "$PKG/files/etc/hotplug.d/iface/"
cp "$ROOT/files/usr/bin/cqitv-mode"                       "$PKG/files/usr/bin/"
cp "$ROOT/files/www/luci-static/resources/view/cqitv/main.js" "$PKG/files/www/luci-static/resources/view/cqitv/"
cp "$ROOT/files/www/luci-static/resources/cqitv/cqitv.css"    "$PKG/files/www/luci-static/resources/cqitv/"
cp "$ROOT/files/usr/share/luci/menu.d/luci-app-cqitv.json"    "$PKG/files/usr/share/luci/menu.d/"
cp "$ROOT/files/usr/share/rpcd/acl.d/luci-app-cqitv.json"     "$PKG/files/usr/share/rpcd/acl.d/"
cp "$ROOT/files/www/cqitv.m3u"                            "$PKG/files/usr/share/cqitv/cqitv.m3u"

if [ -f "$HERE/udpxy" ]; then
	# Place udpxy next to install.sh so the package-root layout is self-contained.
	cp "$HERE/udpxy" "$PKG/udpxy"
	chmod +x "$PKG/udpxy"
else
	echo "WARNING: $HERE/udpxy not found — bundle will omit the binary."
fi

cp "$ROOT/scripts/install.sh" "$PKG/install.sh"
chmod +x "$PKG/install.sh"

cat > "$PKG/README.txt" <<'EOF'
cqitv offline bundle
  sh install.sh    install / re-run (keeps existing config and playlist)

This bundle contains NO account credentials, passwords, MAC addresses or
VLAN IDs. Configure your ITV PPPoE dial-up in /etc/config/network yourself.
See the project README for details.
EOF

tar -czf "$ROOT/cqitv-offline.tar.gz" -C "$STAGE" cqitv-offline
rm -rf "$STAGE"
echo "Built: $ROOT/cqitv-offline.tar.gz"
