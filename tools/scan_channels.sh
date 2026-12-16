#!/bin/sh
# Full-range multicast scan: pull each address through udpxy to find the ones
# that actually carry a stream.
# Runs on the router/ONU itself (busybox sh is enough, no bash needed).
#
# Criterion: read curl's %{size_download} with --max-time; over MIN_BYTES means live.
# Never use `timeout N curl ...` - SIGTERM prevents the -w stats from being
# printed, so all results become a false 0.
# Never scan multiple addresses in parallel - IGMP join has latency and
# concurrency causes false negatives (live channels judged as dead).
#
# All parameters can be overridden with env vars; defaults below (examples only,
# adjust for your line):
#   SCAN_NETWORK=225.0.4      first three octets of the multicast range
#   SCAN_PORT=7980            multicast port
#   SCAN_START=1 SCAN_END=254 last-octet range to scan
#   UDPXY_PORT=4022           udpxy HTTP port
#   MIN_BYTES=100000          minimum bytes to judge a channel as live
#   OUT=/tmp/channel_scan_result.txt   result file
export PATH="/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
NET="${SCAN_NETWORK:-225.0.4}"
MPORT="${SCAN_PORT:-7980}"
START="${SCAN_START:-1}"
END="${SCAN_END:-254}"
UPORT="${UDPXY_PORT:-4022}"
MIN="${MIN_BYTES:-100000}"
OUT="${OUT:-/tmp/channel_scan_result.txt}"

if ! curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$UPORT/status"; then
  echo "[!] udpxy is not running on port $UPORT; switch to router mode first"; exit 1
fi

rm -f "$OUT"
echo "scan start $(date)" > "$OUT"
n=0
i="$START"
while [ "$i" -le "$END" ]; do
  n=$((n+1))
  gp="$NET.$i:$MPORT"
  b=$(curl -s --max-time 2 -o /dev/null -w '%{size_download}' "http://127.0.0.1:$UPORT/udp/$gp")
  echo "$gp $b" >> "$OUT"
  printf '[%3d] %s %s\n' "$n" "$gp" "$b"
  i=$((i+1))
done
echo "scan done $(date)" >> "$OUT"

echo ''
echo '===== Live addresses (> '"$MIN"' bytes) ====='
awk -v min="$MIN" '$2>min && $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ {print $1}' "$OUT"
echo ''
echo '===== Summary ====='
awk -v min="$MIN" '$1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ {if ($2>min) ok++; else dead++} END {printf "live: %d  dead: %d\n", ok, dead}' "$OUT"
echo "results written to $OUT"
