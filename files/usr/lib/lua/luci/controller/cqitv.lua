module("luci.controller.cqitv", package.seeall)

function index()
	entry({"admin", "services", "cqitv"}, cbi("cqitv"), _("CQCU IPTV"), 60).dependent = true
end
