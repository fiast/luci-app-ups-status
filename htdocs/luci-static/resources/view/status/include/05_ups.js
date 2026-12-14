'use strict';
'require baseclass';
'require fs';

/*
 * Виджет «ИБП» для страницы Status → Overview в LuCI.
 *
 * Источник данных — локальный сервер NUT:
 *     /usr/bin/upsc smart750@localhost
 *
 * Файл кладётся в /www/luci-static/resources/view/status/include/,
 * LuCI сам подхватывает оттуда все *.js как секции обзора и опрашивает
 * их через load()/render(). Виджет ничего не пишет на диск, upsc
 * запускается не чаще одного раза в 15 секунд.
 */

var DEFAULT_UPS = 'smart750@localhost';
var UPSC_PATH = '/usr/bin/upsc';
var CACHE_MS = 15000;

var COLORS = {
	ok: 'var(--success-color-medium)',
	warn: 'var(--warn-color-medium)',
	crit: 'var(--error-color-medium)',
	info: 'var(--primary-color-medium)'
};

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

function bar(pct, title, kind) {
	pct = Math.max(0, Math.min(100, (pct != null) ? pct : 0));

	return E('div', {
		'class': 'cbi-progressbar',
		'title': title
	}, [
		E('div', {
			'style': 'width:%.2f%%;background-color:%s'.format(pct, COLORS[kind] || COLORS.info)
		})
	]);
}

function chip(text, kind, first) {
	var cls = 'label',
	    style = first ? 'margin-left:0' : '';

	if (kind == 'success' || kind == 'warning' || kind == 'notice')
		cls += ' ' + kind;
	else if (kind == 'danger')
		style += (style !== '' ? ';' : '') + 'background-color:var(--error-color-high);color:var(--on-error-color)';

	return E('span', { 'class': cls, 'style': style }, [ text ]);
}

function row(label, value) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'width': '33%' }, [ label ]),
		E('td', { 'class': 'td left' }, [ value ])
	]);
}

