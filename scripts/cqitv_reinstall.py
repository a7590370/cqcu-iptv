#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""cqitv one-click reinstall after a firmware upgrade (runs on PC)

Background: a firmware upgrade wipes the plugin scripts under /etc/init.d/ and
/usr/bin/ along with udpxy, but /etc/config/ and the 201-channel playlist in
sysupgrade.conf survive. This script wraps the whole reinstall into one command:

  upload full package -> MD5 check -> extract -> install.sh ->
  wait/trigger PPPoE dial -> wait for udpxy -> verify m3u + stream

Usage (credentials always via env vars; the script never stores passwords):
  export RT_PASS='device SSH password'  RT_HOST='192.168.1.1'   # RT_USER/RT_PORT optional
  export CQITV_LOCAL_DIR='/path/to/cqcu-itv'            # local config/package dir, defaults to script dir
  python cqitv_reinstall.py                 # full reinstall + verify
  python cqitv_reinstall.py --verify-only   # verify current state only (no reinstall)
  python cqitv_reinstall.py --package PATH  # specify an offline package path

  CQITV_LOCAL_DIR must contain cqitv-offline-full.tar.gz (offline package)
  and cqitv_local.conf (local ITV dial parameters, never committed).

Requires: paramiko (pip install paramiko)
"""
import os
import sys
import time
import base64
import hashlib
import argparse
from pathlib import Path

import paramiko

# SSH credentials and local paths always come from env vars; no account,
# password or device address is hardcoded in this script.
#   RT_HOST / RT_USER / RT_PASS / RT_PORT   device SSH (default root:root@192.168.1.1)
#   CQITV_LOCAL_DIR                        local config/package dir (default script dir)
HOST = os.environ.get("RT_HOST", "192.168.1.1")
USER = os.environ.get("RT_USER", "root")
PASS = os.environ.get("RT_PASS", "")
PORT = int(os.environ.get("RT_PORT", "22"))
REMOTE = "/tmp/cqitv-offline-full.tar.gz"
BASE_DIR = Path(os.environ.get("CQITV_LOCAL_DIR", str(Path(__file__).resolve().parent)))
DEFAULT_PKG = BASE_DIR / "cqitv-offline-full.tar.gz"
LOCAL_CONF = BASE_DIR / "cqitv_local.conf"   # contains credentials, local only, never committed
PROBE_IP = "225.0.4.74"   # channel used to verify streaming
CHUNK = 76                 # base64 line width (openssl needs line breaks to decode)


class SSH:
    def __init__(self):
        if not PASS:
            print("!! set env var RT_PASS (device SSH password) first; the script never saves passwords")
            sys.exit(2)
        self.c = paramiko.SSHClient()
        self.c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        self.c.connect(HOST, PORT, USER, PASS, timeout=15,
                       allow_agent=False, look_for_keys=False)

    def run(self, cmd, timeout=120):
        _, stdout, stderr = self.c.exec_command(cmd, timeout=timeout)
        out = stdout.read().decode("utf-8", "replace")
        err = stderr.read().decode("utf-8", "replace")
        return out, err

    def close(self):
        self.c.close()


def banner(msg):
    print("\n" + "=" * 60)
    print("  " + msg)
    print("=" * 60)


def _write_remote_file(ssh, text, remote_path):
    """Write a text file in base64 chunks (device has no SFTP; heredoc escaping issues)."""
    b64 = base64.b64encode(text.encode("utf-8")).decode("ascii")
    ssh.run("rm -f %s.b64" % remote_path, timeout=15)
    for i in range(0, len(b64), CHUNK):
        ssh.run("printf '%%s\\n' '%s' >> %s.b64" % (b64[i:i + CHUNK], remote_path),
                timeout=15)
    ssh.run("openssl base64 -d -in %s.b64 -out %s" % (remote_path, remote_path),
            timeout=30)


def load_local_conf():
    """Read the local config (contains credentials; local only, never committed)."""
    conf = {}
    if LOCAL_CONF.exists():
        for line in LOCAL_CONF.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                conf[k.strip()] = v.strip()
    return conf


def build_cqitv_conf(conf):
    """Build the cqitv UCI config content from the local config."""
    return (
        "config cqitv main\n"
        "\toption enabled 1\n\toption mode router\n"
        "\toption listen 0.0.0.0\n\toption port 4022\n"
        "\toption iface pppoe-iptv\n\toption iptv_interface iptv\n"
        "\toption clients 10\n\toption igmp_version 2\n"
        "\toption playlist 1\n"
        "\toption stb_mac %s\n" % conf["STB_MAC"] +
        "\toption svc_iface %s\n" % conf["SVC_IFACE"] +
        "\toption mc_iface %s\n" % conf["MC_IFACE"] +
        "\toption bridge %s\n" % conf["BRIDGE"] +
        "\toption stb_port %s\n" % conf["STB_PORT"] +
        "\toption svc_netdev luci_iptv_service_vlan\n"
        "\toption bridge_netdev luci_iptv_bridge\n"
    )


def fix_network(ssh):
    """Detect and repair ITV parameters reset by the upgrade.
    Rebuild cqitv config from the local config if lost; prefer the device's
    MAC value, falling back to the local one."""
    banner("Checking ITV network parameters")
    conf = load_local_conf()
    changed = False

    # 0. If the whole cqitv config is gone (as in this upgrade), rebuild first
    out, _ = ssh.run("uci -q get cqitv.main.mode", timeout=15)
    if out.strip() != "router":
        if conf:
            print("cqitv config missing, rebuilding from local config")
            _write_remote_file(ssh, build_cqitv_conf(conf), "/etc/config/cqitv")
            changed = True
        else:
            print("!! local config %s not found, cannot rebuild cqitv" % LOCAL_CONF)

    # MAC cloning: prefer the device's cqitv value, fall back to local STB_MAC
    out, _ = ssh.run("uci -q get cqitv.main.stb_mac", timeout=15)
    stb_mac = out.strip() or conf.get("STB_MAC", "")
    if stb_mac:
        out, _ = ssh.run(
            "uci -q get network.luci_iptv_service_vlan.macaddr", timeout=15)
        if out.strip() != stb_mac:
            print("fix svc MAC: %s -> %s" % (out.strip() or "(missing)", stb_mac))
            ssh.run("uci set network.luci_iptv_service_vlan.macaddr='%s'"
                    % stb_mac, timeout=15)
            changed = True
    else:
        print("note: no STB MAC on device or in local config, skipping MAC fix")

    # router layout: bridge holds only lan2 + ct-iptv-mc, svc stays out
    out, _ = ssh.run("uci -q get network.luci_iptv_bridge.ports", timeout=15)
    ports = out.strip()
    want = "lan2 ct-iptv-mc"
    if ports != want:
        print("fix bridge ports: %s -> %s" % (ports or "(missing)", want))
        ssh.run("uci -q delete network.luci_iptv_bridge.ports", timeout=15)
        ssh.run("uci add_list network.luci_iptv_bridge.ports=lan2", timeout=15)
        ssh.run("uci add_list network.luci_iptv_bridge.ports=ct-iptv-mc",
                timeout=15)
        changed = True

    if changed:
        ssh.run("uci commit network", timeout=15)
        ssh.run("/etc/init.d/network reload", timeout=30)
        print("network settings fixed and committed")
    else:
        print("network settings OK, no fix needed")

    # If network.iptv is gone entirely (upgrade without keeping config), rebuild
    out, _ = ssh.run("uci -q get network.iptv.proto", timeout=15)
    if out.strip() != "pppoe":
        print("network.iptv missing, rebuilding network layer from local config")
        if not LOCAL_CONF.exists():
            print("!! local config %s not found, cannot auto-recover" % LOCAL_CONF)
            print("   rebuild network.iptv manually on the device")
            return
        # conf was already loaded via load_local_conf() at the top of the function
        uci_cmds = [
            # ITV dial interface
            "uci -q delete network.iptv",
            "uci set network.iptv=interface",
            "uci set network.iptv.proto=pppoe",
            "uci set network.iptv.username='%s'" % conf["ITV_USER"],
            "uci set network.iptv.password='%s'" % conf["ITV_PASS"],
            "uci set network.iptv.device='%s'" % conf["SVC_IFACE"],
            "uci set network.iptv.ipv6=auto",
            "uci set network.iptv.norelease=1",
            "uci set network.iptv.metric=20",
            "uci set network.iptv.defaultroute=0",
            "uci set network.iptv.peerdns=0",
            "uci set network.iptv.force_igmp_version=2",
            # service VLAN + multicast VLAN (idempotent re-set if firmware already created them)
            "uci -q delete network.luci_iptv_service_vlan",
            "uci set network.luci_iptv_service_vlan=device",
            "uci set network.luci_iptv_service_vlan.type=8021q",
            "uci set network.luci_iptv_service_vlan.ifname=pon0",
            "uci set network.luci_iptv_service_vlan.vid='%s'" % conf["SVC_VID"],
            "uci set network.luci_iptv_service_vlan.name='%s'" % conf["SVC_IFACE"],
            "uci set network.luci_iptv_service_vlan.macaddr='%s'" % conf["STB_MAC"],
            "uci -q delete network.luci_iptv_multicast_vlan",
            "uci set network.luci_iptv_multicast_vlan=device",
            "uci set network.luci_iptv_multicast_vlan.type=8021q",
            "uci set network.luci_iptv_multicast_vlan.ifname=pon0",
            "uci set network.luci_iptv_multicast_vlan.vid='%s'" % conf["MC_VID"],
            "uci set network.luci_iptv_multicast_vlan.name='%s'" % conf["MC_IFACE"],
            # br-iptv bridge (router layout: stb_port + mc)
            "uci -q delete network.luci_iptv_bridge",
            "uci set network.luci_iptv_bridge=device",
            "uci set network.luci_iptv_bridge.type=bridge",
            "uci set network.luci_iptv_bridge.name='%s'" % conf["BRIDGE"],
            "uci set network.luci_iptv_bridge.stp=0",
            "uci set network.luci_iptv_bridge.igmp_snooping=0",
            "uci add_list network.luci_iptv_bridge.ports='%s'" % conf["STB_PORT"],
            "uci add_list network.luci_iptv_bridge.ports='%s'" % conf["MC_IFACE"],
            "uci commit network",
        ]
        ssh.run(" ; ".join(uci_cmds), timeout=60)

        # cqitv UCI config (write the file via base64; uci cannot set after delete)
        cq_cfg = (
            "config cqitv main\n"
            "\toption enabled 1\n\toption mode router\n"
            "\toption listen 0.0.0.0\n\toption port 4022\n"
            "\toption iface pppoe-iptv\n\toption iptv_interface iptv\n"
            "\toption clients 10\n\toption igmp_version 2\n"
            "\toption playlist 1\n"
            "\toption stb_mac %s\n" % conf["STB_MAC"] +
            "\toption svc_iface %s\n" % conf["SVC_IFACE"] +
            "\toption mc_iface %s\n" % conf["MC_IFACE"] +
            "\toption bridge %s\n" % conf["BRIDGE"] +
            "\toption stb_port %s\n" % conf["STB_PORT"] +
            "\toption svc_netdev luci_iptv_service_vlan\n"
            "\toption bridge_netdev luci_iptv_bridge\n"
        )
        _write_remote_file(ssh, cq_cfg, "/etc/config/cqitv")
        ssh.run("/etc/init.d/network reload", timeout=30)
        print("network layer rebuilt (dial/VLAN/bridge/MAC/cqitv config)")


def fix_firewall(ssh):
    """Make sure fw4 allows ITV multicast UDP to the device (an upgrade without
    keeping config drops this rule). A UCI rule survives firewall reloads and
    is the standard persistent way to do this with fw4."""
    banner("Checking multicast firewall rule")
    out, _ = ssh.run(
        "uci -q get firewall.cqitv_mcast.target", timeout=15)
    if out.strip() == "ACCEPT":
        print("multicast allow rule already present, no fix needed")
        return
    print("re-adding multicast allow rule (cqitv_mcast)")
    for opt, val in [("name", "Allow-ITV-Multicast"), ("src", "*"),
                     ("dest_ip", "224.0.0.0/4"), ("proto", "udp"),
                     ("target", "ACCEPT")]:
        ssh.run("uci set firewall.cqitv_mcast.%s='%s'" % (opt, val), timeout=15)
    ssh.run("uci commit firewall", timeout=15)
    ssh.run("/etc/init.d/firewall restart", timeout=60)
    print("multicast allow rule added and firewall reloaded")


def upload(ssh, local_path):
    """Upload in base64 chunks (device has no SFTP), with an MD5 check."""
    data = local_path.read_bytes()
    local_md5 = hashlib.md5(data).hexdigest()
    b64 = base64.b64encode(data).decode("ascii")
    print("local package: %d bytes, MD5=%s" % (len(data), local_md5))

    ssh.run("rm -f %s.b64 %s" % (REMOTE, REMOTE))
    for i in range(0, len(b64), CHUNK):
        chunk = b64[i:i + CHUNK]
        ssh.run("printf '%%s\\n' '%s' >> %s.b64" % (chunk, REMOTE), timeout=15)

    out, err = ssh.run(
        "openssl base64 -d -in %s.b64 -out %s && "
        "wc -c < %s && md5sum %s" % (REMOTE, REMOTE, REMOTE, REMOTE),
        timeout=60)
    remote_md5 = ""
    for line in out.strip().splitlines():
        parts = line.split()
        if len(parts) >= 2 and len(parts[0]) == 32:
            remote_md5 = parts[0]
            break
    print("remote package: MD5=%s" % (remote_md5 or "(parse failed)"))
    if err.strip():
        print("[stderr]", err.strip())

    if remote_md5.lower() != local_md5.lower():
        raise RuntimeError("MD5 mismatch! local=%s remote=%s" % (local_md5, remote_md5))
    print("MD5 check passed")


def wait_for(ssh, desc, check_cmd, expect, timeout, fix_cmd=None):
    """Poll until a condition holds; optionally run one fix command on timeout."""
    print("waiting for %s ..." % desc, end="", flush=True)
    deadline = time.time() + timeout
    while time.time() < deadline:
        out, _ = ssh.run(check_cmd, timeout=15)
        if expect in out:
            print(" OK")
            return True
        print(".", end="", flush=True)
        time.sleep(3)

    if fix_cmd:
        print("\n  timeout, trying fix: %s" % fix_cmd)
        ssh.run(fix_cmd, timeout=60)
        deadline = time.time() + min(timeout, 60)
        while time.time() < deadline:
            out, _ = ssh.run(check_cmd, timeout=15)
            if expect in out:
                print(" OK (after fix)")
                return True
            print(".", end="", flush=True)
            time.sleep(3)

    print(" timeout")
    return False


def verify(ssh):
    banner("Final verification")
    ok = True

    out, _ = ssh.run(
        "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1/cqitv.m3u",
        timeout=20)
    code = out.strip()
    print("m3u HTTP        : %s" % code)
    ok &= (code == "200")

    out, _ = ssh.run(
        "grep -c '^#EXTINF' /www/cqitv.m3u 2>/dev/null || echo 0", timeout=15)
    cnt = out.strip().splitlines()[0] if out.strip() else "0"
    print("published channels : %s" % cnt)
    ok &= cnt.isdigit() and int(cnt) >= 200

    out, _ = ssh.run(
        "ifconfig pppoe-iptv 2>/dev/null | grep -oE 'inet (addr:)?[0-9.]+' | head -1",
        timeout=15)
    addr = out.strip()
    print("ITV PPPoE address : %s" % (addr or "(empty)"))
    ok &= bool(addr)

    out, _ = ssh.run("ps w | grep -c '[u]dpxy'", timeout=15)
    n = out.strip().splitlines()[0] if out.strip() else "0"
    print("udpxy processes   : %s" % n)
    ok &= n.isdigit() and int(n) >= 1

    out, _ = ssh.run(
        ("curl -s -o /dev/null -w '%%{http_code} %%{size_download}' --max-time 6 "
         "\"http://127.0.0.1:4022/udp/%s:7980\"") % PROBE_IP, timeout=20)
    parts = out.strip().split()
    size = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    print("stream %-11s: %s  (%.1f MB)" % (PROBE_IP, out.strip(), size / 1024 / 1024))
    ok &= (size > 100000)

    banner("ALL OK - ready to watch" if ok else "PROBLEM - please send the output above")
    return ok


def main():
    ap = argparse.ArgumentParser(description="cqitv one-click reinstall after firmware upgrade")
    ap.add_argument("--verify-only", action="store_true",
                    help="verify current state only; no install/reboot")
    ap.add_argument("--package", default=str(DEFAULT_PKG),
                    help="offline package path (default CQITV_LOCAL_DIR/cqitv-offline-full.tar.gz)")
    args = ap.parse_args()

    banner("cqitv status verification (read-only)" if args.verify_only
           else "cqitv one-click reinstall")

    try:
        ssh = SSH()
    except Exception as e:
        print("failed to connect to device: %s" % e)
        print("make sure the device is on, connected to the network, and RT_HOST/RT_PASS are correct")
        return 1

    try:
        if args.verify_only:
            return 0 if verify(ssh) else 1

        pkg = Path(args.package)
        if not pkg.exists():
            print("offline package not found: %s" % pkg)
            return 1

        upload(ssh, pkg)

        fix_network(ssh)
        fix_firewall(ssh)

        banner("extract + install")
        out, err = ssh.run(
            "cd /tmp && rm -rf cqitv-offline && "
            "tar xzf cqitv-offline-full.tar.gz && "
            "cd cqitv-offline && "
            "echo 'channels in package:' $(grep -c '^#EXTINF' files/usr/share/cqitv/cqitv.m3u "
            "2>/dev/null || echo 0) && "
            "sh install.sh", timeout=180)
        print(out, end="")
        if err.strip():
            print("[stderr]", err.strip())

        banner("waiting for link to come up")
        wait_for(ssh, "PPPoE dial",
                 "ifconfig pppoe-iptv 2>/dev/null | grep -q 'inet addr' "
                 "&& echo UP || echo DOWN",
                 "UP", 45, fix_cmd="ifup iptv")
        wait_for(ssh, "udpxy",
                 "ps w | grep -q '[u]dpxy' && echo UP || echo DOWN",
                 "UP", 45, fix_cmd="/etc/init.d/cqitv restart")

        return 0 if verify(ssh) else 1
    except Exception as e:
        print("\nerror: %s" % e)
        return 1
    finally:
        ssh.close()


if __name__ == "__main__":
    sys.exit(main())
