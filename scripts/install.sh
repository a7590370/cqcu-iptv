#!/bin/sh
# cqitv offline installer (no-opkg / no-internet OpenWrt).
# Usage:
#   sh install.sh    install or upgrade; existing config and channel list are
#                    always preserved, plugin code is backed up before refresh.
#
# NOTE: This installer deliberately does NOT contain any PPPoE username,
# password, MAC address or VLAN IDs. Those are operator/account specific —
# configure your ITV dial-up in /etc/config/network yourself (see README).

BASE=$(cd "$(dirname "$0")" && pwd)

# Locate the bundled `files/` tree and udpxy binary. The offline bundle places
# install.sh at the package root (next to files/ and udpxy), while running from
# the source repo places it in scripts/ (files/ one level up, udpxy alongside).
# Resolve both layouts so `sh install.sh` works in either place.
if [ -d "$BASE/files" ]; then
	FILES="$BASE/files"
elif [ -d "$BASE/../files" ]; then
	FILES="$BASE/../files"
else
	FILES="$BASE/files"
fi
if [ -f "$BASE/udpxy" ]; then
	UDPXY="$BASE/udpxy"
elif [ -f "$BASE/bin/udpxy" ]; then
	UDPXY="$BASE/bin/udpxy"
else
	UDPXY="$BASE/udpxy"
fi

echo "=== cqitv installer ==="

if [ ! -f "$UDPXY" ]; then
	echo "ERROR: udpxy binary not found next to this script ($UDPXY)."
	echo "       Put a udpxy binary built for your router's arch here, or"
	echo "       'opkg install udpxy' and skip the binary copy below."
else
	/etc/init.d/cqitv stop 2>/dev/null || true
	killall udpxy 2>/dev/null || true
	sleep 1
	mkdir -p /usr/bin /usr/sbin
	# Keep an existing udpxy (user may have installed a matching build via opkg);
	# only drop in the bundled one when none is present.
	if [ -x /usr/bin/udpxy ] || [ -x /usr/sbin/udpxy ]; then
		echo "Kept existing udpxy (not overwritten)"
	else
		cp "$UDPXY" /usr/bin/udpxy
		chmod +x /usr/bin/udpxy
	fi
fi

# --- plugin files ---
mkdir -p /etc/config /etc/init.d /etc/hotplug.d/iface /usr/share/cqitv /www /usr/bin
mkdir -p /www/luci-static/resources/view/cqitv /www/luci-static/resources/cqitv
mkdir -p /usr/share/luci/menu.d /usr/share/rpcd/acl.d
[ -f /etc/config/cqitv ] || cp "$FILES/etc/config/cqitv" /etc/config/cqitv

# Config completeness: LuCI saves may drop options that aren't declared in CBI.
uci -q get cqitv.main.enabled         >/dev/null 2>&1 || uci set cqitv.main.enabled='1'
uci -q get cqitv.main.mode            >/dev/null 2>&1 || uci set cqitv.main.mode='router'
uci -q get cqitv.main.port            >/dev/null 2>&1 || uci set cqitv.main.port='4022'
uci -q get cqitv.main.listen          >/dev/null 2>&1 || uci set cqitv.main.listen='0.0.0.0'
uci -q get cqitv.main.iface           >/dev/null 2>&1 || uci set cqitv.main.iface='pppoe-iptv'
uci -q get cqitv.main.iptv_interface  >/dev/null 2>&1 || uci set cqitv.main.iptv_interface='iptv'
uci -q get cqitv.main.clients         >/dev/null 2>&1 || uci set cqitv.main.clients='10'
uci -q get cqitv.main.igmp_version    >/dev/null 2>&1 || uci set cqitv.main.igmp_version='2'
uci -q get cqitv.main.playlist        >/dev/null 2>&1 || uci set cqitv.main.playlist='1'
uci -q get cqitv.main.stb_mac         >/dev/null 2>&1 || uci set cqitv.main.stb_mac=''
uci -q get cqitv.main.svc_iface       >/dev/null 2>&1 || uci set cqitv.main.svc_iface='ct-iptv-svc'
uci -q get cqitv.main.mc_iface        >/dev/null 2>&1 || uci set cqitv.main.mc_iface='ct-iptv-mc'
uci -q get cqitv.main.bridge          >/dev/null 2>&1 || uci set cqitv.main.bridge='br-iptv'
uci -q get cqitv.main.stb_port        >/dev/null 2>&1 || uci set cqitv.main.stb_port='lan2'
uci -q get cqitv.main.svc_netdev      >/dev/null 2>&1 || uci set cqitv.main.svc_netdev='luci_iptv_service_vlan'
uci -q get cqitv.main.bridge_netdev   >/dev/null 2>&1 || uci set cqitv.main.bridge_netdev='luci_iptv_bridge'
uci commit cqitv

