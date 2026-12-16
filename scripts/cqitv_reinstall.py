#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""cqitv 固件升级后一键重装 (PC 端运行)

背景：固件升级会清空 /etc/init.d/ 和 /usr/bin/ 下的插件脚本与 udpxy，
但 /etc/config/ 与 sysupgrade.conf 里的 201 频道表会保留。
本脚本把整个重装流程打包成一条命令：

  上传 full 包 -> MD5 校验 -> 解压 -> install.sh ->
  等待/触发 PPPoE 拨号 -> 等待 udpxy -> 验证 m3u + 拉流

用法（凭据一律走环境变量，脚本不保存密码）:
  export RT_PASS='设备SSH密码'  RT_HOST='192.168.1.1'   # RT_USER/RT_PORT 可选
  export CQITV_LOCAL_DIR='/path/to/cqcu-itv'            # 本地配置/离线包目录，默认脚本所在目录
  python cqitv_reinstall.py                 # 完整重装 + 验证
  python cqitv_reinstall.py --verify-only   # 只验证当前状态(不重装)
  python cqitv_reinstall.py --package PATH  # 指定离线包路径

  CQITV_LOCAL_DIR 目录内需放：cqitv-offline-full.tar.gz（离线包）
  和 cqitv_local.conf（本机的 ITV 拨号参数，绝不进版本库）。

