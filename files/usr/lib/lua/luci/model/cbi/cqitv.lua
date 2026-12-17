local m = Map("cqitv", "ITV 组播转 HTTP", "ITV PPPoE 接口 / IGMPv2 / udpxy 设置")

-- Current config mode (persisted in uci)
local cur_mode = "router"
m.uci:foreach("cqitv", "cqitv", function(sec)
	if sec.mode then cur_mode = sec.mode end
end)

local sys_stat = luci.sys.exec("/usr/bin/cqitv-mode status 2>/dev/null") or ""
local function esc(s)
	return (s:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"))
end

-- State detection keeps matching the raw English status output, so the
-- runtime script and its consumers stay untouched; only the display text is
-- translated into Chinese below.
local udpxy_on = sys_stat:match("udpxy: running") ~= nil
local stb_link = sys_stat:match("STB link up") ~= nil
local dial_up  = sys_stat:match("ITV dial online") ~= nil
local enabled  = (m.uci:get("cqitv", "main", "enabled") ~= "0")

local GREEN, ORANGE, RED = "#2ecc71", "#e67e22", "#e74c3c"

-- ============ State determination ============
local state_color, state_text, mode_name
if not enabled then
	state_color, state_text, mode_name = RED, "ITV 服务已停用", "已停用"
elseif cur_mode == "stb" then
	mode_name = "机顶盒直连 (stb)"
	if stb_link then
		state_color, state_text = GREEN, "ITV 运行中 - 机顶盒直连模式"
	else
		state_color, state_text = ORANGE, "机顶盒直连模式 - 桥接链路异常（请重启机顶盒，或使用下方切换按钮）"
	end
else
	mode_name = "udpxy 单播 (router)"
	if udpxy_on and dial_up then
		state_color, state_text = GREEN, "ITV 运行中 - udpxy 单播模式"
	elseif dial_up then
		state_color, state_text = ORANGE, "udpxy 单播模式 - 拨号已在线但 udpxy 未运行（稍后刷新，或使用下方切换按钮）"
	else
		state_color, state_text = ORANGE, "udpxy 单播模式 - ITV 拨号未就绪（等待拨号，或使用下方切换按钮）"
	end
end

local banner_html = string.format(
	'<div style="font-size:110%%;font-weight:bold;color:%s;padding:4px 0">%s</div>',
	state_color, state_text)

-- Translate the English status output of cqitv-mode into Chinese for display.
-- Patterns are escaped so literal punctuation in the status text is safe.
local function pat(s)
	return (s:gsub("([%^%$%(%)%%%.%[%]%*%+%-%?])", "%%%1"))
end
local rules = {
	{"=== ITV status ===", "=== ITV 状态 ==="},
	{"configured mode:", "配置模式:"},
	{"CRITICAL:", "严重错误:"},
	{"bridge missing! Check the bridge mapped to bridge_netdev in the network config", "网桥不存在！请检查网络配置中 bridge_netdev 对应的网桥"},
	{"not in bridge -> STB link down", "未加入网桥 -> 机顶盒链路断"},
	{"in bridge -> STB link up", "已加入网桥 -> 机顶盒链路通"},
	{"router ITV dial online -> udpxy link up", "路由器 ITV 拨号在线 -> udpxy 链路通"},
	{"router ITV dial offline", "路由器 ITV 拨号离线"},
	{"running (port ", "运行中 (端口 "},
	{"stopped", "已停止"},
}
local function zh(s)
	for _, r in ipairs(rules) do
		s = s:gsub(pat(r[1]), r[2])
	end
	s = s:gsub("链路通", "✔ 链路通"):gsub("链路断", "✘ 链路断")
	s = s:gsub("运行中", "✔ 运行中"):gsub("已停止", "✘ 已停止")
	return s
end

local detail_html
if sys_stat ~= "" then
	local d = esc(zh(sys_stat))
	detail_html = '<pre style="margin:0;padding:6px 8px;line-height:1.7;font-size:13px;color:inherit">' .. d .. "</pre>"
else
	detail_html = "<i>无法获取详细状态（/usr/bin/cqitv-mode 缺失？）</i>"
end

-- ============ Section 1: running status (top, display only, no uci binding) ============
local stsec = m:section(SimpleSection)

local banner = stsec:option(DummyValue, "_banner", "状态")
banner.rawhtml = true
function banner.cfgvalue() return banner_html end

local detail = stsec:option(DummyValue, "_detail", "详细信息")
detail.rawhtml = true
function detail.cfgvalue() return detail_html end

-- ============ Section 2: running mode switch ============
local msec = m:section(TypedSection, "cqitv", "模式切换")
msec.anonymous = true

local mode = msec:option(ListValue, "mode", "运行模式")
mode.description = "udpxy 与机顶盒互斥（共用一条 ITV 拨号会话）；切换后请刷新本页以更新上方状态"
mode:value("router", "udpxy 单播模式（电脑 / 手机 / 电视看 IPTV）")
mode:value("stb", "机顶盒直连模式（机顶盒看电视）")

local apply = msec:option(Button, "_apply_mode", "应用切换")
apply.inputtitle = "切换到所选模式"
apply.inputstyle = "apply"
apply.description = "立即生效（机顶盒模式需重启机顶盒才能拨号）"
apply.write = function()
	local v = luci.http.formvalue("cbid.cqitv.main.mode") or cur_mode
	if v ~= "router" and v ~= "stb" then v = "router" end
	luci.sys.call("/usr/bin/cqitv-mode " .. v .. " >/dev/null 2>&1")
end

-- ============ Section 3: basic settings ============
local s = m:section(TypedSection, "cqitv", "基本设置")
s.anonymous = true

local en = s:option(Flag, "enabled", "启用服务")
en.default = "1"

local port = s:option(Value, "port", "HTTP 端口")
port.datatype = "port"
port.default = "4022"

local listen = s:option(Value, "listen", "监听地址")
listen.default = "0.0.0.0"

-- Multicast interface: drop-down lists real devices under /sys/class/net
local iface = s:option(ListValue, "iface", "组播接口（Linux 设备名）")
iface.description = "udpxy -m 使用的接口，通常为 ITV PPPoE 接口（如 pppoe-iptv）"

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

-- ITV network interface: drop-down lists interfaces in /etc/config/network
local netif = s:option(ListValue, "iptv_interface", "ITV 网络接口")
netif.description = "/etc/config/network 中的接口名，用于重启 ITV 口（ifdown/ifup）"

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
igmp:value("2", "IGMPv2（推荐；运营商交换机通常只接受 v2）")
igmp:value("3", "IGMPv3")
igmp.default = "2"

local pl = s:option(Flag, "playlist", "启用播放列表")
pl.default = "1"
pl.description = "启用后发布 /www/cqitv.m3u，局域网可通过 http://路由器IP/cqitv.m3u 访问"

local rst = s:option(Button, "_restart_itv", "重启 ITV 口")
rst.inputtitle = "立即重启 ITV"
rst.inputstyle = "apply"
rst.write = function()
	luci.sys.call("/etc/init.d/cqitv restartitv >/dev/null 2>&1")
end

-- ============ Section 4: topology parameters (fill in for your network) ============
local ts = m:section(TypedSection, "cqitv", "拓扑参数（按你的网络调整）")
ts.anonymous = true

local mac = ts:option(Value, "stb_mac", "机顶盒 MAC")
mac.description = "路由器拨 ITV 时克隆机顶盒 MAC（BRAS 按 MAC 绑定会话）。留空则使用 VLAN 设备上已有的 macaddr。格式 aa:bb:cc:dd:ee:ff"

-- Keep every saved value selectable, even if the device/section is not
-- present on the running system (avoids silently overwriting the config).
local cur_topo = {}
m.uci:foreach("cqitv", "cqitv", function(sec)
	for k, v in pairs(sec) do
		if k:sub(1, 1) ~= "." and type(v) == "string" then cur_topo[k] = v end
	end
end)

local function linux_devs()
	local t = {}
	local f = io.popen("ls /sys/class/net 2>/dev/null")
	if f then
		for d in f:lines() do t[#t + 1] = d end
		f:close()
	end
	return t
end

local function uci_devs()
	local t = {}
	m.uci:foreach("network", "device", function(sec)
		local n = sec[".name"]
		-- Skip anonymous sections (named @device[N] or autogenerated cfgXXXXXX).
		if n and n ~= "" and n:sub(1, 1) ~= "@" and not n:match("^cfg%x%x%x%x%x%x$") then
			t[#t + 1] = n
		end
	end)
	return t
end

-- Drop-down listbox, same style as the "ITV 网络接口" option above.
local function selectable(sec, opt, title, desc, fallback, values)
	local o = sec:option(ListValue, opt, title)
	if desc then o.description = desc end
	local seen = {}
	local function add(v)
		if v and v ~= "" and not seen[v] then
			seen[v] = true
			o:value(v, v)
		end
	end
	add(fallback)
	add(cur_topo[opt])
	for _, v in ipairs(values) do add(v) end
	return o
end

local devices = linux_devs()
local netdevs = uci_devs()

selectable(ts, "svc_iface", "ITV VLAN 子接口", "用于 PPPoE 拨号的 VLAN 子接口（Linux 设备名）", "ct-iptv-svc", devices)
selectable(ts, "mc_iface", "组播 VLAN 子接口", nil, "ct-iptv-mc", devices)
selectable(ts, "bridge", "ITV 网桥名称", nil, "br-iptv", devices)
selectable(ts, "stb_port", "连接机顶盒的 LAN 口", nil, "lan2", devices)
selectable(ts, "svc_netdev", "VLAN 设备段名", "/etc/config/network 中该 VLAN 子接口的 device 段名", "luci_iptv_service_vlan", netdevs)
selectable(ts, "bridge_netdev", "网桥设备段名", "/etc/config/network 中 ITV 网桥的 device 段名", "luci_iptv_bridge", netdevs)

return m
