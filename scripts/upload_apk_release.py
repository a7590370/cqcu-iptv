#!/usr/bin/env python3
"""Upload the built apk to a GitHub Release (for GitHub Actions).

Token comes from the GITHUB_TOKEN env var. Ensures the release/tag exists,
removes any old asset with the same name, then uploads the new one.
Usage: GITHUB_TOKEN=xxx python3 upload_apk_release.py <file> <tag>
"""
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

OWNER, REPO = "a7590370", "cqcu-iptv"
API = "https://api.github.com"
TOKEN = os.environ.get("GITHUB_TOKEN", "")

local = Path(sys.argv[1]) if len(sys.argv) > 1 else None
tag = sys.argv[2] if len(sys.argv) > 2 else "v1.0-apk"
if not local or not local.exists():
    print("usage: upload_apk_release.py <file> <tag>")
    sys.exit(1)
if not TOKEN:
    print("ERROR: GITHUB_TOKEN not set")
    sys.exit(1)


def api(method, path, body=None, raw=None, ctype="application/json"):
    data = (json.dumps(body).encode() if body is not None
            else raw if raw is not None else None)
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Authorization", "Bearer " + TOKEN)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    req.add_header("User-Agent", "cqcu-iptv-ci")
    if data is not None:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            out = r.read()
            return json.loads(out) if out else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {path} -> HTTP {e.code}: "
                           f"{e.read().decode('utf-8', 'replace')[:300]}")


# Ensure release exists
try:
    release = api("GET", f"/repos/{OWNER}/{REPO}/releases/tags/{tag}")
except RuntimeError:
    release = api("POST", f"/repos/{OWNER}/{REPO}/releases", {
        "tag_name": tag,
        "name": f"{tag} - signed apk package",
        "body": ("Signed apk-tools v3 package for aarch64_cortex-a53 "
                 "(QWRT/OpenWrt apk firmware).\n"
                 "1) Install the public key: wget -O /etc/apk/keys/cqcu-iptv.rsa.pub "
                 "https://raw.githubusercontent.com/a7590370/cqcu-iptv/main/keys/cqcu-iptv.rsa.pub\n"
                 "2) apk add cqitv-1.0-r1.apk"),
        "draft": False,
        "prerelease": False,
    })
print(f"Release: {release['tag_name']} (id {release['id']})")

name = local.name
for a in release.get("assets", []):
    if a["name"] == name:
        print(f"Deleting old asset id {a['id']}")
        api("DELETE", f"/repos/{OWNER}/{REPO}/releases/assets/{a['id']}")

upload_url = release["upload_url"].split("{")[0]
req = urllib.request.Request(
    f"{upload_url}?name={name}", data=local.read_bytes(), method="POST")
req.add_header("Authorization", "Bearer " + TOKEN)
req.add_header("Accept", "application/vnd.github+json")
req.add_header("X-GitHub-Api-Version", "2022-11-28")
req.add_header("User-Agent", "cqcu-iptv-ci")
req.add_header("Content-Type", "application/octet-stream")
with urllib.request.urlopen(req, timeout=120) as r:
    asset = json.loads(r.read())
print("Uploaded:", asset["name"], f"({asset['size']} bytes)")
print("URL:", asset["browser_download_url"])
