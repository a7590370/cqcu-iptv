# cqcu-iptv

**PonWRT 光猫路由一体机上的 ITV 组播转 HTTP 助手：PPPoE 独立拨号 · IGMPv2 · udpxy · 机顶盒/光猫双模切换 · 开机自愈。**

> **适用设备**：OpenWrt / PonWRT 光猫路由一体机（`aarch64_cortex-a53`），按实际接口名调整配置即可。

很多运营商 IPTV 走**独立的 PPPoE 拨号线路**，组播流只能在光猫这一侧收到，手机、电脑、电视等局域网设备没法直接播组播地址。这个插件把 ITV 组播通过 [udpxy](https://www.udpxy.com/) 转成普通 HTTP 单播（`http://光猫LAN_IP:4022/udp/组播地址:端口`），任何通用播放器（VLC / PotPlayer / nPlayer / 手机 IPTV App）连家里 WiFi 就能看。

它同时解决了一个现实问题：**机顶盒和光猫共用同一条 ITV 拨号会话**（同一个 MAC、同时只能一个拨号）。插件提供两种互斥模式和一键切换，并带 watchdog 定时校准，重启、重拨、网络 reload 之后都能自愈。

```
# 装好之后，局域网里（光猫 LAN 口）：
$ curl -s -o /dev/null -w '%{http_code} %{size_download}\n' \
    http://192.168.1.1:4022/udp/239.1.2.3:1234
200 8746136      # 有数据，通了
```

> 本项目**不内置任何账号、密码、MAC、VLAN ID 或频道地址**。这些都是运营商/账号/线路相关的，必须由你自己填写——既是为了你的账号安全，也是因为这个项目本来就得按你的网络拓扑配置。

---

## 它是怎么工作的

运营商 ITV 通常是这样一条链路：**PON 上行口（`pon0`）→ VLAN 子接口 → PPPoE 拨号 → 组播流**。在光猫路由一体机上，光猫拨号和路由转发是同一台设备，这些环节都在机内完成。关键坑有三个，插件逐一处理：

```
1. MAC 绑定      BRAS 按机顶盒 MAC 绑定 ITV 会话 → 光猫代拨必须克隆机顶盒 MAC
2. IGMP 版本     运营商交换机常只认 IGMPv2，v3 join 无响应 → 强制 v2
3. 桥/PADO 冲突  PPPoE 口若在桥内，桥会吞掉 PADO 导致拨号卡死 → router 模式移出桥
```

**双模式互斥**（共用同一条会话，同时只能一个拨号）：

| 模式 | 谁拨 ITV | 桥成员 | udpxy | 用途 |
|---|---|---|---|---|
| `router` | 光猫一体机（克隆机顶盒 MAC） | svc **不在**桥内 | 运行 | 电脑/手机/电视看 IPTV |
| `stb` | 运营商机顶盒 | svc **在**桥内 | 停止 | 用运营商机顶盒看电视 |

**三层自愈**：
- `init.d` 启动时按配置态修复桥成员、MAC、udpxy
- hotplug 在 ITV 口 `ifup` 时重启插件
- cron 每 5 分钟跑 `cqitv-mode watchdog`，检测运行状态漂移并自动收敛

---

## 安装

### 方式 0a：新固件（apk 包管理，aarch64_cortex-a53）

QWRT / OpenWrt 新版已全面转向 `apk`，旧的 `.ipk` 无法用 `opkg` 安装。Releases 的 `v1.0-apk` 提供了**已签名**的 apk-tools v3 包 `cqitv-1.0-r1.apk`（含 udpxy 二进制），由 GitHub Actions 用 Alpine 容器自动构建签名：

**直接下载**：https://github.com/a7590370/cqcu-iptv/releases/download/v1.0-apk/cqitv-1.0-r1.apk

安装前先把本项目的**签名公钥**装到设备（这样以后升级本项目的包都能通过签名校验）：

```bash
# 在光猫上执行
mkdir -p /etc/apk/keys
wget -O /etc/apk/keys/cqcu-iptv.rsa.pub \
  https://raw.githubusercontent.com/a7590370/cqcu-iptv/main/keys/cqcu-iptv.rsa.pub
# 传到 /tmp 后安装
scp cqitv-1.0-r1.apk root@192.168.1.1:/tmp/
ssh root@192.168.1.1
apk add /tmp/cqitv-1.0-r1.apk
```

> 若临时只想验证、不想装公钥：`apk add --allow-untrusted /tmp/cqitv-1.0-r1.apk`。

apk 包会在安装后自动启用开机自启并启动服务。装完仍需按下面的「配置」章节填你的 ITV 拨号参数。频道表 `/etc/config/cqitv` 与 `/usr/share/cqitv/cqitv.m3u` 已声明为配置文件，升级时会保留你自己改过的版本。

> 想自己重新构建签名 apk：`scripts/build_apk.sh` 需在 Alpine 3.23+ 容器里跑（用到 `apk mkpkg` / `--sign-key`）；私钥通过环境变量 `APK_SIGNING_KEY` 或本地 `keys/cqcu-iptv.rsa` 提供，私钥不入库。`.github/workflows/build-apk.yml` 是现成的 CI 配置。

### 方式 0：直接装 IPK（老固件 / opkg，aarch64_cortex-a53）

Releases 页提供了预编译的 `cqitv_1.0-1_aarch64_cortex-a53.ipk`（含 udpxy 二进制），适用于 `aarch64_cortex-a53` 架构的 OpenWrt / PonWRT 光猫路由一体机：

**直接下载**：https://github.com/a7590370/cqcu-iptv/releases/download/v1.0/cqitv_1.0-1_aarch64_cortex-a53.ipk

下载后（下面 IP 换成你光猫的 LAN 地址）：

```bash
# 网页上传到光猫 /tmp，或：
scp cqitv_1.0-1_aarch64_cortex-a53.ipk root@192.168.1.1:/tmp/
ssh root@192.168.1.1
opkg install /tmp/cqitv_1.0-1_aarch64_cortex-a53.ipk
```

装完仍需按下面的「配置」章节填你的 ITV 拨号参数。**注意**：IPK 内的频道表只是格式示例。IPK 已把 `/etc/config/cqitv` 和频道表声明为 conffiles，opkg 升级时会保留你自己改过的版本；离线安装器 `install.sh` 同样不会覆盖已存在的配置和频道表，覆盖旧版插件代码前会先备份到 `/usr/share/cqitv/backup/`。但首次安装前仍建议备份你自己的频道表，以防万一。

其它架构请自己编 IPK：`python3 scripts/build_ipk.py`（改脚本里的 `ARCH`，并放好对应架构的 `scripts/udpxy`）。

### 方式 A：PonWRT / OpenWrt 源码编译（标准）

把本仓库放到 `package/cqitv/`（或把你克隆的目录软链过去），然后用 PonWRT 的 SDK 编译：

```bash
make menuconfig      # Multimedia -> cqitv，选中
make -j$(nproc)
# 镜像里即包含 cqitv + 依赖 udpxy
```

### 方式 B：离线安装（无网络 / 无 opkg）

先在光猫上装好 udpxy 并取出二进制（或从同架构机器拿一个）：

```bash
opkg update && opkg install udpxy
scp root@光猫:/usr/bin/udpxy ./scripts/udpxy
sh scripts/make_offline_package.sh     # 生成 cqitv-offline.tar.gz
```

把 `cqitv-offline.tar.gz` 传到光猫：

```bash
scp cqitv-offline.tar.gz root@192.168.1.1:/tmp/
ssh root@192.168.1.1
cd /tmp && tar -xzf cqitv-offline.tar.gz
cd cqitv-offline
sh install.sh            # 安装或升级（现有配置/频道表自动保留，插件代码覆盖前会备份）
```

安装器只负责装文件、启用自启、加 watchdog 定时任务——**不会写任何账号密码**。

> **新固件改用 `apk` 包管理（如转向 apk 的 QWRT/OpenWrt）**：旧的 `.ipk` 无法用 `opkg` 安装，且离线包不依赖包管理器，因此**新固件直接用上面的离线包方式安装即可**（`tar` 解压 + `install.sh`，与包管理器无关）。`.ipk` 仍保留在 Releases 供老固件使用，两种安装包并存。

固件升级后插件脚本会丢失，可配合 `scripts/cqitv_reinstall.py` 一键重装（上传离线包 → 校验 → 恢复配置 → 验证拉流）。该脚本凭据走环境变量（`RT_PASS` 等），不保存密码：

```bash
export RT_PASS='<router-ssh-password>' RT_HOST='192.168.1.1'
export CQITV_LOCAL_DIR='/path/to/cqcu-itv'
python3 scripts/cqitv_reinstall.py --verify-only
```

---

## 配置

### 1. 配 ITV 拨号（必须，手动）

参照 [`config.example.network`](config.example.network)，把 ITV 的 PPPoE 接口、VLAN、桥接配置追加到 `/etc/config/network`。需要填：

| 参数 | 来源 |
|---|---|
| 用户名 / 密码 | 你的 ITV 开户信息（装维单子 / 光猫 / 机顶盒） |
| 业务 VLAN ID / 组播 VLAN ID | 运营商分配，抓包或问装维 |
| 机顶盒 MAC | 机顶盒背面标签 / 系统信息 / 抓包 |
| PON 上行口设备名 | 光猫一体机通常是 `pon0`，以实际 network 配置为准 |

**没有账号绑定就能拨号为前提**；如果 BRAS 严格绑定机顶盒 MAC，务必配 `macaddr` 为机顶盒 MAC。

### 2. 配插件（LuCI 或 UCI）

 LuCI：`服务 -> CQCU IPTV`，图形界面改；或直接改 `/etc/config/cqitv`：

```bash
config cqitv 'main'
	option enabled '1'
	option mode 'router'             # router=光猫代拨/udpxy 模式 / stb=机顶盒直连
	option port '4022'
	option iface 'pppoe-iptv'        # udpxy -m 的组播接口
	option iptv_interface 'iptv'     # /etc/config/network 里的 ITV 接口
	option stb_mac 'aa:bb:cc:dd:ee:ff'   # 你的机顶盒 MAC
	option svc_iface 'ct-iptv-svc'   # ITV VLAN 子接口
	option mc_iface 'ct-iptv-mc'     # 组播 VLAN 子接口
	option bridge 'br-iptv'          # ITV 桥
	option stb_port 'lan2'           # 接机顶盒的 LAN 口
	option svc_netdev 'luci_iptv_service_vlan'   # network 里的 device 段名
	option bridge_netdev 'luci_iptv_bridge'
```

拓扑参数（接口名、桥名、LAN 口、device 段名）按你的实际网络改；默认是一套常见命名。

### 3. 频道列表（可选）

`playlist=1` 时，把你的 m3u 放到 `/usr/share/cqitv/cqitv.m3u`，插件会在 `/www/cqitv.m3u` **不存在时**才用它生成一份发布副本，局域网可访问 `http://光猫IP/cqitv.m3u`。已经放在 `/www/cqitv.m3u` 的真实频道表不会被覆盖（重启、重装、升级都不会）；三处安装包也都不再打 `/www` 占位副本，只带 `/usr/share` 的格式示例。仓库里只放了一个**格式示例**，不含真实频道——你的频道地址要从运营商渠道自己获取。

格式：

```
#EXTM3U
#EXTINF:-1,示例频道
http://192.168.1.1:4022/udp/239.1.2.3:1234
```

---

## 用法

（下面 IP 换成你光猫的 LAN 地址）

```bash
/etc/init.d/cqitv start|stop|restart          # 服务控制
/usr/bin/cqitv-mode status                    # 查看当前模式/拨号/udpxy 状态
/usr/bin/cqitv-mode router                    # 切 udpxy 模式（看 IPTV）
/usr/bin/cqitv-mode stb                       # 切机顶盒直连（看电视，之后重启机顶盒）
/etc/init.d/cqitv restartitv                  # 重拨 ITV 口并重起 udpxy
curl -s http://192.168.1.1:4022/status        # udpxy 状态页
```

切换 `stb` 模式后**要重启机顶盒**等它重新拨号；BRAS 会话冷却时可能要等 3-5 分钟。

---

## 排错

| 现象 | 原因 / 处理 |
|---|---|
| udpxy 起不来，日志 `Invalid multicast address` | ITV 还没拨号完成——等接口 `ifup`，或手动 `/etc/init.d/cqitv restart` |
| 拉流 0 字节 | ITV 未拨号 / IGMP 版本不对 / 组播接口名错 / 防火墙挡了 224.0.0.0/4 |
| 机顶盒拨不上号 | 光猫还占着会话——先 `cqitv-mode stb`，确认 pppoe-iptv 已断，再重启机顶盒 |
| 切换模式后状态没变 | 刷新 LuCI 页面；`cqitv-mode status` 看真实状态 |
| 频道列表 404 | `playlist` 开关没开，或 `/usr/share/cqitv/cqitv.m3u` 不存在 |
| 开机后不自动起 | `/etc/init.d/cqitv enabled` 确认自启；cron 里有没有 watchdog 条目 |
| 升级固件后失效 | 重新跑 `sh install.sh`（会自动保留现有配置/频道表，覆盖旧代码前先备份到 `/usr/share/cqitv/backup/`）；确认 `/etc/config/network` 的 ITV 配置还在，再检查 `playlist` 开关 |
| 看几分钟就卡住，要重选频道才恢复 | 多为**播放器 App**停止读取 HTTP 流，不是插件问题。先换一个通用播放器（VLC / nPlayer / 观屿TV 等）验证；判定方法见下方「长流中断排查」 |

**长流中断排查（"看一会断"）**：这类现象设备侧通常是好的，别急着改插件。按顺序确认：

1. **设备侧**：`curl -s -o /dev/null -w '%{http_code} %{size_download}\n' http://<光猫IP>:4022/udp/<组播地址>:7980` 能返回大量字节即正常；`/tmp/cqitv-udpxy.log` 里每隔 `mc_renew` 秒有 `[DROP]`+`[ADD]` 续订即正常。
2. **手机到路由器**：`netstat -anp | grep 4022`，若连接卡在 `FIN_WAIT1` 且 `Send-Q` 堆积到几百 KB，说明是**客户端不再读数据**，udpxy 写超时后主动断开——这是 App 的行为。
3. **换播放器复现**：同一个流用另一个 App 能稳定看，即可确诊为原播放器的实现问题，与 IPTV 部署无关。

插件已用 `-M 55`（`option mc_renew`）定期续订组播成员资格，避免运营商 ~4.5 分钟的成员过期导致长流中断；如你的运营商窗口更短，可调小该值。

关键诊断命令：

```bash
/usr/bin/cqitv-mode status
logread | grep -i cqitv
curl -s http://127.0.0.1:4022/status | sed 's/<[^>]*>/ /g'
ip link show ct-iptv-svc        # 看 MAC 是否为克隆值、是否在桥里
```

---

## 项目结构

```
cqcu-iptv/
  Makefile                       PonWRT / OpenWrt 打包定义
  files/
    etc/config/cqitv             默认 UCI 配置
    etc/init.d/cqitv             主服务（IGMPv2 / 桥 / MAC / udpxy）
    etc/hotplug.d/iface/99-cqitv ITV 口 ifup 时重启
    usr/bin/cqitv-mode           模式切换 + 状态 + watchdog
    usr/share/luci/menu.d/...    LuCI 菜单注册（Services > CQCU IPTV）
    usr/share/rpcd/acl.d/...     LuCI 界面的 ubus/uci 权限授权
    www/luci-static/resources/view/cqitv/main.js   LuCI 页面（卡片式 JS 视图，GPL-2.0，见下方致谢）
    www/luci-static/resources/cqitv/cqitv.css      界面样式（GPL-2.0，见下方致谢）
    www/cqitv.m3u                频道列表格式示例（仅作为 /usr/share 种子的来源）
  scripts/
    install.sh                   离线安装器（不含凭据）
    make_offline_package.sh      生成离线包
  tools/
    scan_channels.sh             光猫上跑的全段组播扫描
    rt_exec.py                   SSH 执行/上传/后台启动（凭据走环境变量）
    parse_pcap.py                pcap 抓包统计
    analyze_scan.py              对比扫描结果与频道表找新频道
  docs/
    抓取频道指南.md              从扫描到生成 m3u8 的完整流程
  config.example.network         ITV 拨号配置模板（占位）
```

---

## 抓取自己的频道

插件不含任何频道地址——需要你自己发现并生成频道表。仓库里带了一套脱敏的通用工具：全段扫描找有流的组播地址、pcap 抓包精确判据、对比现有表找新频道、生成 m3u8。

👉 **完整操作步骤见 [抓取频道指南](docs/抓取频道指南.md)**

工具一览（在 `tools/`）：

```bash
export RT_PASS='你的光猫密码' RT_HOST='192.168.1.1'
python3 tools/rt_exec.py put tools/scan_channels.sh /tmp/scan_channels.sh   # 上传扫描脚本
python3 tools/rt_exec.py exec 'sh /tmp/scan_channels.sh'                     # 全段扫描
python3 tools/analyze_scan.py scan_result.txt 我的频道表.m3u8                # 找新频道
python3 tools/parse_pcap.py scan.pcap                                        # 抓包精确统计
```

---

## 已知限制

- **双模互斥**：机顶盒和 udpxy 共用一条 ITV 会话，不能同时看
- **带宽**：4K 频道单路码率很高（约 38 Mbps），百兆 ITV 口最多同时 2 路，第 3 路会掉速花屏；udpxy 的 `-c` 只是连接数上限，不是带宽
- **上行限制**：在外用 VPN 看高码率频道受家里宽带**上行**限制（千兆宽带的测速通常是下行，上行可能只有几十 Mbps），单路 4K 就可能喂不饱；外网建议看高清，4K 留内网
- **仅内网**：udpxy 地址是光猫 LAN 口 IP，出门在外看不了（要外网看需另配 VPN/反向代理，本项目不涉及）
- **播放器差异**：部分 App（尤其带自己转码/缓存层的"影视"类客户端）播 HTTP 流几分钟后停止读取导致卡断，换通用播放器即可。这与本插件无关，详见「排错 - 长流中断排查」
- **运营商/设备差异**：VLAN / MAC 绑定 / IGMP 行为各家不同，本项目按常见 PonWRT / OpenWrt 光猫一体机（`pon0` 上行口）的拓扑实现，不同运营商或机型可能需要调整参数

---

## 免责声明

- 本项目仅用于**个人学习和管理自己合法开通的 IPTV 服务**。
- 请遵守你与运营商的服务协议。滥用（大量并发、转售、分享给非家庭成员）可能导致限速或停机。
- 插件运行在你的光猫一体机上；刷机、升级固件或改网络配置前请自行备份，配置丢失与设备风险由使用者自行承担。
- 本项目**不含任何账号、密码、密钥、MAC 或频道地址**；所有参数需你从合法渠道自行获取并填写。
- 代码按「MIT（原创部分）+ GPL-2.0（界面衍生部分）」提供，作者不对使用后果负责，详见下方 License。

## 界面参考与致谢

LuCI 界面的卡片式设计与 M3U/TXT 组播源转换工具，参考并部分改编自 [ZWRT](https://github.com/fxfall)（ImmortalWrt for ZTE PON 机型）项目的 `luci-app-zte-iptv` 插件（GPL-2.0）：

- **设计语言**：hero 标题卡、三张带实时状态徽章的导航卡、状态磁贴、pill 徽章、亮暗双主题 CSS 变量
- **转换逻辑**：`convertSingleStreamUrl` / `convertPlaylistBatch`（组播 rtp/udp → HTTP 单播、FCC 补充、rtsp 回看转换）改编自其视图代码

对应文件（`files/www/luci-static/resources/view/cqitv/main.js`、`files/www/luci-static/resources/cqitv/cqitv.css`）按 **GPL-2.0** 提供；本项目其余文件为原创，按 MIT 提供。感谢 ZWRT 作者 [fxfall](https://github.com/fxfall) 的工作。

## License

- 原创部分：MIT — 见 [LICENSE](LICENSE)。
- 界面文件（`files/www/luci-static/resources/` 下的 `main.js` 与 `cqitv.css`）：**GPL-2.0**（含改编自 ZWRT `luci-app-zte-iptv` 的设计与代码，见上方致谢）。
