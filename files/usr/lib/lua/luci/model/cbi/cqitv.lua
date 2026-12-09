local m = Map("cqitv", "ITV 组播转 HTTP", "ITV PPPoE 口 / IGMPv2 / udpxy 设置")

-- 当前配置模式（uci 持久化）
local cur_mode = "router"
m.uci:foreach("cqitv", "cqitv", function(sec)
	if sec.mode then cur_mode = sec.mode end
end)

local sys_stat = luci.sys.exec("/usr/bin/cqitv-mode status 2>/dev/null") or ""
local function esc(s)
	return (s:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"))
end

local udpxy_on = sys_stat:match("udpxy: 运行中") ~= nil
local stb_link = sys_stat:match("机顶盒链路通") ~= nil
local dial_up  = sys_stat:match("ITV 拨号在线") ~= nil
local enabled  = (m.uci:get("cqitv", "main", "enabled") ~= "0")

local GREEN, ORANGE, RED = "#2ecc71", "#e67e22", "#e74c3c"

-- ============ 状态判定 ============
local state_color, state_text, mode_name
if not enabled then
	state_color, state_text, mode_name = RED, "ITV 服务已停用", "已停用"
elseif cur_mode == "stb" then
	mode_name = "机顶盒直连（stb）"
	if stb_link then
		state_color, state_text = GREEN, "ITV 运行中 · 机顶盒直连模式"
	else
		state_color, state_text = ORANGE, "机顶盒直连模式 · 桥接链路异常（请重启机顶盒，或点下方切换按钮重试）"
	end
else
	mode_name = "udpxy 单播（router）"
	if udpxy_on and dial_up then
		state_color, state_text = GREEN, "ITV 运行中 · udpxy 单播模式"
	elseif dial_up then
		state_color, state_text = ORANGE, "udpxy 单播模式 · 拨号在线但 udpxy 未运行（请稍候刷新，或点下方切换按钮）"
	else
		state_color, state_text = ORANGE, "udpxy 单播模式 · ITV 拨号未就绪（等待拨号，或点下方切换按钮重试）"
	end
end

local banner_html = string.format(
	'<div style="font-size:110%%;font-weight:bold;color:%s;padding:4px 0">%s</div>',
	state_color, state_text)

local detail_html
if sys_stat ~= "" then
	local d = esc(sys_stat)
	d = d:gsub("链路通", "✔ 链路通"):gsub("链路断", "✘ 链路断")
	d = d:gsub("运行中", "✔ 运行中"):gsub("未运行", "✘ 未运行")
	detail_html = '<pre style="margin:0;padding:6px 8px;line-height:1.7;font-size:13px;color:inherit">' .. d .. "</pre>"
else
	detail_html = "<i>无法获取详细状态（/usr/bin/cqitv-mode 不存在？）</i>"
end

-- ============ 第一区：运行状态（顶部，纯展示，不绑定 uci 以免保存时删除未声明项） ============
local stsec = m:section(SimpleSection)

local banner = stsec:option(DummyValue, "_banner", "状态")
banner.rawhtml = true
function banner.cfgvalue() return banner_html end

local detail = stsec:option(DummyValue, "_detail", "详情")
detail.rawhtml = true
function detail.cfgvalue() return detail_html end

-- ============ 第二区：运行模式切换 ============
local msec = m:section(TypedSection, "cqitv", "运行模式切换")
msec.anonymous = true

local mode = msec:option(ListValue, "mode", "运行模式")
mode.description = "udpxy 与机顶盒互斥（共用同一条 ITV 拨号会话）；切换后刷新本页可更新顶部状态"
mode:value("router", "udpxy 单播模式（电脑 / 手机 / 电视看 IPTV）")
mode:value("stb", "机顶盒直连模式（机顶盒看电视）")

local apply = msec:option(Button, "_apply_mode", "应用切换")
apply.inputtitle = "切换到所选模式"
apply.inputstyle = "apply"
apply.description = "点击后立即生效（机顶盒模式需重启机顶盒等待拨号）"
apply.write = function()
	local v = luci.http.formvalue("cbid.cqitv.main.mode") or cur_mode
	if v ~= "router" and v ~= "stb" then v = "router" end
	luci.sys.call("/usr/bin/cqitv-mode " .. v .. " >/dev/null 2>&1")
end

-- ============ 第三区：基本设置 ============
local s = m:section(TypedSection, "cqitv", "基本设置")
s.anonymous = true

local en = s:option(Flag, "enabled", "启用服务")
en.default = "1"

local port = s:option(Value, "port", "HTTP 端口")
port.datatype = "port"
port.default = "4022"

local listen = s:option(Value, "listen", "监听地址")
listen.default = "0.0.0.0"

-- 组播接口：下拉列出 /sys/class/net 下的真实设备
local iface = s:option(ListValue, "iface", "组播接口（Linux 设备名）")
iface.description = "udpxy -m 使用的接口，通常是 ITV 的 PPPoE 接口（如 pppoe-iptv）"

local seen_dev = {}
local function add_dev(name)
	if name and name ~= "" and not seen_dev[name] then
		seen_dev[name] = true
		iface:value(name, name)
	end
end
local cur_iface, cur_netif
m.uci:foreach("cqitv", "cqitv", function(sec)
	cur_iface  = cur_iface  or sec.iface
	cur_netif  = cur_netif  or sec.iptv_interface
end)
add_dev("pppoe-iptv")
add_dev(cur_iface or "")
local devf = io.popen("ls /sys/class/net 2>/dev/null")
if devf then
	for dev in devf:lines() do
		add_dev(dev)
	end
	devf:close()
end

-- ITV 网络接口：下拉列出 /etc/config/network 的接口
local netif = s:option(ListValue, "iptv_interface", "ITV 网络接口")
netif.description = "/etc/config/network 里的接口名，用于重启 ITV 口（ifdown/ifup）"

local seen_net = {}
local function add_net(name)
	if name and name ~= "" and not seen_net[name] then
		seen_net[name] = true
		netif:value(name, name)
	end
end
add_net("iptv")
add_net(cur_netif or "")
m.uci:foreach("network", "interface", function(sec)
	add_net(sec[".name"])
end)

local clients = s:option(Value, "clients", "最大客户端数")
clients.datatype = "uinteger"
clients.default = "10"

local igmp = s:option(ListValue, "igmp_version", "IGMP 版本")
igmp:value("2", "IGMPv2（推荐，运营商交换机通常只认 v2）")
igmp:value("3", "IGMPv3")
igmp.default = "2"

local pl = s:option(Flag, "playlist", "启用频道列表")
pl.default = "1"
pl.description = "开启后发布 /www/cqitv.m3u，局域网可访问 http://路由器IP/cqitv.m3u"

local rst = s:option(Button, "_restart_itv", "重启 ITV 口")
rst.inputtitle = "立即重启 ITV"
rst.inputstyle = "apply"
rst.write = function()
	luci.sys.call("/etc/init.d/cqitv restartitv >/dev/null 2>&1")
end

-- ============ 第四区：拓扑参数（按你的网络填写） ============
local ts = m:section(TypedSection, "cqitv", "拓扑参数（按实际网络修改）")
ts.anonymous = true

local mac = ts:option(Value, "stb_mac", "机顶盒 MAC")
mac.description = "路由器代拨 ITV 时需克隆机顶盒 MAC（BRAS 按 MAC 绑定会话）。留空则沿用 VLAN 设备上已有的 macaddr。格式 aa:bb:cc:dd:ee:ff"

local svci = ts:option(Value, "svc_iface", "ITV VLAN 子接口")
svci.default = "ct-iptv-svc"
svci.description = "PPPoE 拨号用的 VLAN 子接口（Linux 设备名）"

local mci = ts:option(Value, "mc_iface", "组播 VLAN 子接口")
mci.default = "ct-iptv-mc"

local brg = ts:option(Value, "bridge", "ITV 桥名")
brg.default = "br-iptv"

local stbp = ts:option(Value, "stb_port", "接机顶盒的 LAN 口")
stbp.default = "lan2"

local svcn = ts:option(Value, "svc_netdev", "VLAN 设备段名")
svcn.default = "luci_iptv_service_vlan"
svcn.description = "/etc/config/network 里 VLAN 子接口对应的 device 段名"

local brn = ts:option(Value, "bridge_netdev", "桥设备段名")
brn.default = "luci_iptv_bridge"
brn.description = "/etc/config/network 里 ITV 桥对应的 device 段名"

return m
