'use strict';
'require view';
'require dom';
'require fs';
'require poll';
'require rpc';
'require ui';
'require uci';
'require form';

/* CQCU IPTV control center (Chongqing Unicom).
   Layout and visual language follow the card-based design of the
   ZTE IPTV page shipped with QWRT: hero header, three navigation
   cards with live status pills, per-tab status tiles and form maps. */

var CSS_ID = 'cqitv-css-v1';

function ensureStylesheet() {
	if (typeof document === 'undefined' || document.getElementById(CSS_ID))
		return;
	var link = document.createElement('link');
	link.id = CSS_ID;
	link.rel = 'stylesheet';
	link.href = L.resource('cqitv/cqitv.css') + '?v=1';
	document.head.appendChild(link);
}

var callUciCommit = rpc.declare({ object: 'uci', method: 'commit', params: ['config'] });
var callInterfaceDump = rpc.declare({ object: 'network.interface', method: 'dump', expect: { interface: [] } });

function getOrigin(port) {
	var host = (typeof window !== 'undefined' && window.location && window.location.hostname)
		? window.location.hostname : '192.168.0.1';
	return 'http://' + host + ':' + port;
}

function getWebOrigin() {
	var host = (typeof window !== 'undefined' && window.location && window.location.hostname)
		? window.location.hostname : '192.168.0.1';
	return 'http://' + host;
}

function fmtDuration(sec) {
	var n = Math.floor(Number(sec) || 0);
	if (n <= 0) return '-';
	var d = Math.floor(n / 86400), h = Math.floor((n % 86400) / 3600),
	    m = Math.floor((n % 3600) / 60), s = n % 60;
	if (d > 0) return d + _('天 ') + h + _('小时 ') + m + _('分');
	if (h > 0) return h + _('小时 ') + m + _('分 ') + s + _('秒');
	if (m > 0) return m + _('分 ') + s + _('秒');
	return s + _('秒');
}

/* Translate the English status output of cqitv-mode for display only;
   state detection below keeps matching the raw English text. */
