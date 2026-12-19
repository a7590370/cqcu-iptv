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
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/cqitv
	$(INSTALL_DIR) $(1)/www/luci-static/resources/cqitv
	$(INSTALL_DATA) ./files/etc/config/cqitv $(1)/etc/config/cqitv
	$(INSTALL_BIN) ./files/etc/init.d/cqitv $(1)/etc/init.d/cqitv
	$(INSTALL_BIN) ./files/etc/hotplug.d/iface/99-cqitv $(1)/etc/hotplug.d/iface/99-cqitv
	$(INSTALL_BIN) ./files/usr/bin/cqitv-mode $(1)/usr/bin/cqitv-mode
	$(INSTALL_DATA) ./files/www/cqitv.m3u $(1)/usr/share/cqitv/cqitv.m3u
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/cqitv/main.js $(1)/www/luci-static/resources/view/cqitv/main.js
	$(INSTALL_DATA) ./files/www/luci-static/resources/cqitv/cqitv.css $(1)/www/luci-static/resources/cqitv/cqitv.css
	$(INSTALL_DATA) ./files/usr/share/luci/menu.d/luci-app-cqitv.json $(1)/usr/share/luci/menu.d/luci-app-cqitv.json
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/luci-app-cqitv.json $(1)/usr/share/rpcd/acl.d/luci-app-cqitv.json
endef

$(eval $(call BuildPackage,cqitv))
