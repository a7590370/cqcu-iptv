#!/usr/bin/env python3
"""对比扫描结果与现有频道表，找出「有流但不在表里」的新频道。

用法:
    python3 analyze_scan.py <扫描结果.txt> <现有频道表.m3u8> [--min-bytes 100000]

扫描结果格式：每行 "<组播地址> <字节数>"，由 tools/scan_channels.sh 生成。
频道表：标准 m3u8，脚本从中提取所有 225.0.4.x 形式的地址。
不依赖网络、不依赖任何凭据——纯本地对比。
"""
import argparse
import re
import sys
from pathlib import Path

# 只匹配组播地址（224.x–239.x），避免误抓 m3u8 URL 里的光猫 LAN IP
# 兼容两种写法：裸地址 225.0.4.74 / udpxy 形式 225.0.4.74:7980
MC_RE = re.compile(r'\b((?:22[4-9]|23[0-9])\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::(\d+))?')


def extract_mcast(text):
    """从任意文本行提取组播地址，统一成 'ip:port'（无端口则只返回 ip）。"""
    m = MC_RE.search(text)
    if not m:
        return None
    ip, port = m.group(1), m.group(2)
    return f'{ip}:{port}' if port else ip


def main():
    ap = argparse.ArgumentParser(description="对比扫描结果与频道表，找新频道")
    ap.add_argument("result", help="扫描结果文件")
    ap.add_argument("playlist", help="现有频道表 m3u8")
    ap.add_argument("--min-bytes", type=int, default=100000,
                    help="判为有流的最小字节数，默认 100000")
    args = ap.parse_args()

    result = Path(args.result)
    playlist = Path(args.playlist)
    for p in (result, playlist):
        if not p.exists():
            print("文件不存在:", p)
            return 1

    live = {}
    for line in result.read_text(encoding='utf-8', errors='replace').splitlines():
        parts = line.strip().split()
        if len(parts) < 2:
            continue
        addr = extract_mcast(parts[0])
        if not addr:
            continue
        try:
            size = int(parts[1])
        except ValueError:
            continue
        if size > args.min_bytes:
            live[addr] = size

    have = set()
    for line in playlist.read_text(encoding='utf-8-sig', errors='replace').splitlines():
        addr = extract_mcast(line)
        if addr:
            have.add(addr)

    def sortkey(addr):
        ip = addr.split(':')[0]
        try:
            return tuple(int(x) for x in ip.split('.'))
        except ValueError:
            return (0, 0, 0, 0)

    print("=" * 60)
    print(f"扫描结果：有流地址 {len(live)} 个；现有表地址 {len(have)} 个")

    unknown = {ip: sz for ip, sz in live.items() if ip not in have}
    print("\n【有流但不在现有表里】→ 可能是新频道，去查频道名：", len(unknown), "个")
    for ip in sorted(unknown, key=sortkey):
        print(f"  {ip:<16} {unknown[ip]:>10} bytes")

    missing = have - set(live)
    print("\n【表里有但本次未测到流】→ 可能临时无源/扫描窗口太短：", len(missing), "个")
    print("  " + ", ".join(sorted(missing, key=sortkey)))

    if not unknown:
        print("\n✓ 没有发现新频道，现有表已是最新。")


if __name__ == '__main__':
    sys.exit(main())
