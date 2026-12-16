#!/usr/bin/env python3
"""Update a single file via the GitHub REST API. The token is read from the
git credential manager, so it never lands on the command line or on disk.
Avoids rewriting the whole repo - pushes only the specified file.
Usage: python3 push_one_file.py <local-relative-path> ["commit message"]
"""
import base64
import json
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

if len(sys.argv) < 2:
    print("usage: push_one_file.py <relative-path>")
    sys.exit(1)
rel = sys.argv[1]
local = ROOT / rel
if not local.exists():
    print("file not found:", local)
    sys.exit(1)

# Read the token from the git credential manager
cred = subprocess.check_output(
    ["git", "credential", "fill"],
    input=b"protocol=https\nhost=github.com\n\n",
)
token = None
for line in cred.decode().splitlines():
    if line.startswith("password="):
        token = line.split("=", 1)[1]
        break
if not token:
    print("no token in git credential manager")
    sys.exit(1)


def api(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            out = r.read()
            return json.loads(out) if out else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {path} -> HTTP {e.code}: "
                           f"{e.read().decode('utf-8', 'replace')[:400]}")


user = api("GET", "/user")
print("Token OK:", user.get("login"))

enc = "/".join(urllib.parse.quote(s) for s in rel.split("/"))
endpoint = f"/repos/{OWNER}/{REPO}/contents/{enc}"
sha = None
try:
    sha = api("GET", endpoint).get("sha")
except RuntimeError:
    pass

message = sys.argv[2] if len(sys.argv) > 2 else f"Update {rel} via API"
body = {
    "message": message,
    "content": base64.b64encode(local.read_bytes()).decode(),
    "branch": "main",
}
if sha:
    body["sha"] = sha

result = api("PUT", endpoint, body=body)
print("Updated:", rel)
print("Commit:", result.get("commit", {}).get("sha"))
print("URL:", result.get("content", {}).get("html_url"))
