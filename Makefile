include $(TOPDIR)/rules.mk

PKG_NAME:=cqitv
PKG_VERSION:=1.0
PKG_RELEASE:=1

include $(INCLUDE_DIR)/package.mk

define Package/cqitv
  SECTION:=multimedia
  CATEGORY:=Multimedia
  TITLE:=ITV multicast-to-HTTP helper (IGMPv2 + udpxy on PPPoE)
  DEPENDS:=+udpxy
endef

define Package/cqitv/description
  Wraps udpxy for PPPoE-encapsulated IPTV multicast:
  - force IGMPv2 on the ITV PPPoE interface
  - enable MULTICAST flag on the ITV interface
  - allow IGMP and 224.0.0.0/4 to the router input
  - start udpxy bound to the ITV interface
  - STB-direct / router(udpxy) mode switch sharing one ITV session
  - watchdog cron for runtime self-healing
  - optional channel list published at /www/cqitv.m3u
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/cqitv/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DIR) $(1)/usr/share/cqitv
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/controller
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/model/cbi
	$(INSTALL_DIR) $(1)/www
	$(INSTALL_DATA) ./files/etc/config/cqitv $(1)/etc/config/cqitv
	$(INSTALL_BIN) ./files/etc/init.d/cqitv $(1)/etc/init.d/cqitv
	$(INSTALL_BIN) ./files/etc/hotplug.d/iface/99-cqitv $(1)/etc/hotplug.d/iface/99-cqitv
	$(INSTALL_BIN) ./files/usr/bin/cqitv-mode $(1)/usr/bin/cqitv-mode
	$(INSTALL_DATA) ./files/www/cqitv.m3u $(1)/usr/share/cqitv/cqitv.m3u
	$(INSTALL_DATA) ./files/www/cqitv.m3u $(1)/www/cqitv.m3u
	$(INSTALL_DATA) ./files/usr/lib/lua/luci/controller/cqitv.lua $(1)/usr/lib/lua/luci/controller/cqitv.lua
	$(INSTALL_DATA) ./files/usr/lib/lua/luci/model/cbi/cqitv.lua $(1)/usr/lib/lua/luci/model/cbi/cqitv.lua
endef

$(eval $(call BuildPackage,cqitv))
