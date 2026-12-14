'use strict';
'require view';
'require dom';
'require fs';
'require poll';

/*
 * Страница Status → UPS Status.
 * Источник данных — локальный NUT: upsc -l и upsc <имя>.
 * Файл кладётся в /www/luci-static/resources/view/status/, пункт меню —
 * в /usr/share/luci/menu.d/luci-app-ups-status.json.
 */

var UPSC = '/usr/bin/upsc';
var DEFAULT_UPS = 'smart750@localhost';
var CACHE_MS = 15000;

function hasFlag(list, flag) {
	return list.indexOf(flag) >= 0;
}

function toNum(value) {
	var n = parseFloat(value);

	return isFinite(n) ? n : null;
}

function parseVars(text) {
	var vars = {};

	String(text || '').split(/\r?\n/).forEach(function(line) {
		var idx = line.indexOf(':'),
		    key, val;

		if (idx <= 0)
			return;

		key = line.substring(0, idx).trim();
		val = line.substring(idx + 1).trim();

		if (key !== '')
			vars[key] = val;
	});

	return vars;
}

function statusInfo(flags) {
	var list = String(flags || '').split(/\s+/).filter(function(s) { return s !== ''; }),
	    primary;

	if (hasFlag(list, 'FSD'))
		primary = { text: _('Аварийное отключение'), cls: 'danger' };
	else if (hasFlag(list, 'OB') && hasFlag(list, 'LB'))
		primary = { text: _('Батарея разряжена'), cls: 'danger' };
	else if (hasFlag(list, 'OB'))
		primary = { text: _('Работа от батареи'), cls: 'warning' };
	else if (hasFlag(list, 'OL'))
		primary = { text: _('Работа от сети'), cls: 'success' };
	else if (hasFlag(list, 'OFF'))
		primary = { text: _('Выключен'), cls: 'notice' };
	else
		primary = { text: list.length ? flags : '—', cls: 'notice' };

	return { primary: primary, flags: list };
}

function fmtRuntime(sec) {
	sec = toNum(sec);

	if (sec == null)
		return null;

	var h = Math.floor(sec / 3600),
	    m = Math.round((sec % 3600) / 60);

	return (h > 0) ? _('%d ч %d мин').format(h, m) : _('%d мин').format(m);
}

function fmtTime(ts) {
	if (!ts)
		return '—';

	var d = new Date(ts);

	return '%02d:%02d:%02d'.format(d.getHours(), d.getMinutes(), d.getSeconds());
}

function chip(text, cls) {
	var kind = 'label', style = 'margin-left:0';

	if (cls == 'success' || cls == 'warning' || cls == 'notice')
		kind += ' ' + cls;
	else if (cls == 'danger')
		style += ';background-color:var(--error-color-high);color:var(--on-error-color)';

	return E('span', { 'class': kind, 'style': style }, [ text ]);
}

function card(label, value, sub) {
	return E('div', {
		'style': 'border:1px solid var(--border-color-high);border-radius:4px;' +
		         'padding:10px 12px;background:linear-gradient(var(--background-color-high),var(--background-color-medium))'
	}, [
		E('div', { 'style': 'font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--text-color-medium)' }, [ label ]),
		E('div', { 'style': 'font-size:20px;font-weight:700;margin-top:2px' }, [ value ]),
		sub ? E('div', { 'style': 'font-size:11px;color:var(--text-color-medium)' }, [ sub ]) : ''
	]);
}

function row(label, value) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'width': '33%' }, [ label ]),
		E('td', { 'class': 'td left' }, [ value ])
	]);
}

function table(rows) {
	return E('table', { 'class': 'table' }, rows);
}

function section(title, content) {
	return E('div', { 'style': 'margin-bottom:18px' }, [
		E('h3', { 'style': 'margin-bottom:6px' }, [ title ]),
		content
	]);
}

