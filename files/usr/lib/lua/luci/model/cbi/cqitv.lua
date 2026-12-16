local m = Map("cqitv", "ITV Multicast to HTTP", "ITV PPPoE interface / IGMPv2 / udpxy settings")

-- Current config mode (persisted in uci)
local cur_mode = "router"
m.uci:foreach("cqitv", "cqitv", function(sec)
	if sec.mode then cur_mode = sec.mode end
end)

local sys_stat = luci.sys.exec("/usr/bin/cqitv-mode status 2>/dev/null") or ""
local function esc(s)
	return (s:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"))
end

local udpxy_on = sys_stat:match("udpxy: running") ~= nil
local stb_link = sys_stat:match("STB link up") ~= nil
local dial_up  = sys_stat:match("ITV dial online") ~= nil
local enabled  = (m.uci:get("cqitv", "main", "enabled") ~= "0")

local GREEN, ORANGE, RED = "#2ecc71", "#e67e22", "#e74c3c"

-- ============ State determination ============
local state_color, state_text, mode_name
if not enabled then
	state_color, state_text, mode_name = RED, "ITV service disabled", "Disabled"
elseif cur_mode == "stb" then
	mode_name = "STB direct (stb)"
	if stb_link then
		state_color, state_text = GREEN, "ITV running - STB direct mode"
	else
		state_color, state_text = ORANGE, "STB direct mode - bridge link error (reboot the STB or use the switch button below)"
	end
else
	mode_name = "udpxy unicast (router)"
	if udpxy_on and dial_up then
		state_color, state_text = GREEN, "ITV running - udpxy unicast mode"
	elseif dial_up then
		state_color, state_text = ORANGE, "udpxy unicast mode - dial online but udpxy not running (refresh shortly or use the switch button)"
	else
		state_color, state_text = ORANGE, "udpxy unicast mode - ITV dial not ready (wait for dial or use the switch button)"
	end
end

local banner_html = string.format(
	'<div style="font-size:110%%;font-weight:bold;color:%s;padding:4px 0">%s</div>',
	state_color, state_text)

local detail_html
if sys_stat ~= "" then
	local d = esc(sys_stat)
	d = d:gsub("link up", "✔ link up"):gsub("link down", "✘ link down")
	d = d:gsub("running", "✔ running"):gsub("stopped", "✘ stopped")
	detail_html = '<pre style="margin:0;padding:6px 8px;line-height:1.7;font-size:13px;color:inherit">' .. d .. "</pre>"
else
	detail_html = "<i>Unable to get detailed status (/usr/bin/cqitv-mode missing?)</i>"
end

-- ============ Section 1: running status (top, display only, no uci binding) ============
local stsec = m:section(SimpleSection)

local banner = stsec:option(DummyValue, "_banner", "Status")
banner.rawhtml = true
function banner.cfgvalue() return banner_html end

local detail = stsec:option(DummyValue, "_detail", "Details")
detail.rawhtml = true
function detail.cfgvalue() return detail_html end

-- ============ Section 2: running mode switch ============
local msec = m:section(TypedSection, "cqitv", "Mode switch")
msec.anonymous = true

local mode = msec:option(ListValue, "mode", "Running mode")
mode.description = "udpxy and the STB are mutually exclusive (they share one ITV dial session); refresh this page after switching to update the status above"
mode:value("router", "udpxy unicast mode (PC / phone / TV watching IPTV)")
mode:value("stb", "STB direct mode (STB watching TV)")

local apply = msec:option(Button, "_apply_mode", "Apply switch")
apply.inputtitle = "Switch to selected mode"
apply.inputstyle = "apply"
apply.description = "Takes effect immediately (STB mode needs the STB rebooted to dial)"
apply.write = function()
	local v = luci.http.formvalue("cbid.cqitv.main.mode") or cur_mode
	if v ~= "router" and v ~= "stb" then v = "router" end
	luci.sys.call("/usr/bin/cqitv-mode " .. v .. " >/dev/null 2>&1")
end

-- ============ Section 3: basic settings ============
local s = m:section(TypedSection, "cqitv", "Basic settings")
s.anonymous = true

local en = s:option(Flag, "enabled", "Enable service")
en.default = "1"

local port = s:option(Value, "port", "HTTP port")
port.datatype = "port"
port.default = "4022"

local listen = s:option(Value, "listen", "Listen address")
listen.default = "0.0.0.0"

-- Multicast interface: drop-down lists real devices under /sys/class/net
local iface = s:option(ListValue, "iface", "Multicast interface (Linux device name)")
iface.description = "Interface used by udpxy -m, usually the ITV PPPoE interface (e.g. pppoe-iptv)"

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
local netif = s:option(ListValue, "iptv_interface", "ITV network interface")
netif.description = "Interface name in /etc/config/network, used to restart the ITV port (ifdown/ifup)"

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

local clients = s:option(Value, "clients", "Max clients")
clients.datatype = "uinteger"
clients.default = "10"

local igmp = s:option(ListValue, "igmp_version", "IGMP version")
igmp:value("2", "IGMPv2 (recommended; ISP switches usually only accept v2)")
igmp:value("3", "IGMPv3")
igmp.default = "2"

local pl = s:option(Flag, "playlist", "Enable playlist")
pl.default = "1"
pl.description = "When enabled, publishes /www/cqitv.m3u; available on the LAN at http://router-IP/cqitv.m3u"

local rst = s:option(Button, "_restart_itv", "Restart ITV port")
rst.inputtitle = "Restart ITV now"
rst.inputstyle = "apply"
rst.write = function()
	luci.sys.call("/etc/init.d/cqitv restartitv >/dev/null 2>&1")
end

-- ============ Section 4: topology parameters (fill in for your network) ============
local ts = m:section(TypedSection, "cqitv", "Topology parameters (adjust to your network)")
ts.anonymous = true

local mac = ts:option(Value, "stb_mac", "STB MAC")
mac.description = "Clone the STB MAC when the router dials ITV (BRAS binds the session by MAC). If left empty, the existing macaddr on the VLAN device is used. Format aa:bb:cc:dd:ee:ff"

local svci = ts:option(Value, "svc_iface", "ITV VLAN sub-interface")
svci.default = "ct-iptv-svc"
svci.description = "VLAN sub-interface used for the PPPoE dial (Linux device name)"

local mci = ts:option(Value, "mc_iface", "Multicast VLAN sub-interface")
mci.default = "ct-iptv-mc"

local brg = ts:option(Value, "bridge", "ITV bridge name")
brg.default = "br-iptv"

local stbp = ts:option(Value, "stb_port", "LAN port connected to the STB")
stbp.default = "lan2"

local svcn = ts:option(Value, "svc_netdev", "VLAN device section name")
svcn.default = "luci_iptv_service_vlan"
svcn.description = "device section name in /etc/config/network for the VLAN sub-interface"

local brn = ts:option(Value, "bridge_netdev", "Bridge device section name")
brn.default = "luci_iptv_bridge"
brn.description = "device section name in /etc/config/network for the ITV bridge"

return m
