#!/usr/bin/env python3
"""Parse a tcpdump capture (pcap) and count packets/bytes per destination
multicast group.

This is the most precise criterion: a pcap is real captured data and is not
affected by curl/timeout accounting distortion.
Criterion: a group with >= MIN_PKTS (default 100) packets is live; only 1-2
packets are usually just an IGMP join and mean no stream.

Usage:
    python3 parse_pcap.py <capture.pcap> [--network 225.0.4] [--min-pkts 100]

Requires: Python standard library only.
"""
import argparse
import struct
import sys
from collections import defaultdict
from pathlib import Path


def main():
    ap = argparse.ArgumentParser(description="Count multicast group traffic in a pcap")
    ap.add_argument("pcap", help="tcpdump capture file")
    ap.add_argument("--network", default="225.0.4",
                    help="only count destinations on this network (first three octets), default 225.0.4")
    ap.add_argument("--min-pkts", type=int, default=100,
                    help="minimum packets to judge a group as live, default 100")
    args = ap.parse_args()

    path = Path(args.pcap)
    if not path.exists():
        print("file not found:", path)
        return 1
    data = path.read_bytes()
    magic = data[:4]
    if magic in (b'\xd4\xc3\xb2\xa1', b'\x4d\x3c\xb2\xa1'):
        endian = '<'
    elif magic in (b'\xa1\xb2\xc3\xd4', b'\xa1\xb2\x3c\x4d'):
        endian = '>'
    else:
        print("unknown pcap magic:", magic.hex())
        return 1

    network = struct.unpack(endian + 'I', data[20:24])[0]
    linkname = {0: 'NULL', 1: 'EN10MB', 9: 'PPP', 101: 'RAW',
                113: 'LINUX_SLL', 12: 'RAW2'}.get(network, str(network))
    print(f"pcap size: {len(data)} bytes | linktype: {network} {linkname}")

    off = 24
    stats = defaultdict(lambda: [0, 0, 0])  # ip -> [packets, bytes, first_ts]
    prefix = args.network + '.'
    total_pkts = 0
    while off + 16 <= len(data):
        ts_sec, ts_usec, incl_len, orig_len = struct.unpack(endian + 'IIII', data[off:off + 16])
        off += 16
        if incl_len > len(data) - off:
            break
        pkt = data[off:off + incl_len]
        off += incl_len
        total_pkts += 1

        ipoff = None
        if network == 1 and len(pkt) >= 14 and pkt[12:14] == b'\x08\x00':
            ipoff = 14
        elif network == 113 and len(pkt) >= 16 and pkt[14:16] == b'\x08\x00':
            ipoff = 16
        elif network in (101, 12):
            ipoff = 0
        elif network == 9:
            ipoff = 2
        if ipoff is None:
            for i in range(min(40, max(0, len(pkt) - 20))):
                if (pkt[i] >> 4) == 4 and (pkt[i] & 0x0f) == 5:
                    ipoff = i
                    break
        if ipoff is None or len(pkt) < ipoff + 20:
            continue
        ihl = (pkt[ipoff] & 0x0f) * 4
        if (pkt[ipoff] >> 4) != 4 or ihl < 20:
            continue
        dst = '.'.join(str(b) for b in pkt[ipoff + 16:ipoff + 20])
        if dst.startswith(prefix):
            s = stats[dst]
            s[0] += 1
            s[1] += orig_len
            if s[2] == 0:
                s[2] = ts_sec

    print(f"total packets: {total_pkts}")
    print(f"multicast groups found: {len(stats)}")
    print()
    print('%-18s %10s %14s %8s' % ('group', 'packets', 'bytes(MB)', 'live'))
    for ip in sorted(stats, key=lambda x: -stats[x][1]):
        n, b, _ = stats[ip]
        print('%-18s %10d %14.3f %8s' % (ip, n, b / 1048576.0,
                                          'YES' if n >= args.min_pkts else 'no'))

    out = path.with_suffix('').as_posix() + '_result.txt'
    with open(out, 'w', encoding='utf-8') as f:
        for ip in sorted(stats):
            n, b, _ = stats[ip]
            f.write(f'{ip} {n} {b}\n')
    print()
    print("written:", out)


if __name__ == '__main__':
    sys.exit(main())
