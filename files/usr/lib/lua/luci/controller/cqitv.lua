module("luci.controller.cqitv", package.seeall)

function index()
	entry({"admin", "services", "cqitv"}, cbi("cqitv"), _("重庆联通 IPTV"), 60).dependent = true
end
