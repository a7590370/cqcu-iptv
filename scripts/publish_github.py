#!/usr/bin/env python3
"""One-shot publisher: create GitHub repo, push code, upload IPK as release.

Usage (token is read from env, never stored in the repo):
    GITHUB_TOKEN=<your-token> python scripts/publish_github.py

Requires only Python 3 standard library + git on PATH.
"""
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

OWNER = "a7590370"
REPO = "cqcu-iptv"
ROOT = Path(__file__).resolve().parent.parent
IPK = ROOT / "cqitv_1.0-1_aarch64_cortex-a53.ipk"
API = "https://api.github.com"

TOKEN = os.environ.get("GITHUB_TOKEN", "").strip()
if not TOKEN:
    print("ERROR: set GITHUB_TOKEN environment variable first")
    sys.exit(1)


def api(method, path, body=None, raw=False):
    url = API + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {TOKEN}")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            out = r.read()
            return out if raw else (json.loads(out) if out else {})
    except urllib.error.HTTPError as e:
        msg = e.read().decode("utf-8", "replace")
        if e.code == 422 and "already exists" in msg.lower():
            return {"_exists": True}
        raise RuntimeError(f"{method} {path} -> HTTP {e.code}: {msg[:300]}")


def run(cmd, **kw):
    shown = " ".join(cmd).replace(TOKEN, "***REDACTED***") if TOKEN else " ".join(cmd)
    print("$", shown)
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, **kw)
    if r.stdout:
        print(r.stdout.rstrip())
    if r.returncode:
        print(r.stderr.rstrip(), file=sys.stderr)
        raise RuntimeError(f"command failed: {cmd[0]}")
    return r.stdout


def main():
    print(f"=== publish {OWNER}/{REPO} ===")

    # 1. Verify token
    user = api("GET", "/user")
    print(f"Token OK: {user.get('login')}")

    # 2. Create repo (idempotent)
    repo = api("POST", "/user/repos", {
        "name": REPO,
        "description": "OpenWrt ITV multicast-to-HTTP helper (IGMPv2 + udpxy, dual-mode, watchdog)",
        "homepage": "",
        "private": False,
        "has_issues": True,
        "has_wiki": False,
    })
    if repo.get("_exists"):
        print("Repo already exists, continuing")
        repo = api("GET", f"/repos/{OWNER}/{REPO}")
    clone_url = repo.get("clone_url") or f"https://github.com/{OWNER}/{REPO}.git"
    print(f"Repo: {repo.get('html_url', clone_url)}")

    # 3. Configure remote + push (token via extraHeader, never in .git/config)
    subprocess.run(["git", "remote", "remove", "origin"], cwd=ROOT,
                   capture_output=True)  # tolerate absent remote
    run(["git", "remote", "add", "origin", clone_url])
    auth = f"Authorization: Bearer {TOKEN}"
    run(["git", "-c", f"http.extraHeader={auth}", "push", "-u", "origin", "main"])

    # 4. Create release + upload IPK
    if IPK.exists():
        try:
            release = api("POST", f"/repos/{OWNER}/{REPO}/releases", {
                "tag_name": "v1.0",
                "name": "v1.0 - IPK installer",
                "body": "Prebuilt IPK for aarch64_cortex-a53 (includes udpxy). "
                        "Install: opkg install cqitv_1.0-1_aarch64_cortex-a53.ipk\n"
                        "Configure your own ITV PPPoE dial-up in /etc/config/network first.",
                "draft": False,
                "prerelease": False,
            })
            if release.get("_exists") or release.get("message"):
                release = api("GET", f"/repos/{OWNER}/{REPO}/releases/tags/v1.0")
            upload_url = release["upload_url"].split("{")[0]
            print(f"Release: {release.get('html_url')}")

            # raw upload with binary body
            req = urllib.request.Request(
                f"{upload_url}?name={IPK.name}", data=IPK.read_bytes(), method="POST")
            req.add_header("Authorization", f"Bearer {TOKEN}")
            req.add_header("Accept", "application/vnd.github+json")
            req.add_header("Content-Type", "application/octet-stream")
            with urllib.request.urlopen(req, timeout=60) as r:
                asset = json.loads(r.read())
            print(f"IPK uploaded: {asset.get('browser_download_url')}")
        except Exception as e:
            print(f"WARNING: release/IPK upload failed: {e}")
            print("Code is pushed; you can upload the IPK manually from the Releases page.")
    else:
        print(f"WARNING: {IPK} not found, skipped release")

    print("\n=== DONE ===")
    print(f"https://github.com/{OWNER}/{REPO}")


if __name__ == "__main__":
    main()
