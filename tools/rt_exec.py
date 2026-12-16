#!/usr/bin/env python3
"""Generic SSH tool: run commands, upload files, and start background scripts
on an ONU/router.

Designed for stripped-down systems like OpenWrt/PonWRT, avoiding these pitfalls:
  - no SFTP        -> write in chunks via base64 through stdin
  - no nohup       -> detach with ( cmd ) &
  - openssl base64 -d needs trailing newlines -> split into 76-char chunks
  - no base64 command -> use openssl base64 -d

Credentials are never hardcoded; they come from env vars:
  RT_HOST   device IP, default 192.168.1.1
  RT_USER   username, default root
  RT_PASS   password (required, or pass --password)
  RT_PORT   SSH port, default 22

Usage:
  export RT_PASS='your password'
  # run a command
  python3 rt_exec.py exec 'uname -m; ps | grep udpxy'
  # upload a local file to a remote path
  python3 rt_exec.py put ./scan_channels.sh /tmp/scan_channels.sh
  # start in background (auto-adds & to detach)
  python3 rt_exec.py runbg 'sh /tmp/scan_channels.sh' /tmp/scan.log

Requires: pip install paramiko
"""
import argparse
import base64
import os
import sys

try:
    import paramiko
except ImportError:
    print("paramiko is missing; run pip install paramiko first")
    sys.exit(1)

HOST = os.environ.get('RT_HOST', '192.168.1.1')
USER = os.environ.get('RT_USER', 'root')
PORT = int(os.environ.get('RT_PORT', '22'))
PASS = os.environ.get('RT_PASS', '')


def connect(password):
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect(HOST, PORT, USER, password or PASS, timeout=15,
              allow_agent=False, look_for_keys=False)
    return c


def run(c, cmd, timeout=60):
    _, out, err = c.exec_command(cmd, timeout=timeout)
    return out.read().decode('utf-8', 'replace'), err.read().decode('utf-8', 'replace')


def put(c, local, remote):
    with open(local, 'rb') as f:
        data = f.read()
    b64 = base64.b64encode(data).decode()
    run(c, f'rm -f {remote}.b64 {remote}')
    # 76-char chunks with newlines so openssl base64 -d decodes correctly
    for i in range(0, len(b64), 76):
        chunk = b64[i:i + 76]
        run(c, "printf '%s\\n' '" + chunk + "' >> " + remote + '.b64')
    out, err = run(c, f'openssl base64 -d -in {remote}.b64 -out {remote} && '
                      f'chmod +x {remote} && wc -c {remote}')
    print(out.strip(), err.strip()[:120])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['exec', 'put', 'runbg'])
    ap.add_argument('target', help='exec: command; put: local file; runbg: command')
    ap.add_argument('remote', nargs='?', help='put: remote path; runbg: log file')
    ap.add_argument('--password', default=PASS, help='SSH password (avoid plaintext; use the RT_PASS env var)')
    args = ap.parse_args()

    if not args.password:
        print("set the RT_PASS env var or pass --password")
        return 1

    c = connect(args.password)
    try:
        if args.action == 'exec':
            out, err = run(c, args.target)
            print(out, end='')
            if err.strip():
                print("[stderr]", err, file=sys.stderr)
        elif args.action == 'put':
            if not args.remote:
                print("put needs a remote path")
                return 1
            put(c, args.target, args.remote)
        elif args.action == 'runbg':
            log = args.remote or '/tmp/scan.log'
            cmd = f'( {args.target} > {log} 2>&1 ) &'
            out, err = run(c, cmd)
            print("started in background, log:", log)
            print(out, err)
    finally:
        c.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
