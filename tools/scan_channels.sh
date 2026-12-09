#!/bin/sh
# 组播全段扫描：逐个地址通过 udpxy 拉流，找出真实有流的频道地址。
# 在光猫/路由器本机上运行（busybox sh 即可，无需 bash）。
#
# 判据：curl --max-time 直接读 %{size_download}，超过 MIN_BYTES 判为有流。
# 切勿用 `timeout N curl ...`——SIGTERM 会让 -w 的统计来不及输出，全部失真为 0。
# 切勿多地址并发——IGMP join 有延迟，并发会产生假阴性（把有流误判为无流）。
#
# 所有参数用环境变量覆盖，下面是默认值（仅示例，按你的线路改）：
#   SCAN_NETWORK=225.0.4     组播网段前三段
#   SCAN_PORT=7980           组播端口
#   SCAN_START=1 SCAN_END=254 扫描的末段范围
#   UDPXY_PORT=4022          udpxy HTTP 端口
#   MIN_BYTES=100000         判为有流的最小字节数
#   OUT=/tmp/channel_scan_result.txt   结果文件
export PATH="/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
NET="${SCAN_NETWORK:-225.0.4}"
MPORT="${SCAN_PORT:-7980}"
START="${SCAN_START:-1}"
END="${SCAN_END:-254}"
UPORT="${UDPXY_PORT:-4022}"
MIN="${MIN_BYTES:-100000}"
OUT="${OUT:-/tmp/channel_scan_result.txt}"

if ! curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$UPORT/status"; then
  echo "[!] udpxy 未在 $UPORT 端口运行，请先切到 router 模式"; exit 1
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
echo '===== 有流地址 (> '"$MIN"' 字节) ====='
awk -v min="$MIN" '$2>min && $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ {print $1}' "$OUT"
echo ''
echo '===== 汇总 ====='
awk -v min="$MIN" '$1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ {if ($2>min) ok++; else dead++} END {printf "有流: %d  无流: %d\n", ok, dead}' "$OUT"
echo "结果已写入 $OUT"