function describeStatus(flags) {
	var list = String(flags || '').split(/\s+/).filter(function(s) { return s !== ''; }),
	    primary, extras = [];

	if (hasFlag(list, 'FSD'))
		primary = { text: _('Аварийное отключение'), kind: 'danger' };
	else if (hasFlag(list, 'OB') && hasFlag(list, 'LB'))
		primary = { text: _('Батарея разряжена'), kind: 'danger' };
	else if (hasFlag(list, 'OB'))
		primary = { text: _('Работа от батареи'), kind: 'warning' };
	else if (hasFlag(list, 'OL'))
		primary = { text: _('Работа от сети'), kind: 'success' };
	else if (hasFlag(list, 'OFF'))
		primary = { text: _('Выключен'), kind: 'notice' };
	else if (hasFlag(list, 'BYPASS'))
		primary = { text: _('Байпас'), kind: 'notice' };
	else
		primary = { text: list.length ? flags : '—', kind: 'notice' };

	if (hasFlag(list, 'CHRG')) extras.push({ text: _('заряжается'), kind: 'notice' });
	if (hasFlag(list, 'DISCHRG')) extras.push({ text: _('разряжается'), kind: 'notice' });
	if (hasFlag(list, 'RB')) extras.push({ text: _('замените батарею'), kind: 'warning' });
	if (hasFlag(list, 'ALARM')) extras.push({ text: _('авария'), kind: 'danger' });
	if (hasFlag(list, 'OVER')) extras.push({ text: _('перегрузка'), kind: 'danger' });
	if (hasFlag(list, 'TEST')) extras.push({ text: _('тест'), kind: 'notice' });
	if (hasFlag(list, 'CAL')) extras.push({ text: _('калибровка'), kind: 'notice' });
	if (hasFlag(list, 'TRIM') || hasFlag(list, 'BOOST')) extras.push({ text: _('стабилизация'), kind: 'notice' });

	return { primary: primary, extras: extras, flags: list };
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

function chargeValue(v) {
	var charge = toNum(v['battery.charge']),
	    volt = toNum(v['battery.voltage']),
	    title;

	if (charge == null)
		return '—';

	title = '%.0f%%'.format(charge);

	if (volt != null)
		title += ' · %.2f В'.format(volt);

	return bar(charge, title, (charge <= 20) ? 'crit' : (charge <= 50) ? 'warn' : 'ok');
}

function loadValue(v) {
	var load = toNum(v['ups.load']);

	if (load == null)
		return '—';

	return bar(load, '%.0f%%'.format(load), (load >= 90) ? 'crit' : (load >= 70) ? 'warn' : 'ok');
}

function inputValue(v, onBattery) {
	var volt = toNum(v['input.voltage']),
	    freq = toNum(v['input.frequency']),
	    parts = [];

	if (volt == null && freq == null)
		return '—';

	if (volt != null) {
		parts.push('%.1f В'.format(volt) +
		           ((volt <= 0 && onBattery) ? ' (' + _('нет сети') + ')' : ''));
	}

	if (freq != null && freq > 0 && (volt == null || volt > 0))
		parts.push('%.1f Гц'.format(freq));

	return parts.join(' · ');
}

function temperatureValue(v) {
	var temp = toNum(v['ups.temperature']);

	return (temp == null) ? '—' : '%.1f °C'.format(temp);
}

function runtimeValue(v) {
	var runtime = fmtRuntime(v['battery.runtime']);

	return runtime || '—';
}

function deviceValue(v) {
	var parts = [ v['device.model'] || v['ups.model'] || '—' ],
	    serial = v['device.serial'] || v['ups.serial'];

	if (serial)
		parts.push('S/N ' + serial);

	return parts.join(' · ');
}

function statusValue(status) {
	var nodes = [ chip(status.primary.text, status.primary.kind, true) ];

	status.extras.forEach(function(x) {
		nodes.push(chip(x.text, x.kind, false));
	});

	return E('span', {}, nodes);
}

function bannerFor(status, v) {
	if (status.primary.kind != 'warning' && status.primary.kind != 'danger')
		return null;

	var parts = [],
	    charge = toNum(v['battery.charge']),
	    runtime = fmtRuntime(v['battery.runtime']);

	if (charge != null)
		parts.push(_('заряд %d%%').format(Math.round(charge)));

	if (runtime)
		parts.push(_('запас %s').format(runtime));

	return E('div', {
		'class': 'alert-message ' + ((status.primary.kind == 'danger') ? 'danger' : 'warning')
	}, [
		E('p', {}, [ E('strong', {}, [ status.primary.text ]),
		             (parts.length ? ' — ' + parts.join(', ') : '') ])
	]);
}

function errorBox(err) {
	var message = (err && err.message) ? String(err.message) : '',
	    name = (err && err.ups) ? String(err.ups) : DEFAULT_UPS;

	return E('div', { 'class': 'alert-message danger' }, [
		E('p', {}, [
			E('strong', {}, [ _('Нет данных от NUT') ]),
			' — ',
			_('проверьте сервис nut-server')
		]),
		E('p', { 'style': 'font-size:11px;white-space:pre-wrap' }, [
			_('upsc %s: %s').format(name, (message || _('пустой ответ')))
		])
	]);
}

return baseclass.extend({
	title: _('ИБП'),
	cache: null,
	cacheAt: 0,
	upsName: null,

	/* Имя ИБП берём из `upsc -l`, чтобы пакет работал на любом роутере с NUT. */
	resolveName: function() {
		var self = this;

		if (this.upsName)
			return Promise.resolve(this.upsName);

		return fs.exec(UPSC_PATH, [ '-l' ]).then(function(res) {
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
			self.upsName = name;
			return fs.exec(UPSC_PATH, [ name ]);
		}).then(function(res) {
			var stdout = String((res && res.stdout) || ''),
			    result;

			if (!res || res.code != 0 || stdout.trim() === '') {
				result = {
					error: {
						code: (res ? res.code : null),
						ups: self.upsName,
						message: (res && res.stderr) ? String(res.stderr).trim()
						                             : _('пустой ответ')
					}
				};
			}
			else {
				result = { vars: parseVars(stdout), at: now, name: self.upsName };
			}

			self.cache = result;
			self.cacheAt = now;

			return result;
		}).catch(function(err) {
			var result = { error: { ups: self.upsName, message: err.message || String(err) } };

			self.cache = result;
			self.cacheAt = now;

			return result;
		});
	},

	render: function(data) {
		if (!data || data.error)
			return errorBox(data ? data.error : null);

		var v = data.vars || {},
		    status = describeStatus(v['ups.status']),
		    banner = bannerFor(status, v),
		    nodes = [];

		if (banner)
			nodes.push(banner);

		nodes.push(E('table', { 'class': 'table' }, [
			row(_('Состояние'), statusValue(status)),
			row(_('Заряд батареи'), chargeValue(v)),
			row(_('Нагрузка'), loadValue(v)),
			row(_('Напряжение сети'), inputValue(v, hasFlag(status.flags, 'OB'))),
			row(_('Температура'), temperatureValue(v)),
			row(_('Автономия'), runtimeValue(v)),
			row(_('Устройство'), deviceValue(v))
		]));

		nodes.push(E('div', {
			'style': 'margin:0 0 9px;font-size:11px;color:var(--text-color-medium)'
		}, [
			_('Обновлено %s · NUT %s').format(fmtTime(data.at),
			                                  v['driver.version'] || '—')
		]));

		return E('div', {}, nodes);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
