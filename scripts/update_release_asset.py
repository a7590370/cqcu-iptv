#!/usr/bin/env python3
"""Replace a Release asset via GitHub REST API; token from git credential manager.
Usage: python3 update_release_asset.py <local-file> [tag] [asset-name]
"""
import json
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

OWNER, REPO = "a7590370", "cqcu-iptv"
API = "https://api.github.com"

local = Path(sys.argv[1]) if len(sys.argv) > 1 else None
tag = sys.argv[2] if len(sys.argv) > 2 else "v1.0"
name = sys.argv[3] if len(sys.argv) > 3 else (local.name if local else "")
if not local or not local.exists():
    print("usage: update_release_asset.py <local-file> [tag] [asset-name]")
    sys.exit(1)

cred = subprocess.check_output(
    ["git", "credential", "fill"],
    input=b"protocol=https\nhost=github.com\n\n")
token = [l.split("=", 1)[1] for l in cred.decode().splitlines()
         if l.startswith("password=")][0]


def api(method, path, body=None, raw=None, ctype="application/json"):
    data = (json.dumps(body).encode() if body is not None
            else raw if raw is not None else None)
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if data is not None:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            out = r.read()
            return json.loads(out) if out else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {path} -> HTTP {e.code}: "
                           f"{e.read().decode('utf-8','replace')[:300]}")


release = api("GET", f"/repos/{OWNER}/{REPO}/releases/tags/{tag}")
print(f"Release: {release['tag_name']} (id {release['id']})")

# delete existing asset with same name
for a in release["assets"]:
    if a["name"] == name:
        print(f"Deleting old asset id {a['id']} ({a['size']} bytes)")
        api("DELETE", f"/repos/{OWNER}/{REPO}/releases/assets/{a['id']}")

# upload new
upload_url = release["upload_url"].split("{")[0]
req = urllib.request.Request(
    f"{upload_url}?name={name}", data=local.read_bytes(), method="POST")
req.add_header("Authorization", "Bearer " + token)
req.add_header("Accept", "application/vnd.github+json")
req.add_header("X-GitHub-Api-Version", "2022-11-28")
req.add_header("Content-Type", "application/octet-stream")
with urllib.request.urlopen(req, timeout=120) as r:
    asset = json.loads(r.read())
print(f"Uploaded: {asset['name']} ({asset['size']} bytes)")
print("URL:", asset["browser_download_url"])