# --- refresh plugin code, backing up any user-modified copies first ---
# Backups are timestamped and kept under /usr/share/cqitv/backup/ so an upgrade
# never silently destroys local edits to the service scripts or LuCI pages.
BK=/usr/share/cqitv/backup
backup_then_copy() {
	src=$1; dst=$2
	if [ -f "$dst" ]; then
		mkdir -p "$BK"
		cp "$dst" "$BK/$(basename "$dst").$(date +%Y%m%d%H%M%S).bak" 2>/dev/null
	fi
	cp "$src" "$dst"
}
backup_then_copy "$FILES/etc/init.d/cqitv" /etc/init.d/cqitv
backup_then_copy "$FILES/etc/hotplug.d/iface/99-cqitv" /etc/hotplug.d/iface/99-cqitv
backup_then_copy "$FILES/usr/bin/cqitv-mode" /usr/bin/cqitv-mode
# LuCI frontend: modern client-side JS view + stylesheet + menu registration
# (same relative paths in both the offline bundle and the source tree).
backup_then_copy "$FILES/www/luci-static/resources/view/cqitv/main.js" /www/luci-static/resources/view/cqitv/main.js
backup_then_copy "$FILES/www/luci-static/resources/cqitv/cqitv.css" /www/luci-static/resources/cqitv/cqitv.css
backup_then_copy "$FILES/usr/share/luci/menu.d/luci-app-cqitv.json" /usr/share/luci/menu.d/luci-app-cqitv.json
backup_then_copy "$FILES/usr/share/rpcd/acl.d/luci-app-cqitv.json" /usr/share/rpcd/acl.d/luci-app-cqitv.json
# Remove the legacy Lua CBI/controller page when upgrading: on modern LuCI it
# would register a duplicate menu entry next to the new menu.d registration.
rm -f /usr/lib/lua/luci/controller/cqitv.lua /usr/lib/lua/luci/model/cbi/cqitv.lua
# Only install the seed playlist on a fresh install. Never overwrite an
# existing channel list — that would destroy the user's real 200+ channel table
# on reinstall/firmware upgrade (a past bug). Keep theirs if present.
# The seed lives at files/usr/share/cqitv/cqitv.m3u in the offline bundle and
# at files/www/cqitv.m3u in the source tree; accept both layouts.
SEED_SRC=""
if [ -f "$FILES/usr/share/cqitv/cqitv.m3u" ]; then
	SEED_SRC="$FILES/usr/share/cqitv/cqitv.m3u"
elif [ -f "$FILES/www/cqitv.m3u" ]; then
	SEED_SRC="$FILES/www/cqitv.m3u"
fi
if [ -f /usr/share/cqitv/cqitv.m3u ]; then
	echo "Kept existing playlist /usr/share/cqitv/cqitv.m3u (not overwritten)"
elif [ -n "$SEED_SRC" ]; then
	cp "$SEED_SRC" /usr/share/cqitv/cqitv.m3u
	echo "Installed seed playlist: $(grep -c '^#EXTINF' /usr/share/cqitv/cqitv.m3u) channels"
else
	echo "WARNING: no playlist seed found in bundle"
fi

# --- keep /etc/iptv.nft across firmware upgrades (firewall bridge rules) ---
if [ -f /etc/iptv.nft ]; then
	grep -q "^/etc/iptv.nft$" /etc/sysupgrade.conf 2>/dev/null || {
		echo "/etc/iptv.nft" >> /etc/sysupgrade.conf
		echo "Added /etc/iptv.nft to sysupgrade.conf"
	}
fi

# --- enable + start ---
chmod +x /etc/init.d/cqitv /etc/hotplug.d/iface/99-cqitv /usr/bin/cqitv-mode
/etc/init.d/cqitv enable
/etc/init.d/cqitv restart
sleep 3

# --- watchdog cron: reconcile runtime drift every 5 minutes ---
CRON_FILE=/etc/crontabs/root
touch "$CRON_FILE"
if ! grep -q "cqitv-mode watchdog" "$CRON_FILE" 2>/dev/null; then
	echo "*/5 * * * * /usr/bin/cqitv-mode watchdog >/dev/null 2>&1" >> "$CRON_FILE"
	echo "Added watchdog cron (every 5 minutes)"
fi
grep -q "^/etc/crontabs/" /etc/sysupgrade.conf 2>/dev/null || \
	echo "/etc/crontabs/" >> /etc/sysupgrade.conf
/etc/init.d/cron restart 2>/dev/null

# --- clear LuCI cache ---
rm -rf /tmp/luci-* /tmp/luci-modulecache 2>/dev/null
/etc/init.d/uhttpd restart 2>/dev/null

echo "=== Installed ==="
echo "1) udpxy: $(command -v udpxy)"
ps w | grep '[u]dpxy' | head -3
echo "2) status: /usr/bin/cqitv-mode status"
echo "3) LuCI:   Services -> CQCU IPTV"
echo ""
echo "IMPORTANT: before first use, configure your ITV PPPoE dial-up in"
echo "  /etc/config/network  (username/password/VLAN/MAC are NOT shipped here),"
echo "  then set stb_mac and topology options in LuCI if they differ."
echo "Verify with:  curl -s -o /dev/null -w '%{http_code} %{size_download}\\n' \\
  http://127.0.0.1:4022/udp/<YOUR-MULTICAST-IP>:7980"