return view.extend({
	title: _('UPS Status'),
	name: null,
	cache: null,
	cacheAt: 0,

	resolveName: function() {
		var self = this;

		if (this.name)
			return Promise.resolve(this.name);

		return fs.exec(UPSC, [ '-l' ]).then(function(res) {
			var name = String((res && res.stdout) || '').split(/\r?\n/)[0].trim();

			return name || DEFAULT_UPS;
		}).catch(function() {
			return DEFAULT_UPS;
		});
	},

	load: function() {
		var now = Date.now(),
		    self = this;

		if (this.cache && (now - this.cacheAt) < CACHE_MS)
			return Promise.resolve(this.cache);

		return this.resolveName().then(function(name) {
			self.name = name;
			return fs.exec(UPSC, [ name ]);
		}).then(function(res) {
			var stdout = String((res && res.stdout) || ''),
			    result;

			if (!res || res.code != 0 || stdout.trim() === '') {
				result = {
					error: {
						ups: self.name,
						message: (res && res.stderr) ? String(res.stderr).trim() : _('пустой ответ')
					}
				};
			}
			else {
				result = { vars: parseVars(stdout), at: now, name: self.name };
			}

			self.cache = result;
			self.cacheAt = now;

			return result;
		}).catch(function(err) {
			var result = { error: { ups: self.name, message: err.message || String(err) } };

			self.cache = result;
			self.cacheAt = now;

			return result;
		});
	},

	body: function(data) {
		if (!data || data.error) {
			return E('div', { 'class': 'alert-message danger' }, [
				E('p', {}, [
					E('strong', {}, [ _('Нет данных от NUT') ]),
					' — ',
					_('проверьте сервис nut-server')
				]),
				E('p', { 'style': 'font-size:11px;white-space:pre-wrap' }, [
					_('upsc %s: %s').format((data && data.error.ups) || DEFAULT_UPS,
					                       (data && data.error.message) || _('пустой ответ'))
				])
			]);
		}

		var v = data.vars || {},
		    st = statusInfo(v['ups.status']),
		    list = st.flags,
		    ob = hasFlag(list, 'OB'),
		    ol = hasFlag(list, 'OL'),
		    lb = hasFlag(list, 'LB'),
		    rb = hasFlag(list, 'RB'),
		    vin = toNum(v['input.voltage']),
		    charge = toNum(v['battery.charge']),
		    runtime = toNum(v['battery.runtime']),
		    nodes = [];

		if (st.primary.cls == 'warning' || st.primary.cls == 'danger') {
			var parts = [];

			if (charge != null)
				parts.push(_('заряд %d%%').format(Math.round(charge)));
			if (runtime != null)
				parts.push(_('запас %s').format(fmtRuntime(runtime)));

			nodes.push(E('div', {
				'class': 'alert-message ' + (st.primary.cls == 'danger' ? 'danger' : 'warning')
			}, [
				E('p', {}, [ E('strong', {}, [ st.primary.text ]),
				             (parts.length ? ' — ' + parts.join(', ') : '') ])
			]));
		}

		var cards = [
			card(_('Состояние'), E('span', { 'class': 'label ' + (st.primary.cls == 'danger' ? '' : st.primary.cls),
			                                'style': st.primary.cls == 'danger' ? 'margin-left:0;background-color:var(--error-color-high);color:var(--on-error-color)' : 'margin-left:0' },
			                       [ st.primary.text ])),
			card(_('Заряд батареи'), (charge == null) ? '—' : '%d%%'.format(Math.round(charge)),
			     (v['battery.voltage'] ? '%.2f В'.format(toNum(v['battery.voltage'])) : '')),
			card(_('Автономия'), fmtRuntime(runtime) || '—'),
			card(_('Нагрузка'), v['ups.load'] ? '%d%%'.format(toNum(v['ups.load'])) : '—'),
			card(_('Вход'), (vin == null) ? '—' : '%.1f В'.format(vin),
			     (vin != null && vin <= 0 && ob) ? _('нет сети') : (v['input.frequency'] ? '%.1f Гц'.format(toNum(v['input.frequency'])) : '')),
			card(_('Выход'), v['output.voltage'] ? '%.1f В'.format(toNum(v['output.voltage'])) : '—'),
			card(_('Температура'), v['ups.temperature'] ? '%.1f °C'.format(toNum(v['ups.temperature'])) : '—')
		];

		nodes.push(E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:18px'
		}, cards));

		nodes.push(section(_('Устройство'), table([
			row(_('Модель'), v['device.model'] || v['ups.model'] || '—'),
			row(_('Серийный номер'), v['device.serial'] || v['ups.serial'] || '—'),
			row(_('Прошивка'), [ (v['ups.firmware'] || '—'), (v['ups.firmware.aux'] ? ' / ' + v['ups.firmware.aux'] : '') ].join('')),
			row(_('Дата производства'), v['ups.mfr.date'] || '—'),
			row(_('Дата замены батареи'), v['battery.date'] || '—'),
			row(_('Идентификатор'), v['ups.id'] || '—')
		])));

		nodes.push(section(_('Батарея'), table([
			row(_('Статус'), chip(st.primary.text, st.primary.cls)),
			row(_('Заряд'), (charge == null) ? '—' : '%d%%'.format(Math.round(charge))),
			row(_('Напряжение'), v['battery.voltage'] ? '%.2f В'.format(toNum(v['battery.voltage'])) : '—'),
			row(_('Автономия'), fmtRuntime(runtime) || '—'),
			row(_('Порог низкого заряда'), (v['battery.runtime.low'] ? fmtRuntime(v['battery.runtime.low']) : '—')),
			row(_('Порог перезапуска'), v['battery.charge.restart'] ? '%d%%'.format(toNum(v['battery.charge.restart'])) : '—'),
			row(_('Количество батарей'), v['battery.packs'] || '—'),
			row(_('Замена батареи'), rb ? _('требуется') : _('не требуется'))
		])));

		nodes.push(section(_('Вход'), table([
			row(_('Напряжение'), (vin == null) ? '—' : '%.1f В'.format(vin)),
			row(_('Частота'), v['input.frequency'] ? '%.1f Гц'.format(toNum(v['input.frequency'])) : '—'),
			row(_('Минимум / максимум'), [ (v['input.voltage.minimum'] ? '%.1f' : '').format(toNum(v['input.voltage.minimum'])),
			                               (v['input.voltage.maximum'] ? '%.1f В' : '').format(toNum(v['input.voltage.maximum'])) ].join(' / ') || '—'),
			row(_('Порог перехода'), [ (v['input.transfer.low'] ? v['input.transfer.low'] + ' В' : ''), (v['input.transfer.high'] ? v['input.transfer.high'] + ' В' : '') ].join(' / ') || '—'),
			row(_('Чувствительность'), v['input.sensitivity'] || '—'),
			row(_('Причина перехода'), v['input.transfer.reason'] || '—')
		])));

		nodes.push(section(_('Выход'), table([
			row(_('Напряжение'), v['output.voltage'] ? '%.1f В'.format(toNum(v['output.voltage'])) : '—'),
			row(_('Номинал'), v['output.voltage.nominal'] ? v['output.voltage.nominal'] + ' В' : '—'),
			row(_('Частота'), v['input.frequency'] ? '%.1f Гц'.format(toNum(v['input.frequency'])) : '—'),
			row(_('Нагрузка'), v['ups.load'] ? '%d%%'.format(toNum(v['ups.load'])) : '—'),
			row(_('Ток'), v['output.current'] ? '%.2f А'.format(toNum(v['output.current'])) : '—')
		])));

		nodes.push(section(_('Самопроверка'), table([
			row(_('Интервал'), v['ups.test.interval'] ? _('%d дн.').format(Math.round(toNum(v['ups.test.interval']) / 86400)) : '—'),
			row(_('Результат'), v['ups.test.result'] || '—')
		])));

		/* Значения, которые видит Zabbix (APC MIB), — чтобы страница совпадала с мониторингом */
		var batteryStatus = lb ? 3 : 2,
		    outputStatus = ob ? 3 : (ol ? 2 : 1),
		    failCause = ob ? ((vin == null || vin <= 0) ? 4 : 3) : 1;

		nodes.push(section(_('Как в Zabbix (APC MIB)'), table([
			row('upsBasicBatteryStatus', batteryStatus + ' (' + (lb ? _('разряжена') : _('норма')) + ')'),
			row('upsAdvBatteryReplaceIndicator', (rb ? 2 : 1) + ' (' + (rb ? _('нужна замена') : _('не нужна')) + ')'),
			row('upsAdvBatteryRunTimeRemaining', (runtime != null ? String(runtime * 100) : '0') + ' (' + (fmtRuntime(runtime) || '—') + ')'),
			row('upsBasicOutputStatus', outputStatus + ' (' + (ob ? _('на батарее') : (ol ? _('от сети') : _('неизвестно'))) + ')'),
			row('upsAdvInputLineFailCause', failCause + ' (' + (failCause == 4 ? _('пропадание сети') : (failCause == 3 ? _('просадка') : _('нет перехода'))) + ')'),
			row('upsAdvBatteryNumOfBattPacks', '0')
		])));

		nodes.push(section(_('Драйвер NUT'), table([
			row(_('Драйвер'), v['driver.name'] || '—'),
			row(_('Версия'), v['driver.version'] || '—'),
			row(_('Порт'), v['driver.parameter.port'] || '—'),
			row(_('Интервал опроса'), v['driver.parameter.pollinterval'] ? v['driver.parameter.pollinterval'] + ' с' : '—')
		])));

		var raw = [];

		Object.keys(v).sort().forEach(function(key) {
			raw.push(row(key, v[key]));
		});

		nodes.push(E('details', {}, [
			E('summary', { 'style': 'cursor:pointer;color:var(--primary-color-high)' }, [ _('Все переменные NUT (%d)').format(raw.length) ]),
			table(raw)
		]));

		nodes.push(E('div', { 'style': 'margin-top:6px;font-size:11px;color:var(--text-color-medium)' }, [
			_('ИБП %s · обновлено %s · NUT %s').format(data.name || DEFAULT_UPS, fmtTime(data.at), v['driver.version'] || '—')
		]));

		return E('div', {}, nodes);
	},

	render: function(data) {
		var self = this,
		    container = E('div', {}, [ this.body(data) ]);

		poll.add(function() {
			return self.load().then(function(d) {
				dom.content(container, self.body(d));
			});
		}, 10);

		return E('div', {}, [
			E('h2', {}, [ _('UPS Status') ]),
			container
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
