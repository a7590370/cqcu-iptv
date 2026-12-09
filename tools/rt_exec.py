#!/usr/bin/env python3
"""通用 SSH 工具：在光猫/路由器上执行命令、上传文件、后台启动脚本。

专为 OpenWrt/PonWRT 等精简系统设计，规避以下常见坑：
  - 无 SFTP      → 用 base64 经 stdin 分块写入
  - 无 nohup     → 用 ( cmd ) & 脱离
  - openssl base64 -d 需行尾换行 → 每 76 字符切一块
  - 无 base64 命令 → 用 openssl base64 -d

凭据不写死在代码里，从环境变量读取：
  RT_HOST   设备 IP，默认 192.168.1.1
  RT_USER   用户名，默认 root
  RT_PASS   密码（必填，或命令行 --password）
  RT_PORT   SSH 端口，默认 22

用法:
  export RT_PASS='你的密码'
  # 执行命令
  python3 rt_exec.py exec 'uname -m; ps | grep udpxy'
  # 上传本地文件到远端路径
  python3 rt_exec.py put ./scan_channels.sh /tmp/scan_channels.sh
  # 后台启动（自动加 & 脱离）
  python3 rt_exec.py runbg 'sh /tmp/scan_channels.sh' /tmp/scan.log

依赖: pip install paramiko
"""
import argparse
import base64
import os
import sys

try:
    import paramiko
except ImportError:
    print("缺少 paramiko，请先 pip install paramiko")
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
    # 每 76 字符一块 + 换行，openssl base64 -d 才能正确解码
    for i in range(0, len(b64), 76):
        chunk = b64[i:i + 76]
        run(c, "printf '%s\\n' '" + chunk + "' >> " + remote + '.b64')
    out, err = run(c, f'openssl base64 -d -in {remote}.b64 -out {remote} && '
                      f'chmod +x {remote} && wc -c {remote}')
    print(out.strip(), err.strip()[:120])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['exec', 'put', 'runbg'])
    ap.add_argument('target', help='exec: 命令; put: 本地文件; runbg: 命令')
    ap.add_argument('remote', nargs='?', help='put: 远端路径; runbg: 日志文件')
    ap.add_argument('--password', default=PASS, help='SSH 密码(不建议明文，用 RT_PASS 环境变量)')
    args = ap.parse_args()

    if not args.password:
        print("请设置 RT_PASS 环境变量或 --password")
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
                print("put 需要远端路径")
                return 1
            put(c, args.target, args.remote)
        elif args.action == 'runbg':
            log = args.remote or '/tmp/scan.log'
            cmd = f'( {args.target} > {log} 2>&1 ) &'
            out, err = run(c, cmd)
            print("已在后台启动，日志:", log)
            print(out, err)
    finally:
        c.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
