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
   ZTE IPTV page shipped with QWRT, and the m3u/txt playlist converter
   was adapted from the luci-app-zte-iptv view of the ZWRT project
   (https://github.com/fxfall/ZWRT, GPL-2.0). This file is therefore
   provided under GPL-2.0; all other files of this repository remain
   MIT-licensed. See README.md for details. */

var CSS_ID = 'cqitv-css-v2';

function ensureStylesheet() {
	if (typeof document === 'undefined' || document.getElementById(CSS_ID))
		return;
	var link = document.createElement('link');
	link.id = CSS_ID;
	link.rel = 'stylesheet';
	link.href = L.resource('cqitv/cqitv.css') + '?v=2';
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

/* ---------- playlist converter (m3u/txt groupcast -> HTTP unicast) ---------- */

/* Convert one stream URL. pathPrefix: 'rtp' | 'udp' | 'rtp/udp'.
   Multicast rtp/udp URLs become http://base/<prefix>/239.x.x.x:port
   (optionally keeping/adding an ?fcc= query), rtsp URLs become
   http://base/rtsp/<rest> when rtsp proxying is requested. */
function convertSingleStreamUrl(rawUrl, baseUrl, pathPrefix, fallbackFcc, convertRtsp) {
	var u = String(rawUrl || '').trim();
	if (!u)
		return { url: u, changed: false, kind: 'other' };
	var base = String(baseUrl || '').trim().replace(/\/+$/, '');
	if (!base)
		return { url: u, changed: false, kind: 'other' };
	var mcast = u.match(/^(rtp|udp):\/\/(?:@)?([0-9]{1,3}(?:\.[0-9]{1,3}){3}:[0-9]{1,5})(?:\/)?(\?[^\s"']*)?$/i);
	if (mcast) {
		var addrPort = mcast[2];
		var rawQuery = mcast[3] ? mcast[3].slice(1) : '';
		var params = [], hasFcc = false;
		if (rawQuery) {
			rawQuery.split('&').forEach(function(kv) {
				if (!kv) return;
				if (/^fcc=/i.test(kv)) hasFcc = true;
				params.push(kv);
			});
		}
		if (!hasFcc && fallbackFcc)
			params.push('fcc=' + fallbackFcc);
		var out = base + '/' + pathPrefix + '/' + addrPort + (params.length ? ('?' + params.join('&')) : '');
		return { url: out, changed: true, kind: 'mcast' };
	}
	if (convertRtsp && /^rtsp:\/\//i.test(u)) {
		return { url: base + '/rtsp/' + u.replace(/^rtsp:\/\//i, ''), changed: true, kind: 'rtsp' };
	}
	return { url: u, changed: false, kind: 'other' };
}

/* Batch-convert a pasted playlist. Accepts a full #EXTM3U file or a plain
   TXT list of "channel name,rtp://239.x.x.x:port" lines (with optional
   "group,#genre#" separators). Returns the converted M3U text plus counters. */
function convertPlaylistBatch(rawText, opts) {
	var text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	var lines = text.split('\n');
	var baseUrl = opts.baseUrl || '';
	var pathPrefix = opts.pathPrefix || 'rtp';
	var fallbackFcc = (opts.fallbackFcc || '').trim();
	var convertRtsp = opts.convertRtsp !== false;
	var isExtM3u = /^\s*#EXTM3U/im.test(text) || /^\s*#EXTINF/im.test(text);
	var outLines = [], mcastCount = 0, rtspCount = 0, currentGroup = 'IPTV';
	var countConv = function(conv) {
		if (!conv.changed) return;
		if (conv.kind === 'mcast') mcastCount++;
		else if (conv.kind === 'rtsp') rtspCount++;
	};
	if (isExtM3u) {
		lines.forEach(function(line) {
			var trimmed = line.trim();
			if (!trimmed) { outLines.push(''); return; }
			if (trimmed.charAt(0) === '#') {
				if (convertRtsp && /catchup-source="/i.test(line)) {
					line = line.replace(/catchup-source="([^"]+)"/ig, function(full, innerUrl) {
						var r = convertSingleStreamUrl(innerUrl, baseUrl, pathPrefix, '', true);
						if (r.changed) { rtspCount++; return 'catchup-source="' + r.url + '"'; }
						return full;
					});
				}
				outLines.push(line);
				return;
			}
			var conv = convertSingleStreamUrl(trimmed, baseUrl, pathPrefix, fallbackFcc, convertRtsp);
			countConv(conv);
			outLines.push(conv.url);
		});
	} else {
		outLines.push('#EXTM3U');
		lines.forEach(function(line) {
			var trimmed = line.trim();
			if (!trimmed) return;
			if (/,#genre#/i.test(trimmed)) {
				currentGroup = trimmed.split(',')[0].trim() || 'IPTV';
				return;
			}
			var commaIdx = trimmed.indexOf(',');
			if (commaIdx > 0 && /:\/\//.test(trimmed.slice(commaIdx + 1))) {
				var chName = trimmed.slice(0, commaIdx).trim();
				var conv = convertSingleStreamUrl(trimmed.slice(commaIdx + 1).trim(), baseUrl, pathPrefix, fallbackFcc, convertRtsp);
				countConv(conv);
				outLines.push('#EXTINF:-1 group-title="' + currentGroup.replace(/"/g, '') + '",' + chName);
				outLines.push(conv.url);
				return;
			}
			var single = convertSingleStreamUrl(trimmed, baseUrl, pathPrefix, fallbackFcc, convertRtsp);
			if (single.changed) {
				countConv(single);
				outLines.push('#EXTINF:-1 group-title="' + currentGroup + '",CH-' + (mcastCount + rtspCount));
				outLines.push(single.url);
			} else {
				outLines.push(line);
			}
		});
	}
	return { output: outLines.join('\n').trim() + '\n', mcastCount: mcastCount, rtspCount: rtspCount };
}

/* Reverse the published playlist back into a plain multicast source list:
   http://host:port/[rtp/][udp|rtp]/addr:port becomes rtp://addr:port.
   Used to pre-fill the converter with the live channel-table data. */
function reverseToMcastSource(m3uText) {
	var text = String(m3uText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
	var out = [], converted = 0, pending = [];
	text.split('\n').forEach(function(line) {
		var l = line.trim();
		if (!l) return;
		if (l.charAt(0) === '#') {
			if (/^#EXTINF/i.test(l))
				pending.push(l);
			return; /* drop plain comments / #EXTM3U */
		}
		var m = l.match(/^https?:\/\/[^\/]+\/(?:rtp\/udp\/|udp\/|rtp\/)([0-9]{1,3}(?:\.[0-9]{1,3}){3}:[0-9]{1,5})(?:\?[^\s]*)?$/i);
		if (m) {
			pending.forEach(function(p) { out.push(p); });
			pending = [];
			out.push('rtp://' + m[1]);
			converted++;
		} else {
			pending = []; /* non-stream / non-udpxy URL: drop its EXTINF too */
		}
	});
	if (!converted)
		return '';
	return out.join('\n') + '\n';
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
		if (st.uciMode === 'stb') {
			t1 = st.stbLink ? 'ok' : 'warn';
			b1 = _('已停止拨号');
			m1 = st.stbLink ? _('机顶盒链路通 (LAN2)') : _('机顶盒链路断');
			d1 = _('机顶盒直连模式：由机顶盒自行拨号，路由器不拨 ITV 专网');
		} else if (st.dialUp) {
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
		if (st.uciMode === 'stb') {
			t2 = 'muted';
			b2 = _('已停用');
			m2 = getOrigin(st.port);
			d2 = _('机顶盒模式下 udpxy 停用（与机顶盒互斥）；切回单播模式后自动恢复');
		} else if (st.udpxyOn) {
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
		var main1 = enabled
			? (st.uciMode === 'stb'
				? _('已停止拨号（机顶盒自行拨号）')
				: (st.ipaddr ? st.ipaddr : _('等待获取专网 IPv4...')))
			: _('服务已停用');

		var sub1 = [ E('div', {}, _('接口：%s · 运行时长：%s').format('pppoe-iptv', fmtDuration(st.uptime))) ];
		if (st.iface && st.iface.up === false)
			sub1.push(E('div', {}, _('network.iptv 接口当前处于 down 状态，可尝试重新拨号')));

		var stbTile = enabled && st.uciMode === 'stb'
			? (st.stbLink ? _('机顶盒链路通') : _('机顶盒链路断（请重启机顶盒）'))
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
				E('span', { 'class': 'cqitv-pill ' + (enabled ? (st.uciMode === 'stb' ? 'cqitv-pill-muted' : (st.dialUp ? 'cqitv-pill-ok' : 'cqitv-pill-warn')) : 'cqitv-pill-muted') },
					enabled ? (st.uciMode === 'stb' ? _('已停止拨号') : (st.dialUp ? _('拨号在线') : _('正在拨号...'))) : _('未启用'))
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
		var uStb = st.uciMode === 'stb';
		var origin = getOrigin(st.udpxyPort || st.port || '4022');
		return E('div', { 'class': 'cqitv-status-card' }, [
			E('div', { 'class': 'cqitv-header' }, [
				E('div', { 'class': 'cqitv-title-row' }, [
					E('div', { 'class': 'cqitv-title' }, _('组播转单播实时状态 (udpxy)')),
					E('span', { 'class': 'cqitv-pill ' + (st.udpxyOn ? 'cqitv-pill-ok' : (enabled && !uStb ? 'cqitv-pill-warn' : 'cqitv-pill-muted')) },
						st.udpxyOn ? _('运行中 · 端口 %s').format(st.udpxyPort || st.port)
							: (enabled ? (uStb ? _('已停用（机顶盒模式）') : _('未运行')) : _('未启用')))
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
						enabled ? (st.udpxyOn ? _('运行中')
							: (uStb ? _('已停用（机顶盒模式）') : _('未运行（等待拨号拉起）'))) : _('服务已停用')),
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

	/* ---------- M3U / TXT converter tool ---------- */
	renderM3uTool: function() {
		var self = this;
		var st = self.statusData || {};
		var port = st.port || uci.get('cqitv', 'main', 'port') || '4022';

		var baseInput = E('input', {
			'type': 'text', 'class': 'cbi-input-text',
			'value': getOrigin(port)
		});
		var protoSelect = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'rtp' }, '/rtp/239.x.x.x:port（推荐，rtp2httpd / msd_lite / udpxy 通用）'),
			E('option', { 'value': 'rtp/udp' }, '/rtp/udp/239.x.x.x:port（兼容部分播放器与服务）'),
			E('option', { 'value': 'udp' }, '/udp/239.x.x.x:port（udpxy 原生格式）')
		]);
		var fccInput = E('input', {
			'type': 'text', 'class': 'cbi-input-text', 'value': '',
			'placeholder': _('可选，仅 rtp2httpd / msd_lite 支持 ?fcc=；udpxy 请留空')
		});
		var rtspCheck = E('input', { 'type': 'checkbox' });

		var srcArea = E('textarea', {
			'class': 'cqitv-m3u-textarea',
			'placeholder': _('在此粘贴组播 M3U 列表或「频道名,rtp://225.0.4.x:端口」文本...')
		});
		var dstArea = E('textarea', {
			'class': 'cqitv-m3u-textarea',
			'readonly': 'readonly',
			'placeholder': _('点击下方「一键转换为 HTTP 播放列表」后生成可直接导入 APTV / TiviMate / Kodi / VLC 的 M3U 内容...')
		});
		var statSpan = E('span', { 'class': 'cqitv-pill cqitv-pill-muted' }, _('等待输入组播源'));

		var dlLink = E('a', {
			'class': 'btn cbi-button cbi-button-apply',
			'download': 'cqitv-unicast.m3u', 'href': '#',
			'style': 'text-decoration:none;',
			'click': function(ev) {
				if (!dstArea.value && srcArea.value && srcArea.value.trim())
					runConvert();
				if (!dstArea.value) {
					ev.preventDefault();
					ui.addNotification(null, E('p', _('请先粘贴并转换组播列表后再下载。')), 'warning');
				}
			}
		}, _('下载 .m3u 文件'));

		var updateDownloadBlob = function(content) {
			if (typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL)
				return;
			if (self.lastBlobUrl)
				URL.revokeObjectURL(self.lastBlobUrl);
			var b = new Blob([content], { type: 'text/plain;charset=utf-8' });
			self.lastBlobUrl = URL.createObjectURL(b);
			dlLink.setAttribute('href', self.lastBlobUrl);
		};

		var runConvert = function() {
			var raw = srcArea.value;
			if (!raw || !raw.trim()) {
				ui.addNotification(null, E('p', _('请先粘贴原始组播 M3U 或 TXT 列表，或点击「填入示例源」体验。')), 'warning');
				return;
			}
			var res = convertPlaylistBatch(raw, {
				baseUrl: baseInput.value,
				pathPrefix: protoSelect.value,
				fallbackFcc: fccInput.value,
				convertRtsp: rtspCheck.checked
			});
			dstArea.value = res.output;
			updateDownloadBlob(res.output);
			statSpan.className = 'cqitv-pill cqitv-pill-ok';
			statSpan.textContent = _('已转换 %d 个组播频道 · %d 条 RTSP 回看源').format(res.mcastCount, res.rtspCount);
		};

		var filePicker = E('label', {
			'class': 'btn cbi-button cbi-button-neutral',
			'style': 'margin:0;cursor:pointer;'
		}, [
			_('导入本地 .m3u/.txt 文件'),
			E('input', {
				'type': 'file', 'accept': '.m3u,.m3u8,.txt',
				'style': 'display:none;',
				'change': function(ev) {
					var f = ev.target.files && ev.target.files[0];
					if (!f) return;
					var reader = new FileReader();
					reader.onload = function(e) {
						srcArea.value = String(e.target.result || '');
						runConvert();
					};
					reader.readAsText(f, 'UTF-8');
				}
			})
		]);

		var loadPublished = E('button', {
			'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
			'click': function() {
				var txt = self.statusData ? String(self.statusData.m3uText || '') : '';
				if (!txt.trim()) {
					ui.addNotification(null, E('p', _('当前发布目录 /www/cqitv.m3u 暂无内容，请先启用播放列表发布。')), 'warning');
					return;
				}
				var src = reverseToMcastSource(txt) || txt;
				srcArea.value = src;
				runConvert();
			}
		}, _('载入当前发布频道表'));

		/* Pre-fill the source pane with the live channel-table data
		   (published playlist reversed back to multicast form) and run
		   the conversion once so both panes show real data. */
		if (String(st.m3uText || '').trim()) {
			var initialSrc = reverseToMcastSource(st.m3uText);
			if (initialSrc) {
				srcArea.value = initialSrc;
				runConvert();
			}
		}

		return E('div', { 'class': 'cqitv-m3u-box' }, [
			E('div', { 'class': 'cqitv-header', 'style': 'margin-bottom:2px;' }, [
				E('div', { 'class': 'cqitv-title-row' }, [
					E('div', { 'class': 'cqitv-title' }, _('内置 M3U / TXT 组播源一键转 HTTP 导出工具')),
					statSpan
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, [
					filePicker,
					E('button', {
						'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
						'click': function() {
							srcArea.value = '#EXTM3U\n'
								+ '#EXTINF:-1 group-title="超清",CCTV-1 高清\n'
								+ 'rtp://225.0.4.74:7980\n'
								+ '#EXTINF:-1 group-title="超清",重庆卫视高清\n'
								+ 'udp://@225.0.4.14:7980\n'
								+ 'CCTV-3,rtp://225.0.4.13:7980\n';
							runConvert();
						}
					}, _('填入示例源'))
				])
			]),
			E('div', { 'class': 'cqitv-m3u-controls' }, [
				E('div', { 'class': 'cqitv-m3u-field' }, [
					E('label', {}, _('路由器单播地址前缀')), baseInput
				]),
				E('div', { 'class': 'cqitv-m3u-field' }, [
					E('label', {}, _('输出路径格式')), protoSelect
				]),
				E('div', { 'class': 'cqitv-m3u-field' }, [
					E('label', {}, _('默认补充 FCC 服务器（可选）')), fccInput
				])
			]),
			E('label', { 'style': 'display:inline-flex;align-items:center;gap:7px;font-size:12.5px;cursor:pointer;' }, [
				rtspCheck,
				E('span', {}, _('同时将播放列表与 catchup-source 中的 rtsp:// 回看地址转换为路由器 /rtsp/... 代理路径（需路由器提供 rtsp 代理；udpxy 不支持）'))
			]),
			E('div', { 'class': 'cqitv-m3u-panes' }, [
				E('div', { 'class': 'cqitv-m3u-field' }, [
					E('label', {}, _('原始组播 M3U 或「频道名,rtp://...」列表')), srcArea
				]),
				E('div', { 'class': 'cqitv-m3u-field' }, [
					E('label', {}, _('转换后 HTTP 直播 M3U 列表')), dstArea
				])
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;' }, [
				loadPublished,
				E('button', {
					'type': 'button', 'class': 'btn cbi-button cbi-button-action',
					'click': runConvert
				}, _('一键转换为 HTTP 播放列表')),
				E('button', {
					'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
					'click': function() {
						if (!dstArea.value) runConvert();
						if (!dstArea.value) return;
						dstArea.focus();
						dstArea.select();
						if (navigator.clipboard && navigator.clipboard.writeText) {
							navigator.clipboard.writeText(dstArea.value).then(function() {
								ui.addTimeLimitedNotification(null, E('p', _('已复制转换后的 M3U 列表到剪贴板。')), 2500, 'notice');
							});
						} else {
							ui.addTimeLimitedNotification(null, E('p', _('已全选转换结果，可按 Ctrl+C / Cmd+C 复制。')), 2500, 'notice');
						}
					}
				}, _('复制转换结果')),
				dlLink
			])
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
			uci.load('design').catch(function() { return null; }),
			linuxDevs()
		]).then(function(r) {
			self.devices = r[3] || [];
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

		/* luci-theme-design colour mode: "dark"/"light" (forced) sets
		   data-cqtheme on the wrapper so cqitv.css can pick the matching
		   palette; "normal" (follow system) needs no flag here because the
		   stylesheet mirrors the theme's own prefers-color-scheme handling. */
		var designMode = uci.get('design', '@global[0]', 'mode');
		if (designMode === 'dark' || designMode === 'light')
			wrap.setAttribute('data-cqtheme', designMode);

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
			return self.refreshStatus(true);
		}, 5);

		return wrap;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