依赖: paramiko (pip install paramiko)
"""
import os
import sys
import time
import base64
import hashlib
import argparse
from pathlib import Path

import paramiko

# SSH 凭据与本地文件路径一律走环境变量，脚本内不硬编码任何账号/密码/设备地址。
#   RT_HOST / RT_USER / RT_PASS / RT_PORT   设备 SSH（默认 root:root@192.168.1.1）
#   CQITV_LOCAL_DIR                         本地配置与离线包所在目录（默认脚本所在目录）
HOST = os.environ.get("RT_HOST", "192.168.1.1")
USER = os.environ.get("RT_USER", "root")
PASS = os.environ.get("RT_PASS", "")
PORT = int(os.environ.get("RT_PORT", "22"))
REMOTE = "/tmp/cqitv-offline-full.tar.gz"
BASE_DIR = Path(os.environ.get("CQITV_LOCAL_DIR", str(Path(__file__).resolve().parent)))
DEFAULT_PKG = BASE_DIR / "cqitv-offline-full.tar.gz"
LOCAL_CONF = BASE_DIR / "cqitv_local.conf"   # 含账号密码，仅本地，绝不进仓库
PROBE_IP = "225.0.4.74"   # 用来验证拉流的频道
CHUNK = 76                 # base64 行宽(openssl 解码需要换行)


class SSH:
    def __init__(self):
        if not PASS:
            print("!! 请先设置环境变量 RT_PASS（设备 SSH 密码），脚本内不保存密码")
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
    """用 base64 分块写文本文件（绕过设备无 SFTP、heredoc 转义问题）"""
    b64 = base64.b64encode(text.encode("utf-8")).decode("ascii")
    ssh.run("rm -f %s.b64" % remote_path, timeout=15)
    for i in range(0, len(b64), CHUNK):
        ssh.run("printf '%%s\\n' '%s' >> %s.b64" % (b64[i:i + CHUNK], remote_path),
                timeout=15)
    ssh.run("openssl base64 -d -in %s.b64 -out %s" % (remote_path, remote_path),
            timeout=30)


def load_local_conf():
    """读取桌面本地配置（含账号密码，仅本地，绝不进仓库）"""
    conf = {}
    if LOCAL_CONF.exists():
        for line in LOCAL_CONF.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                conf[k.strip()] = v.strip()
    return conf


def build_cqitv_conf(conf):
    """由本地配置生成 cqitv UCI 配置文件内容"""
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
    """检测并修复升级后被重置的 ITV 参数。
    cqitv 配置丢失时从本地配置重建；MAC 优先设备值、缺失则用本地兜底。"""
    banner("检查 ITV 网络参数")
    conf = load_local_conf()
    changed = False

    # 0. cqitv 配置若整个丢失（本次固件升级即此情况），先重建
    out, _ = ssh.run("uci -q get cqitv.main.mode", timeout=15)
    if out.strip() != "router":
        if conf:
            print("cqitv 配置丢失，从本地配置重建")
            _write_remote_file(ssh, build_cqitv_conf(conf), "/etc/config/cqitv")
            changed = True
        else:
            print("!! 找不到本地配置 %s，无法重建 cqitv" % LOCAL_CONF)

    # MAC 克隆：优先设备 cqitv 值，缺失则用本地配置的 STB_MAC
    out, _ = ssh.run("uci -q get cqitv.main.stb_mac", timeout=15)
    stb_mac = out.strip() or conf.get("STB_MAC", "")
    if stb_mac:
        out, _ = ssh.run(
            "uci -q get network.luci_iptv_service_vlan.macaddr", timeout=15)
        if out.strip() != stb_mac:
            print("修复 svc MAC: %s -> %s" % (out.strip() or "(缺失)", stb_mac))
            ssh.run("uci set network.luci_iptv_service_vlan.macaddr='%s'"
                    % stb_mac, timeout=15)
            changed = True
    else:
        print("注意: 设备与本地配置均无 STB MAC，跳过 MAC 修复")

    # router 布局：桥内只留 lan2 + ct-iptv-mc，svc 不进桥
    out, _ = ssh.run("uci -q get network.luci_iptv_bridge.ports", timeout=15)
    ports = out.strip()
    want = "lan2 ct-iptv-mc"
    if ports != want:
        print("修复桥端口: %s -> %s" % (ports or "(缺失)", want))
        ssh.run("uci -q delete network.luci_iptv_bridge.ports", timeout=15)
        ssh.run("uci add_list network.luci_iptv_bridge.ports=lan2", timeout=15)
        ssh.run("uci add_list network.luci_iptv_bridge.ports=ct-iptv-mc",
                timeout=15)
        changed = True

    if changed:
        ssh.run("uci commit network", timeout=15)
        ssh.run("/etc/init.d/network reload", timeout=30)
        print("网络参数已修复并提交")
    else:
        print("网络参数正常，无需修复")

    # network.iptv 若整个丢失（不保留配置升级），从本地配置自动重建
    out, _ = ssh.run("uci -q get network.iptv.proto", timeout=15)
    if out.strip() != "pppoe":
        print("network.iptv 缺失，从本地配置重建网络层")
        if not LOCAL_CONF.exists():
            print("!! 找不到本地配置 %s，无法自动恢复" % LOCAL_CONF)
            print("   需在设备上手动重建 network.iptv")
            return
        # conf 已在函数开头通过 load_local_conf() 读取
        uci_cmds = [
            # ITV 拨号接口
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
            # 业务 VLAN + 组播 VLAN（若固件默认已建则幂等重设）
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
            # br-iptv 桥（router 布局：stb_port + mc）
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

        # cqitv UCI 配置（base64 写文件，避免 uci delete 后无法凭空 set）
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
        print("网络层已重建（含拨号/VLAN/桥/MAC/cqitv 配置）")


def fix_firewall(ssh):
    """确保 fw4 放行 ITV 组播 UDP 到本机（不保留配置升级会丢这条规则）。
    UCI rule 会随防火墙 reload 保留，是 fw4 的标准持久化方式。"""
    banner("检查组播防火墙规则")
    out, _ = ssh.run(
        "uci -q get firewall.cqitv_mcast.target", timeout=15)
    if out.strip() == "ACCEPT":
        print("组播放行规则已存在，无需修复")
        return
    print("补回组播放行规则 (cqitv_mcast)")
    for opt, val in [("name", "Allow-ITV-Multicast"), ("src", "*"),
                     ("dest_ip", "224.0.0.0/4"), ("proto", "udp"),
                     ("target", "ACCEPT")]:
        ssh.run("uci set firewall.cqitv_mcast.%s='%s'" % (opt, val), timeout=15)
    ssh.run("uci commit firewall", timeout=15)
    ssh.run("/etc/init.d/firewall restart", timeout=60)
    print("组播放行规则已添加并重载防火墙")


def upload(ssh, local_path):
    """base64 分块上传(设备无 SFTP)，并做 MD5 校验"""
    data = local_path.read_bytes()
    local_md5 = hashlib.md5(data).hexdigest()
    b64 = base64.b64encode(data).decode("ascii")
    print("本地包: %d 字节, MD5=%s" % (len(data), local_md5))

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
    print("远端包: MD5=%s" % (remote_md5 or "(解析失败)"))
    if err.strip():
        print("[stderr]", err.strip())

    if remote_md5.lower() != local_md5.lower():
        raise RuntimeError("MD5 不一致! 本地=%s 远端=%s" % (local_md5, remote_md5))
    print("MD5 校验通过")


def wait_for(ssh, desc, check_cmd, expect, timeout, fix_cmd=None):
    """轮询等待条件成立；超时后可选执行一次修复命令再等"""
    print("等待 %s ..." % desc, end="", flush=True)
    deadline = time.time() + timeout
    while time.time() < deadline:
        out, _ = ssh.run(check_cmd, timeout=15)
        if expect in out:
            print(" OK")
            return True
        print(".", end="", flush=True)
        time.sleep(3)

    if fix_cmd:
        print("\n  超时，尝试修复: %s" % fix_cmd)
        ssh.run(fix_cmd, timeout=60)
        deadline = time.time() + min(timeout, 60)
        while time.time() < deadline:
            out, _ = ssh.run(check_cmd, timeout=15)
            if expect in out:
                print(" OK (修复后)")
                return True
            print(".", end="", flush=True)
            time.sleep(3)

    print(" 超时")
    return False


def verify(ssh):
    banner("最终验证")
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
    print("发布频道数      : %s" % cnt)
    ok &= cnt.isdigit() and int(cnt) >= 200

    out, _ = ssh.run(
        "ifconfig pppoe-iptv 2>/dev/null | grep -oE 'inet (addr:)?[0-9.]+' | head -1",
        timeout=15)
    addr = out.strip()
    print("ITV PPPoE 地址  : %s" % (addr or "(空)"))
    ok &= bool(addr)

    out, _ = ssh.run("ps w | grep -c '[u]dpxy'", timeout=15)
    n = out.strip().splitlines()[0] if out.strip() else "0"
    print("udpxy 进程数    : %s" % n)
    ok &= n.isdigit() and int(n) >= 1

    out, _ = ssh.run(
        ("curl -s -o /dev/null -w '%%{http_code} %%{size_download}' --max-time 6 "
         "\"http://127.0.0.1:4022/udp/%s:7980\"") % PROBE_IP, timeout=20)
    parts = out.strip().split()
    size = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    print("拉流 %-11s: %s  (%.1f MB)" % (PROBE_IP, out.strip(), size / 1024 / 1024))
    ok &= (size > 100000)

    banner("全部正常，可以看电视了" if ok else "有问题，请把上面的输出发我")
    return ok


def main():
    ap = argparse.ArgumentParser(description="cqitv 固件升级后一键重装")
    ap.add_argument("--verify-only", action="store_true",
                    help="只验证当前状态，不做任何安装/重启")
    ap.add_argument("--package", default=str(DEFAULT_PKG),
                    help="离线包路径 (默认 CQITV_LOCAL_DIR/cqitv-offline-full.tar.gz)")
    args = ap.parse_args()

    banner("cqitv 状态验证 (只读模式)" if args.verify_only
           else "cqitv 一键重装")

    try:
        ssh = SSH()
    except Exception as e:
        print("连接设备失败: %s" % e)
        print("请确认设备已开机、连着家里网络，且 RT_HOST/RT_PASS 设置正确")
        return 1

    try:
        if args.verify_only:
            return 0 if verify(ssh) else 1

        pkg = Path(args.package)
        if not pkg.exists():
            print("找不到离线包: %s" % pkg)
            return 1

        upload(ssh, pkg)

        fix_network(ssh)
        fix_firewall(ssh)

        banner("解压 + 安装")
        out, err = ssh.run(
            "cd /tmp && rm -rf cqitv-offline && "
            "tar xzf cqitv-offline-full.tar.gz && "
            "cd cqitv-offline && "
            "echo '包内频道数:' $(grep -c '^#EXTINF' files/www/cqitv.m3u) && "
            "sh install.sh", timeout=180)
        print(out, end="")
        if err.strip():
            print("[stderr]", err.strip())

        banner("等待链路起来")
        wait_for(ssh, "PPPoE 拨号",
                 "ifconfig pppoe-iptv 2>/dev/null | grep -q 'inet addr' "
                 "&& echo UP || echo DOWN",
                 "UP", 45, fix_cmd="ifup iptv")
        wait_for(ssh, "udpxy",
                 "ps w | grep -q '[u]dpxy' && echo UP || echo DOWN",
                 "UP", 45, fix_cmd="/etc/init.d/cqitv restart")

        return 0 if verify(ssh) else 1
    except Exception as e:
        print("\n出错: %s" % e)
        return 1
    finally:
        ssh.close()


if __name__ == "__main__":
    sys.exit(main())