var ZH_RULES = [
	[/=== ITV status ===/, '=== ITV 状态 ==='],
	[/configured mode:/, '配置模式:'],
	[/not in bridge -> STB link down/, '未加入网桥 -> 机顶盒链路断'],
	[/in bridge -> STB link up/, '已加入网桥 -> 机顶盒链路通'],
	[/router ITV dial online -> udpxy link up/, '路由器 ITV 拨号在线 -> udpxy 链路通'],
	[/router ITV dial offline/, '路由器 ITV 拨号离线'],
	[/running \(port /, '运行中 (端口 '],
	[/stopped/, '已停止']
];

function zhLine(s) {
	ZH_RULES.forEach(function(r) { s = s.replace(r[0], r[1]); });
	s = s.replace(/链路通/g, '✔ 链路通').replace(/链路断/g, '✘ 链路断');
	s = s.replace(/运行中/g, '✔ 运行中').replace(/已停止/g, '✘ 已停止');
	return s;
}

function parseStatusText(text) {
	var st = {
		raw: String(text || ''),
		mode: '',
		udpxyOn: false,
		stbLink: false,
		dialUp: false,
		udpxyPort: ''
	};
	if (!st.raw)
		return st;
	st.mode = (st.raw.match(/configured mode:\s*(\S+)/) || [])[1] || '';
	st.udpxyOn = /udpxy: running/.test(st.raw);
	st.stbLink = /STB link up/.test(st.raw);
	st.dialUp = /ITV dial online/.test(st.raw);
	st.udpxyPort = (st.raw.match(/running \(port (\d+)\)/) || [])[1] || '';
	return st;
}

function parseM3U(text) {
	var res = { count: 0, channels: [], firstUrl: '' };
	if (!text)
		return res;
	var lines = String(text).replace(/\r\n/g, '\n').split('\n');
	var name = '';
	for (var i = 0; i < lines.length; i++) {
		var l = lines[i].trim();
		if (!l)
			continue;
		if (l.charAt(0) === '#') {
			var m = l.match(/^#EXTINF:-\d+\s*[^,]*,(.*)$/);
			if (m)
				name = m[1].trim();
			continue;
		}
		if (!/^https?:\/\//i.test(l))
			continue;
		res.count++;
		if (!res.firstUrl)
			res.firstUrl = l;
		if (res.channels.length < 12)
			res.channels.push({ name: name || ('CH-' + res.count), url: l });
	}
	return res;
}

function fetchStatus() {
	return Promise.all([
		fs.exec('/usr/bin/cqitv-mode', ['status']).catch(function() { return null; }),
		callInterfaceDump().catch(function() { return null; }),
		fs.read('/www/cqitv.m3u').catch(function() { return null; })
	]).then(function(r) {
		var text = (r[0] && r[0].stdout) || '';
		var dump = Array.isArray(r[1]) ? r[1] : [];
		var m3u = parseM3U(r[2]);
		var st = parseStatusText(text);
		var ifce = null;
		dump.forEach(function(i) {
			if (i && i.interface === 'iptv')
				ifce = i;
		});
		st.enabled = uci.get('cqitv', 'main', 'enabled') !== '0';
		st.uciMode = uci.get('cqitv', 'main', 'mode') || 'router';
		st.port = uci.get('cqitv', 'main', 'port') || '4022';
		st.playlist = uci.get('cqitv', 'main', 'playlist') !== '0';
		st.mcRenew = uci.get('cqitv', 'main', 'mc_renew') || '55';
		st.clients = uci.get('cqitv', 'main', 'clients') || '10';
		st.iface = ifce;
		st.ipaddr = (ifce && Array.isArray(ifce['ipv4-address']) && ifce['ipv4-address'].length)
			? ifce['ipv4-address'][0].address : '';
		st.uptime = ifce ? ifce.uptime : 0;
		st.m3u = m3u;
		st.m3uText = r[2] || '';
		return st;
	});
}

/* Drop-down helper: fallback default + current uci value + live list. */
function selectable(sec, tab, opt, title, desc, fallback, values) {
	var o = sec.taboption(tab, form.ListValue, opt, title, desc);
	var seen = {};
	[fallback, uci.get('cqitv', 'main', opt) || ''].concat(values || []).forEach(function(v) {
		if (v && !seen[v]) {
			seen[v] = 1;
			o.value(v, v);
		}
	});
	return o;
}

function linuxDevs() {
	return fs.read('/proc/net/dev').then(function(t) {
		return String(t || '').split('\n').slice(2).map(function(l) {
			return l.split(':')[0].trim();
		}).filter(Boolean);
	}).catch(function() { return []; });
}

function uciNetdevs() {
	var t = [];
	uci.sections('network', 'device').forEach(function(s) {
		var n = s['.name'];
		if (n && n.charAt(0) !== '@' && !/^cfg[0-9a-f]{6}$/.test(n))
			t.push(n);
	});
	return t;
}

function uciIfaces() {
	var t = [];
	uci.sections('network', 'interface').forEach(function(s) {
		if (s['.name'])
			t.push(s['.name']);
	});
	return t;
}

return view.extend({
	activeTab: 'dial',
	statusData: null,
	navEl: null,
	panelEls: {},
	dialMap: null,
	udpxyMap: null,
	playlistMap: null,
	m3uArea: null,
	lastBlobUrl: null,
	busyAction: false,
	devices: [],
	netdevs: [],
	netifaces: [],

	fetchStatus: fetchStatus,

	refreshStatus: function(isPoll) {
		var self = this;
		if (this.busyAction)
			return Promise.resolve();
		if (isPoll && typeof document !== 'undefined') {
			if (document.hidden)
				return Promise.resolve();
			var act = document.activeElement;
			if (act && (act.tagName === 'INPUT' || act.tagName === 'TEXTAREA' || act.tagName === 'SELECT'))
				return Promise.resolve();
		}
		return this.fetchStatus().then(function(st) {
			self.applyStatusSnapshot(st);
		});
	},

	applyStatusSnapshot: function(st) {
		this.statusData = st;
		if (this.navEl)
			dom.content(this.navEl, this.renderTopNavCards(st));
		var el = this.panelEls['dial-status'];
		if (el)
			dom.content(el, this.renderDialStatusCard(st));
		el = this.panelEls['udpxy-status'];
		if (el)
			dom.content(el, this.renderUdpxyStatusCard(st));
		el = this.panelEls['playlist-status'];
		if (el)
			dom.content(el, this.renderPlaylistStatusCard(st));
	},

	switchTab: function(tabId) {
		this.activeTab = tabId;
		var self = this;
		Object.keys(this.panelEls).forEach(function(k) {
			var panel = self.panelEls[k].closest('.cqitv-panel');
			if (!panel)
				return;
			if (panel.getAttribute('data-tab') === tabId)
				panel.classList.add('is-active');
			else
				panel.classList.remove('is-active');
		});
	},

	/* ---------- top navigation cards ---------- */
	renderTopNavCards: function(st) {
		var self = this;
		var enabled = Boolean(st && st.enabled);

		/* card 1: ITV dial */
		var t1 = 'muted', b1 = _('未启用'), m1 = _('等待拨号'),
		    d1 = _('重庆联通 ITV 专网 PPPoE 拨号与拓扑桥接');
		if (enabled) {
			if (st.dialUp) {
				t1 = 'ok';
				b1 = _('拨号在线');
				m1 = st.ipaddr || 'pppoe-iptv';
				d1 = _('ITV 专网已在线 · 接口运行 %s').format(fmtDuration(st.uptime));
			} else {
				t1 = 'warn';
				b1 = _('正在拨号...');
				m1 = 'pppoe-iptv · ' + (st.ipaddr || _('等待 IP'));
				d1 = _('ITV 专网拨号尚未就绪，可稍后刷新或重启 ITV 口');
			}
		}

		/* card 2: udpxy */
		var t2 = 'muted', b2 = _('未启用'), m2 = 'udpxy',
		    d2 = _('组播转 HTTP 单播 · IGMP 定期续订防断流');
		if (enabled) {
			if (st.udpxyOn) {
				t2 = 'ok';
				b2 = _('运行中 :%s').format(st.udpxyPort || st.port);
				m2 = getOrigin(st.udpxyPort || st.port);
				d2 = _('组播转 HTTP 单播 · 客户端上限 %s · IGMP 续订 %s 秒').format(st.clients, st.mcRenew);
			} else {
				t2 = 'warn';
				b2 = _('未运行');
				m2 = getOrigin(st.port);
				d2 = _('udpxy 未运行（等待 ITV 拨号后自动拉起，或重启服务）');
			}
		}

		/* card 3: playlist */
		var t3 = 'muted', b3 = _('未启用'), m3 = 'cqitv.m3u',
		    d3 = _('局域网 M3U 频道列表发布与导出');
		if (st.playlist && st.m3u.count > 0) {
			t3 = 'ok';
			b3 = _('已发布 %d 条').format(st.m3u.count);
			m3 = getWebOrigin() + '/cqitv.m3u';
			d3 = _('播放器直接订阅该地址即可观看全部频道');
		} else if (st.playlist) {
			t3 = 'warn';
			b3 = _('已启用 · 空');
			m3 = getWebOrigin() + '/cqitv.m3u';
			d3 = _('发布目录中暂无频道表，请检查 /www/cqitv.m3u');
		}

		var cards = [
			{ id: 'dial', step: '1', title: _('专网拨号'), tone: t1, badge: b1, metric: m1, desc: d1 },
			{ id: 'udpxy', step: '2', title: _('组播转单播'), tone: t2, badge: b2, metric: m2, desc: d2 },
			{ id: 'playlist', step: '3', title: _('频道表发布'), tone: t3, badge: b3, metric: m3, desc: d3 }
		];

		return E('div', { 'class': 'cqitv-nav-grid' }, cards.map(function(c) {
			var isActive = (self.activeTab === c.id);
			return E('div', {
				'role': 'button', 'tabindex': 0,
				'aria-pressed': isActive ? 'true' : 'false',
				'class': 'cqitv-nav-card' + (isActive ? ' is-active' : ''),
				'click': function() { self.switchTab(c.id); },
				'keydown': function(ev) {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						self.switchTab(c.id);
					}
				}
			}, [
				E('div', { 'class': 'cqitv-nav-top' }, [
					E('span', { 'class': 'cqitv-nav-title' }, [
						E('span', { 'class': 'cqitv-nav-step' }, c.step),
						E('span', {}, c.title)
					]),
					E('span', { 'class': 'cqitv-pill cqitv-pill-' + c.tone }, c.badge)
				]),
				E('div', { 'class': 'cqitv-nav-metric' }, c.metric),
				E('div', { 'class': 'cqitv-nav-desc' }, c.desc)
			]);
		}));
	},

	/* ---------- status cards ---------- */
	renderDialStatusCard: function(st) {
		var self = this;
		var enabled = Boolean(st && st.enabled);
		var modeZh = (st.uciMode === 'stb') ? _('机顶盒直连 (stb)') : _('udpxy 单播 (router)');
		var main1 = enabled ? (st.ipaddr ? st.ipaddr : _('等待获取专网 IPv4...')) : _('服务已停用');

		var sub1 = [ E('div', {}, _('接口：%s · 运行时长：%s').format('pppoe-iptv', fmtDuration(st.uptime))) ];
		if (st.iface && st.iface.up === false)
			sub1.push(E('div', {}, _('network.iptv 接口当前处于 down 状态，可尝试重新拨号')));

		var stbTile = enabled && st.uciMode === 'stb'
			? (st.stbLink ? _('✔ 机顶盒链路通') : _('✘ 机顶盒链路断（请重启机顶盒）'))
			: _('未使用（当前为 udpxy 单播模式）');

		var btns = [
			E('button', {
				'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
				'click': ui.createHandlerFn(self, function() {
					return fs.exec('/etc/init.d/cqitv', ['restartitv']).then(function() {
						ui.addTimeLimitedNotification(null,
							E('p', _('已对 ITV 口执行 ifdown/ifup，等待重新拨号...')), 3000, 'notice');
						return self.refreshStatus(false);
					});
				})
			}, _('重新拨号')),
			E('button', {
				'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
				'click': ui.createHandlerFn(self, function() {
					return self.refreshStatus(false);
				})
			}, _('刷新状态'))
		];

		var lines = String(st.raw || '').trim();
		var detail = lines
			? E('div', { 'class': 'cqitv-status-lines' },
				lines.split('\n').map(function(l) { return E('div', {}, zhLine(l)); }))
			: E('em', {}, _('无法获取详细状态（/usr/bin/cqitv-mode 缺失？）'));

		return E('div', { 'class': 'cqitv-status-card' }, [
			E('div', { 'class': 'cqitv-header' }, [
				E('div', { 'class': 'cqitv-title-row' }, [
					E('div', { 'class': 'cqitv-title' }, _('专网拨号实时状态')),
					E('span', { 'class': 'cqitv-pill ' + (enabled ? (st.dialUp ? 'cqitv-pill-ok' : 'cqitv-pill-warn') : 'cqitv-pill-muted') },
						enabled ? (st.dialUp ? _('拨号在线') : _('正在拨号...')) : _('未启用'))
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, btns)
			]),
			E('div', { 'class': 'cqitv-grid' }, [
				E('div', { 'class': 'cqitv-tile' }, [
					E('div', { 'class': 'cqitv-tile-label' }, _('ITV 专网拨号 (pppoe-iptv)')),
					E('div', { 'class': 'cqitv-tile-main' }, main1),
					E('div', { 'class': 'cqitv-tile-sub' }, sub1)
				]),
				E('div', { 'class': 'cqitv-tile' }, [
					E('div', { 'class': 'cqitv-tile-label' }, _('运行模式与机顶盒链路')),
					E('div', { 'class': 'cqitv-tile-main' }, modeZh),
					E('div', { 'class': 'cqitv-tile-sub' }, [
						E('div', {}, stbTile),
						E('div', {}, _('udpxy 与机顶盒互斥：切换模式请使用下方「切换运行模式」按钮'))
					])
				])
			]),
			detail
		]);
	},

	renderUdpxyStatusCard: function(st) {
		var self = this;
		var enabled = Boolean(st && st.enabled);
		var origin = getOrigin(st.udpxyPort || st.port || '4022');
		return E('div', { 'class': 'cqitv-status-card' }, [
			E('div', { 'class': 'cqitv-header' }, [
				E('div', { 'class': 'cqitv-title-row' }, [
					E('div', { 'class': 'cqitv-title' }, _('组播转单播实时状态 (udpxy)')),
					E('span', { 'class': 'cqitv-pill ' + (st.udpxyOn ? 'cqitv-pill-ok' : (enabled ? 'cqitv-pill-warn' : 'cqitv-pill-muted')) },
						st.udpxyOn ? _('运行中 · 端口 %s').format(st.udpxyPort || st.port) : (enabled ? _('未运行') : _('未启用')))
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, [
					E('a', { 'class': 'btn cbi-button cbi-button-action', 'href': origin + '/status', 'target': '_blank', 'rel': 'noopener noreferrer' }, _('打开 udpxy /status')),
					E('button', {
						'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
						'click': ui.createHandlerFn(self, function() { return self.refreshStatus(false); })
					}, _('刷新状态'))
				])
			]),
			E('div', { 'class': 'cqitv-grid' }, [
				E('div', { 'class': 'cqitv-tile' }, [
					E('div', { 'class': 'cqitv-tile-label' }, _('HTTP 播放入口与 URL 规则')),
					E('div', { 'class': 'cqitv-tile-main' }, origin),
					E('div', { 'class': 'cqitv-tile-sub', 'style': 'font-family:monospace;font-size:11.5px;' }, [
						E('div', {}, origin + '/udp/225.0.4.74:7980'),
						E('div', {}, origin + '/rtp/225.0.4.74:7980'),
						E('div', {}, _('播放器与频道表均使用该入口拉流'))
					])
				]),
				E('div', { 'class': 'cqitv-tile' }, [
					E('div', { 'class': 'cqitv-tile-label' }, _('运行参数')),
					E('div', { 'class': 'cqitv-tile-main' },
						enabled ? (st.udpxyOn ? _('✔ 运行中') : _('✘ 未运行（等待拨号拉起）')) : _('服务已停用')),
					E('div', { 'class': 'cqitv-tile-sub' }, [
						E('div', {}, _('最大客户端：%s · IGMPv%s').format(st.clients, uci.get('cqitv', 'main', 'igmp_version') || '2')),
						E('div', {}, _('组播续订间隔：-%s 秒（IGMP 重新加组，防止组播表项老化断流）').format(st.mcRenew))
					])
				])
			])
		]);
	},

	renderPlaylistStatusCard: function(st) {
		var self = this;
		var webOrigin = getWebOrigin();
		var table = '';
		if (st.m3u && st.m3u.channels.length) {
			table = E('table', { 'class': 'cqitv-mini-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, _('频道')), E('th', {}, _('HTTP 拉流地址'))
				])),
				E('tbody', {}, st.m3u.channels.map(function(ch) {
					return E('tr', {}, [
						E('td', {}, ch.name),
						E('td', { 'style': 'font-family:monospace;font-size:11.5px;' },
							ch.url.replace(/^https?:\/\/[^/]+/, ''))
					]);
				}))
			]);
		}
		return E('div', { 'class': 'cqitv-status-card' }, [
			E('div', { 'class': 'cqitv-header' }, [
				E('div', { 'class': 'cqitv-title-row' }, [
					E('div', { 'class': 'cqitv-title' }, _('频道表实时状态 (/www/cqitv.m3u)')),
					E('span', { 'class': 'cqitv-pill ' + (st.m3u.count ? 'cqitv-pill-ok' : (st.playlist ? 'cqitv-pill-warn' : 'cqitv-pill-muted')) },
						st.m3u.count ? _('%d 条频道').format(st.m3u.count) : (st.playlist ? _('已启用 · 空') : _('未启用')))
				]),
				E('a', { 'class': 'btn cbi-button cbi-button-action', 'href': webOrigin + '/cqitv.m3u', 'target': '_blank', 'rel': 'noopener noreferrer' }, _('打开频道表'))
			]),
			E('div', { 'class': 'cqitv-grid' }, [
				E('div', { 'class': 'cqitv-tile' }, [
					E('div', { 'class': 'cqitv-tile-label' }, _('订阅入口')),
					E('div', { 'class': 'cqitv-tile-main' }, webOrigin + '/cqitv.m3u'),
					E('div', { 'class': 'cqitv-tile-sub' }, [
						E('div', {}, _('播放器 / IPTV App 直接订阅该地址即可观看全部频道')),
						E('div', {}, _('频道表由安装种子生成，重装/升级不会被覆盖'))
					])
				]),
				E('div', { 'class': 'cqitv-tile' }, [
					E('div', { 'class': 'cqitv-tile-label' }, _('频道统计')),
					E('div', { 'class': 'cqitv-tile-main' }, _('%d 条频道（预览前 %d 条）').format(st.m3u.count, Math.min(12, st.m3u.channels.length))),
					E('div', { 'class': 'cqitv-tile-sub' }, st.m3u.firstUrl ? _('首个频道：%s').format(st.m3u.channels[0].name) : '')
				])
			]),
			table
		]);
	},

	/* ---------- M3U export tool ---------- */
	renderM3uTool: function() {
		var self = this;
		var area = E('textarea', {
			'class': 'cqitv-m3u-textarea',
			'readonly': 'readonly',
			'placeholder': _('尚无频道表内容')
		});
		self.m3uArea = area;
		var update = function() {
			var st = self.statusData;
			area.value = st ? String(st.m3uText || '') : '';
		};
		self._m3uToolUpdate = update;
		update();
		var copyBtn = E('button', {
			'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
			'click': function() {
				if (!area.value)
					return;
				area.focus();
				area.select();
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(area.value).then(function() {
						ui.addTimeLimitedNotification(null, E('p', _('已复制频道表内容到剪贴板。')), 2500, 'notice');
					});
				} else {
					ui.addTimeLimitedNotification(null, E('p', _('已全选频道表内容，可按 Ctrl+C 复制。')), 2500, 'notice');
				}
			}
		}, _('复制频道表'));
		var dlLink = E('a', {
			'class': 'btn cbi-button cbi-button-action',
			'href': getWebOrigin() + '/cqitv.m3u',
			'download': 'cqitv.m3u'
		}, _('下载 .m3u 文件'));
		return E('div', { 'class': 'cqitv-m3u-box' }, [
			E('div', { 'class': 'cqitv-header' }, [
				E('div', { 'class': 'cqitv-title-row' }, [
					E('div', { 'class': 'cqitv-title' }, _('频道表内容导出工具'))
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, [copyBtn, dlLink])
			]),
			area
		]);
	},

	/* ---------- form maps ---------- */
	buildDialMap: function() {
		var m = new form.Map('cqitv', null, null);
		var s = m.section(form.NamedSection, 'main', 'cqitv', _('拓扑与拨号参数配置'));
		s.anonymous = true;
		s.addremove = false;
		s.tab('basic', _('基础拓扑'));
		s.tab('netdev', _('设备段映射'));

		var o;
		o = s.taboption('basic', form.ListValue, 'mode', _('运行模式'),
			_('udpxy 与机顶盒互斥（共用一条 ITV 拨号会话）；切换后需刷新页面更新状态'));
		o.value('router', _('udpxy 单播模式（电脑 / 手机 / 电视看 IPTV）'));
		o.value('stb', _('机顶盒直连模式（机顶盒看电视）'));
		o.default = 'router';
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'stb_mac', _('机顶盒 MAC'),
			_('路由器拨 ITV 时克隆机顶盒 MAC（BRAS 按 MAC 绑定会话）。留空则使用 VLAN 设备上已有 macaddr。格式 aa:bb:cc:dd:ee:ff'));

		o = s.taboption('basic', form.ListValue, 'iptv_interface', _('ITV 网络接口'),
			_('/etc/config/network 中的接口名，用于重启 ITV 口（ifdown/ifup）'));
		['iptv'].concat(this.netifaces || []).forEach(function(v) {
			if (v) o.value(v, v);
		});

		selectable(s, 'basic', 'svc_iface', _('ITV VLAN 子接口'),
			_('用于 PPPoE 拨号的 VLAN 子接口（Linux 设备名）'), 'ct-iptv-svc', this.devices);
		selectable(s, 'basic', 'mc_iface', _('组播 VLAN 子接口'), null, 'ct-iptv-mc', this.devices);
		selectable(s, 'basic', 'bridge', _('ITV 网桥名称'), null, 'br-iptv', this.devices);
		selectable(s, 'basic', 'stb_port', _('连接机顶盒的 LAN 口'),
			_('机顶盒所插的物理 LAN 口（本部署固定使用 lan2）'), 'lan2', this.devices);

		selectable(s, 'netdev', 'svc_netdev', _('VLAN 设备段名'),
			_('/etc/config/network 中该 VLAN 子接口的 device 段名'),
			'luci_iptv_service_vlan', this.netdevs);
		selectable(s, 'netdev', 'bridge_netdev', _('网桥设备段名'),
			_('/etc/config/network 中 ITV 网桥的 device 段名'),
			'luci_iptv_bridge', this.netdevs);
		selectable(s, 'netdev', 'iface', _('组播接口（Linux 设备名）'),
			_('udpxy -m 使用的接口，通常为 ITV PPPoE 接口（如 pppoe-iptv）'),
			'pppoe-iptv', this.devices);

		return m;
	},

	buildUdpxyMap: function() {
		var m = new form.Map('cqitv', null, null);
		var s = m.section(form.NamedSection, 'main', 'cqitv', _('udpxy 运行参数'));
		s.anonymous = true;
		s.addremove = false;

		var o;
		o = s.option(form.Flag, 'enabled', _('启用服务'),
			_('关闭后停止 udpxy 与 ITV 拨号管理（配置保留）'));
		o.default = '1';

		o = s.option(form.Value, 'listen', _('监听地址'));
		o.default = '0.0.0.0';
		o.rmempty = false;

		o = s.option(form.Value, 'port', _('HTTP 端口'));
		o.datatype = 'port';
		o.default = '4022';
		o.rmempty = false;

		o = s.option(form.Value, 'clients', _('最大客户端数'));
		o.datatype = 'uinteger';
		o.default = '10';

		o = s.option(form.ListValue, 'igmp_version', _('IGMP 版本'));
		o.value('2', _('IGMPv2（推荐；运营商交换机通常只接受 v2）'));
		o.value('3', _('IGMPv3'));
		o.default = '2';

		o = s.option(form.Value, 'mc_renew', _('组播续订间隔（秒）'),
			_('udpxy -M 参数：周期性重新发送 IGMP 加入请求，防止上游组播表项老化导致看一段时间后断流。默认 55 秒'));
		o.datatype = 'range(10,600)';
		o.default = '55';
		o.placeholder = '55';

		return m;
	},

	buildPlaylistMap: function() {
		var m = new form.Map('cqitv', null, null);
		var s = m.section(form.NamedSection, 'main', 'cqitv', _('频道表发布'));
		s.anonymous = true;
		s.addremove = false;

		var o = s.option(form.Flag, 'playlist', _('启用播放列表'),
			_('启用后发布 /www/cqitv.m3u，局域网可通过 http://路由器IP/cqitv.m3u 访问；关闭则移除发布副本（种子保留）'));
		o.default = '1';

		return m;
	},

	/* ---------- apply / stop actions ---------- */
	runMapApply: function(mapObj, modalTitle, modalBody, okMsg) {
		var self = this;
		if (!mapObj || this.busyAction)
			return Promise.resolve();
		this.busyAction = true;
		return mapObj.save(null, true).then(function() {
			ui.showModal(modalTitle, [E('p', { 'class': 'spinning' }, modalBody)], 'cbi-modal');
			return callUciCommit('cqitv');
		}).then(function() {
			return fs.exec('/etc/init.d/cqitv', ['restart']);
		}).then(function() {
			ui.hideModal();
			self.busyAction = false;
			ui.addTimeLimitedNotification(null, E('p', okMsg), 3500, 'notice');
			uci.unload('cqitv');
			return Promise.all([
				uci.load('cqitv'),
				self.refreshStatus(false)
			]);
		}).catch(function(err) {
			ui.hideModal();
			self.busyAction = false;
			var msg = (err && err.message) ? err.message : String(err || _('请检查标红字段'));
			ui.addNotification(null, E('p', _('应用失败：%s').format(msg)), 'warning');
		});
	},

	runDisable: function() {
		var self = this;
		if (this.busyAction)
			return;
		this.busyAction = true;
		ui.showModal(_('正在停用 IPTV 服务'), [
			E('p', { 'class': 'spinning' }, _('正在停止 udpxy 并停用 ITV 拨号管理，请稍候...'))
		], 'cbi-modal');
		uci.set('cqitv', 'main', 'enabled', '0');
		Promise.all([callUciCommit('cqitv'), fs.exec('/etc/init.d/cqitv', ['stop'])])
			.then(function() {
				ui.hideModal();
				self.busyAction = false;
				ui.addTimeLimitedNotification(null, E('p', _('IPTV 服务已停用（配置已保留，可随时重新启用）。')), 3000, 'notice');
				uci.unload('cqitv');
				return Promise.all([uci.load('cqitv'), self.refreshStatus(false)]);
			})
			.catch(function(err) {
				ui.hideModal();
				self.busyAction = false;
				ui.addNotification(null, E('p', _('停用失败：%s').format(err && err.message ? err.message : String(err))), 'error');
			});
	},

	switchMode: function() {
		var self = this;
		var cur = this.statusData ? this.statusData.uciMode : 'router';
		var next = (cur === 'router') ? 'stb' : 'router';
		var nextName = (next === 'stb') ? _('机顶盒直连 (stb)') : _('udpxy 单播 (router)');
		ui.showModal(_('确认切换运行模式'), [
			E('p', {}, _('即将切换到「%s」。').format(nextName)),
			E('ul', { 'style': 'margin:6px 0 14px 20px;line-height:1.6;' }, [
				E('li', {}, _('udpxy 与机顶盒共用一条 ITV 拨号会话，切换会重启 ITV 服务；')),
				E('li', {}, _('切换到机顶盒模式后，需重启机顶盒才能拨号观看。'))
			]),
			E('div', { 'class': 'button-row' }, [
				E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral', 'click': function() { ui.hideModal(); } }, _('取消')),
				E('button', {
					'type': 'button', 'class': 'btn cbi-button cbi-button-action',
					'click': function() {
						ui.hideModal();
						fs.exec('/usr/bin/cqitv-mode', [next]).then(function() {
							ui.addTimeLimitedNotification(null,
								E('p', _('已切换到「%s」，页面状态稍后自动刷新。').format(nextName)), 3500, 'notice');
							return self.refreshStatus(false);
						}).catch(function(err) {
							ui.addNotification(null, E('p', _('切换失败：%s').format(err && err.message ? err.message : String(err))), 'error');
						});
					}
				}, _('确认切换'))
			])
		], 'cbi-modal');
	},

	/* ---------- main render ---------- */
	load: function() {
		ensureStylesheet();
		if (typeof window !== 'undefined' && window.location && window.location.hash) {
			var h = window.location.hash.replace(/^#/, '');
			if (h === 'dial' || h === 'udpxy' || h === 'playlist')
				this.activeTab = h;
		}
		var self = this;
		return Promise.all([
			uci.load('cqitv'),
			uci.load('network').catch(function() { return null; }),
			linuxDevs()
		]).then(function(r) {
			self.devices = r[2] || [];
			self.netdevs = uciNetdevs();
			self.netifaces = uciIfaces();
			return self.fetchStatus();
		});
	},

	render: function(st) {
		var self = this;
		this.statusData = st;

		this.dialMap = this.buildDialMap();
		this.udpxyMap = this.buildUdpxyMap();
		this.playlistMap = this.buildPlaylistMap();

		var wrap = E('div', { 'class': 'cqitv-wrap' }, [
			E('div', { 'class': 'cqitv-hero' }, [
				E('div', { 'class': 'cqitv-hero-title' }, _('CQCU IPTV 中心')),
				E('div', { 'class': 'cqitv-hero-sub' }, _('重庆联通 ITV 专网 · 点击下方三张功能卡片切换「专网拨号」「组播转单播」与「频道表发布」'))
			]),
			E('div', {}, '')  /* nav placeholder, filled below */
		]);

		/* nav cards */
		var navSlot = wrap.lastElementChild;
		this.navEl = navSlot;
		dom.content(navSlot, this.renderTopNavCards(st));

		/* three panels */
		var mkPanel = function(tabId, statusKey, mapObj, buttonRow, extraCard) {
			var panel = E('div', { 'class': 'cqitv-panel' + (self.activeTab === tabId ? ' is-active' : ''), 'data-tab': tabId });
			var statusSlot = E('div', {});
			self.panelEls[statusKey] = statusSlot;
			panel.appendChild(statusSlot);
			var mapSlot = E('div', { 'class': 'cqitv-map-slot' });
			panel.appendChild(mapSlot);
			if (mapObj)
				mapObj.render().then(function(node) {
					dom.content(mapSlot, node);
				}).catch(function() {});
			if (buttonRow)
				panel.appendChild(buttonRow);
			if (extraCard)
				panel.appendChild(extraCard);
			return panel;
		};

		var dialButtons = E('div', { 'class': 'cqitv-button-row' }, [
			E('button', {
				'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
				'click': ui.createHandlerFn(this, function() { self.switchMode(); })
			}, _('切换运行模式')),
			E('button', {
				'type': 'button', 'class': 'btn cbi-button cbi-button-reset',
				'click': ui.createHandlerFn(this, function() { self.runDisable(); })
			}, _('停用 IPTV 服务')),
			E('button', {
				'type': 'button', 'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(this, function() {
					return self.runMapApply(self.dialMap,
						_('正在应用拓扑与拨号配置'),
						_('正在提交 UCI 配置并重启 ITV 服务，请稍候...'),
						_('拓扑与拨号配置已应用。'));
				})
			}, _('应用配置'))
		]);

		var udpxyButtons = E('div', { 'class': 'cqitv-button-row' }, [
			E('button', {
				'type': 'button', 'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(this, function() {
					return self.runMapApply(self.udpxyMap,
						_('正在应用 udpxy 运行参数'),
						_('正在提交 UCI 配置并重启 udpxy，请稍候...'),
						_('udpxy 运行参数已应用。'));
				})
			}, _('启用并应用单播转换'))
		]);

		var playlistButtons = E('div', { 'class': 'cqitv-button-row' }, [
			E('button', {
				'type': 'button', 'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(this, function() {
					return self.runMapApply(self.playlistMap,
						_('正在应用频道表发布设置'),
						_('正在提交 UCI 配置并重启服务，请稍候...'),
						_('频道表发布设置已应用。'));
				})
			}, _('应用发布设置'))
		]);

		wrap.appendChild(mkPanel('dial', 'dial-status', this.dialMap, dialButtons, null));
		wrap.appendChild(mkPanel('udpxy', 'udpxy-status', this.udpxyMap, udpxyButtons, null));
		wrap.appendChild(mkPanel('playlist', 'playlist-status', this.playlistMap, playlistButtons, this.renderM3uTool()));

		/* initial status cards */
		this.applyStatusSnapshot(st);

		poll.add(function() {
			return self.refreshStatus(true).then(function() {
				if (self._m3uToolUpdate && self.m3uArea)
					self._m3uToolUpdate();
			});
		}, 5);

		return wrap;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
