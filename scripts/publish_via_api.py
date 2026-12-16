#!/usr/bin/env python3
"""Publish repo content to GitHub entirely via REST API (no git push needed).

Token is read from a file whose path is given in GH_TOKEN_FILE env var,
so the token never appears in shell command lines or git config.
"""
import base64
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

OWNER = "a7590370"
REPO = "cqcu-iptv"
API = "https://api.github.com"
ROOT = Path(__file__).resolve().parent.parent
IPK = ROOT / "cqitv_1.0-1_aarch64_cortex-a53.ipk"

token_file = os.environ.get("GH_TOKEN_FILE", "")
if not token_file or not Path(token_file).exists():
    print("ERROR: set GH_TOKEN_FILE to a file containing the token")
    sys.exit(1)
TOKEN = Path(token_file).read_text(encoding="utf-8").strip()


def api(method, path, body=None, binary=None, headers=None):
    data = (json.dumps(body).encode() if body is not None
            else binary if binary is not None else None)
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Authorization", f"Bearer {TOKEN}")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if body is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            out = r.read()
            return json.loads(out) if out else {}
    except urllib.error.HTTPError as e:
        msg = e.read().decode("utf-8", "replace")
        if e.code == 422 and "already exists" in msg.lower():
            return {"_exists": True}
        raise RuntimeError(f"{method} {path} -> HTTP {e.code}: {msg[:400]}")


def main():
    print("=== publish via API ===")
    user = api("GET", "/user")
    print(f"Token OK: {user.get('login')}")

    repo = api("GET", f"/repos/{OWNER}/{REPO}")
    print(f"Repo: {repo.get('html_url')}")

    # --- upload every tracked file via Contents API ---
    # core.quotepath=false: avoid Chinese filenames being escaped as
    # "docs/\346\212..." which would cause API 404 errors
    files = subprocess.check_output(
        ["git", "-c", "core.quotepath=false", "ls-files", "-z"],
        cwd=ROOT, text=True).split("\0")
    files = [f for f in files if f]
    print(f"Uploading {len(files)} files ...")
    for rel in files:
        p = ROOT / rel
        if not p.exists():
            print(f"  SKIP (missing) {rel}")
            continue
        content = base64.b64encode(p.read_bytes()).decode()
        # URL-encode each path segment (handles Chinese/non-ASCII filenames)
        enc = "/".join(urllib.parse.quote(seg) for seg in rel.split("/"))
        # check if file already exists to get its sha (for update)
        sha = None
        try:
            existing = api("GET", f"/repos/{OWNER}/{REPO}/contents/{enc}")
            sha = existing.get("sha")
        except RuntimeError:
            pass
        body = {
            "message": f"Add {rel}",
            "content": content,
            "branch": "main",
        }
        if sha:
            body["sha"] = sha
        api("PUT", f"/repos/{OWNER}/{REPO}/contents/{enc}", body=body)
        print(f"  OK {rel}")

    # --- release + IPK ---
    if IPK.exists():
        try:
            release = api("POST", f"/repos/{OWNER}/{REPO}/releases", {
                "tag_name": "v1.0",
                "name": "v1.0 - IPK installer",
                "body": ("Prebuilt IPK for aarch64_cortex-a53 (includes udpxy).\n"
                         "Install: opkg install cqitv_1.0-1_aarch64_cortex-a53.ipk\n"
                         "Configure your own ITV PPPoE dial-up first."),
                "draft": False,
                "prerelease": False,
            })
            if release.get("_exists") or release.get("message"):
                release = api("GET", f"/repos/{OWNER}/{REPO}/releases/tags/v1.0")
            upload_url = release["upload_url"].split("{")[0]
            print(f"Release: {release.get('html_url')}")
            req = urllib.request.Request(
                f"{upload_url}?name={IPK.name}",
                data=IPK.read_bytes(), method="POST")
            req.add_header("Authorization", f"Bearer {TOKEN}")
            req.add_header("Accept", "application/vnd.github+json")
            req.add_header("Content-Type", "application/octet-stream")
            with urllib.request.urlopen(req, timeout=120) as r:
                asset = json.loads(r.read())
            print(f"IPK uploaded: {asset.get('browser_download_url')}")
        except Exception as e:
            print(f"WARNING: release/IPK upload failed: {e}")

    print("\n=== DONE ===")
    print(f"https://github.com/{OWNER}/{REPO}")


if __name__ == "__main__":
    main()
