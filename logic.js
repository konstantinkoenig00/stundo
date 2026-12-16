/* Stundo – Rechenlogik (Browser + Node) */
(function (root) {
  'use strict';
  var L = {};

  L.DEFAULT_SETTINGS = {
    jobs: [
      { id: 'ws', name: 'Werkstudent', type: 'werkstudent', color: '#2563eb', rate: 15 },
      { id: 'mj', name: 'Minijob', type: 'minijob', color: '#16a34a', hoursWeek: 6 },
      { id: 'se', name: 'Selbstständigkeit', type: 'selbst', color: '#d97706' }
    ],
    minijobSalary: { '2026': 603, '2027': 633 },
    // 20-h-Phasen (Vorlesungszeit inkl. Prüfungszeiträume, sichere Variante)
    semesters: [
      { id: 'ws2627', name: 'WS 2026/27', start: '2026-10-01', end: '2027-02-17',
        note: 'Vorlesungen 01.10.–22.01. + 1. Prüfungszeitraum bis 17.02.2027' },
      { id: 'ss27', name: 'SS 2027', start: '2027-03-08', end: '2027-06-25',
        note: 'Ab 2. Prüfungszeitraum WS (08.03.), Vorlesungen bis 25.06.2027. Prüfungszeitraum SS 2027 ergänzen, sobald veröffentlicht!' }
    ],
    limit: 20,
    warnAt: 16,
    ferienLimit: 40,
    allowException: false,
    rounding: 30,
    dayFrom: '07:00',
    dayTo: '22:00',
    maxDay: 10
  };

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  L.pad = pad;
  L.dateKey = function (d) { d = new Date(d); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  L.parseKey = function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); };
  L.addDays = function (d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; };
  L.weekStart = function (d) { var x = new Date(d); x.setHours(0, 0, 0, 0); var wd = (x.getDay() + 6) % 7; x.setDate(x.getDate() - wd); return x; };
  L.weekday = function (d) { return ((new Date(d).getDay() + 6) % 7) + 1; }; // 1=Mo..7=So
  L.hm = function (s) { var p = (s || '0:0').split(':'); return (+p[0]) * 60 + (+p[1]); };
  L.fmtHM = function (m) { m = Math.round(m); return pad(Math.floor(m / 60)) + ':' + pad(m % 60); };
  L.fmtH = function (min) { var h = min / 60; return (Math.round(h * 10) / 10).toString().replace('.', ',') + ' h'; };
  L.isoWeek = function (d) {
    var x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + 3 - (x.getDay() + 6) % 7);
    var w1 = new Date(x.getFullYear(), 0, 4);
    return 1 + Math.round(((x - w1) / 864e5 - 3 + (w1.getDay() + 6) % 7) / 7);
  };

  L.jobById = function (s, id) { for (var i = 0; i < s.jobs.length; i++) if (s.jobs[i].id === id) return s.jobs[i]; return null; };
  L.isEmployed = function (s, jobId) { var j = L.jobById(s, jobId); return !!j && (j.type === 'werkstudent' || j.type === 'minijob'); };

  // Ist-Minuten und gerundete Minuten (immer auf nächste halbe Stunde auf)
  L.rawMin = function (e) { return Math.max(0, (new Date(e.end) - new Date(e.start)) / 60000 - (+e.pause || 0)); };
  L.roundedMin = function (e, step) {
    step = step || 30; var r = L.rawMin(e);
    if (r <= 0) return 0;
    return Math.ceil((r - 1e-9) / step) * step;
  };

  // Phase eines Tages
  L.phaseOfDay = function (dateKey, s) {
    for (var i = 0; i < s.semesters.length; i++) {
      var p = s.semesters[i];
      if (dateKey >= p.start && dateKey <= p.end) return { type: 'vorlesung', sem: p };
    }
    return { type: 'frei', sem: null };
  };
  // Woche zählt als Vorlesungswoche, sobald ein Tag drin liegt (sichere Variante)
  L.phaseOfWeek = function (monday, s) {
    for (var i = 0; i < 7; i++) {
      var ph = L.phaseOfDay(L.dateKey(L.addDays(monday, i)), s);
      if (ph.type === 'vorlesung') return ph;
    }
    return { type: 'frei', sem: null };
  };
  L.weekLimit = function (monday, s) {
    var ph = L.phaseOfWeek(monday, s);
    if (ph.type === 'vorlesung') return s.allowException ? s.ferienLimit : s.limit;
    return s.ferienLimit;
  };

  L.entriesInRange = function (entries, from, to) {
    return entries.filter(function (e) { var t = new Date(e.start); return t >= from && t < to; });
  };
  L.weekMinutes = function (entries, monday, s) {
    var to = L.addDays(monday, 7), byJob = {}, total = 0;
    L.entriesInRange(entries, monday, to).forEach(function (e) {
      var m = L.roundedMin(e, s.rounding); total += m; byJob[e.jobId] = (byJob[e.jobId] || 0) + m;
    });
    return { total: total, byJob: byJob };
  };

  // Wochen über 20 h in den letzten 52 Wochen (rollierendes Zeitjahr)
  L.weeksOver = function (entries, ref, s) {
    var mon = L.weekStart(ref), n = 0, list = [];
    for (var i = 0; i < 52; i++) {
      var m = L.addDays(mon, -7 * i);
      if (L.weekMinutes(entries, m, s).total > s.limit * 60) { n++; list.push(L.dateKey(m)); }
    }
    return { count: n, weeks: list };
  };

  // geplante feste Job-Zeiten ab "now" bis Wochenende (noch nicht erfasst)
  L.plannedRest = function (slots, entries, now, s) {
    var mon = L.weekStart(now), total = 0, todayKey = L.dateKey(now);
    var nowMin = now.getHours() * 60 + now.getMinutes();
    for (var i = 0; i < 7; i++) {
      var d = L.addDays(mon, i), key = L.dateKey(d);
      if (key < todayKey) continue;
      var wd = L.weekday(d);
      slots.forEach(function (sl) {
        if (sl.kind !== 'job' || +sl.weekday !== wd) return;
        var a = L.hm(sl.from), b = L.hm(sl.to);
        if (key === todayKey) {
          // schon erfasst für diesen Job heute? dann nicht doppelt zählen
          var done = entries.some(function (e) { return e.jobId === sl.jobId && L.dateKey(e.start) === key; });
          if (done || b <= nowMin) return;
          a = Math.max(a, nowMin);
        }
        total += Math.max(0, b - a);
      });
    }
    return total;
  };

  L.dayMinutes = function (entries, key, s, onlyEmployed) {
    var t = 0;
    entries.forEach(function (e) {
      if (L.dateKey(e.start) !== key) return;
      if (onlyEmployed && !L.isEmployed(s, e.jobId)) return;
      t += L.roundedMin(e, s.rounding);
    });
    return t;
  };

  // Freiraum Selbstständigkeit
  L.freiraum = function (data, now) {
    var s = data.settings, entries = data.entries, slots = data.slots || [];
    var mon = L.weekStart(now), limit = L.weekLimit(mon, s) * 60;
    var wm = L.weekMinutes(entries, mon, s).total;
    var planned = L.plannedRest(slots, entries, now, s);
    var week = Math.max(0, limit - wm - planned);
    var key = L.dateKey(now), nowMin = now.getHours() * 60 + now.getMinutes();
    var todayDone = L.dayMinutes(entries, key, s, false);
    var todayPlanned = 0, wd = L.weekday(now);
    slots.forEach(function (sl) {
      if (sl.kind !== 'job' || +sl.weekday !== wd) return;
      var done = entries.some(function (e) { return e.jobId === sl.jobId && L.dateKey(e.start) === key; });
      if (done) return;
      var a = Math.max(L.hm(sl.from), nowMin), b = L.hm(sl.to); todayPlanned += Math.max(0, b - a);
    });
    var dayCap = Math.max(0, s.maxDay * 60 - todayDone - todayPlanned);
    var endOfDay = L.hm(s.dayTo) - nowMin; // was heute zeitlich noch geht
    var today = Math.max(0, Math.min(week, dayCap, Math.max(0, endOfDay)));
    today = Math.floor(today / 30) * 30; week = Math.floor(week / 30) * 30;
    return { week: week, today: today, limit: limit, done: wm, planned: planned };
  };

  // belegte Intervalle eines Tages (Minuten ab 0:00)
  L.busy = function (data, key) {
    var s = data.settings, d = L.parseKey(key), wd = L.weekday(d), out = [];
    var ph = L.phaseOfDay(key, s);
    (data.slots || []).forEach(function (sl) {
      if (+sl.weekday !== wd) return;
      if (sl.kind === 'uni' && ph.type !== 'vorlesung') return;
      if (sl.kind === 'job') {
        var done = data.entries.some(function (e) { return e.jobId === sl.jobId && L.dateKey(e.start) === key; });
        if (done) return;
      }
      out.push({ a: L.hm(sl.from), b: L.hm(sl.to), kind: sl.kind, slot: sl });
    });
    data.entries.forEach(function (e) {
      if (L.dateKey(e.start) !== key) return;
      var st = new Date(e.start), en = new Date(e.end);
      var a = st.getHours() * 60 + st.getMinutes();
      var b = L.dateKey(en) === key ? en.getHours() * 60 + en.getMinutes() : 1440;
      out.push({ a: a, b: b, kind: 'entry', entry: e });
    });
    return out.sort(function (x, y) { return x.a - y.a; });
  };

  // freie Blöcke (>= 60 min) im Tagesfenster
  L.freeBlocks = function (data, key, now) {
    var s = data.settings, from = L.hm(s.dayFrom), to = L.hm(s.dayTo);
    if (now && L.dateKey(now) === key) {
      var nm = now.getHours() * 60 + now.getMinutes(); from = Math.max(from, Math.ceil(nm / 30) * 30);
    }
    if (now && key < L.dateKey(now)) return [];
    var blocks = [], cur = from;
    L.busy(data, key).forEach(function (b) {
      if (b.a > cur) blocks.push({ a: cur, b: Math.min(b.a, to) });
      cur = Math.max(cur, b.b);
    });
    if (cur < to) blocks.push({ a: cur, b: to });
    return blocks.filter(function (b) { return b.b - b.a >= 60; });
  };

  // Tagesprüfungen (Arbeitszeitgesetz, für angestellte Jobs)
  L.dayChecks = function (data, key) {
    var s = data.settings, warn = [];
    var emp = data.entries.filter(function (e) { return L.dateKey(e.start) === key && L.isEmployed(s, e.jobId); })
      .sort(function (a, b) { return new Date(a.start) - new Date(b.start); });
    var all = L.dayMinutes(data.entries, key, s, false);
    var empMin = 0; emp.forEach(function (e) { empMin += L.rawMin(e); });
    if (all > s.maxDay * 60) warn.push('Mehr als ' + s.maxDay + ' h Arbeit am ' + fmtDate(key) + '.');
    // Pausen: ab 6 h 30 min, ab 9 h 45 min (Pause + Lücken zwischen Einträgen)
    if (emp.length) {
      var pause = 0; emp.forEach(function (e) { pause += +e.pause || 0; });
      for (var i = 1; i < emp.length; i++) pause += Math.max(0, (new Date(emp[i].start) - new Date(emp[i - 1].end)) / 60000);
      if (empMin > 9 * 60 && pause < 45) warn.push('Über 9 h (angestellt) – mind. 45 min Pause nötig.');
      else if (empMin > 6 * 60 && pause < 30) warn.push('Über 6 h (angestellt) – mind. 30 min Pause nötig.');
      // Ruhezeit 11 h zum Vortag
      var prevKey = L.dateKey(L.addDays(L.parseKey(key), -1));
      var prev = data.entries.filter(function (e) { return L.dateKey(e.start) === prevKey && L.isEmployed(s, e.jobId); });
      if (prev.length) {
        var lastEnd = Math.max.apply(null, prev.map(function (e) { return +new Date(e.end); }));
        var gap = (new Date(emp[0].start) - lastEnd) / 36e5;
        if (gap < 11) warn.push('Nur ' + (Math.round(gap * 10) / 10).toString().replace('.', ',') + ' h Ruhezeit seit gestern (mind. 11 h).');
      }
    }
    return warn;
  };

  function fmtDate(key) { var p = key.split('-'); return p[2] + '.' + p[1] + '.'; }
  L.fmtDate = fmtDate;

  // Wochenstatus für Ampel
  L.weekStatus = function (data, ref) {
    var s = data.settings, mon = L.weekStart(ref), ph = L.phaseOfWeek(mon, s);
    var min = L.weekMinutes(data.entries, mon, s).total, h = min / 60;
    var color = 'green', msg = '';
    if (ph.type === 'vorlesung') {
      if (h > s.limit) { color = 'red'; msg = s.allowException ? 'Über 20 h – zählt für das 26-Wochen-Konto. Nur abends/nachts/Wochenende erlaubt!' : 'Über 20 h in der Vorlesungszeit – Werkstudentenstatus in Gefahr!'; }
      else if (h >= s.limit) { color = 'red'; msg = '20 h erreicht – diese Woche nicht mehr arbeiten.'; }
      else if (h >= s.warnAt) { color = 'yellow'; msg = 'Bald an der 20-h-Grenze.'; }
    } else {
      if (h > s.limit) { color = 'yellow'; msg = 'Über 20 h (Semesterferien) – zählt für das 26-Wochen-Konto.'; }
      if (h > s.ferienLimit) { color = 'red'; msg = 'Über ' + s.ferienLimit + ' h in dieser Woche.'; }
    }
    return { min: min, phase: ph, color: color, msg: msg, limit: L.weekLimit(mon, s) };
  };

  // Gehalt eines Monats
  L.salaryMonth = function (data, year, month) {
    var s = data.settings, from = new Date(year, month, 1), to = new Date(year, month + 1, 1), res = { jobs: {}, total: 0 };
    s.jobs.forEach(function (j) {
      var mins = 0;
      L.entriesInRange(data.entries, from, to).forEach(function (e) { if (e.jobId === j.id) mins += L.roundedMin(e, s.rounding); });
      var amount = 0;
      if (j.type === 'werkstudent') amount = mins / 60 * (+j.rate || 0);
      else if (j.type === 'minijob') amount = +(s.minijobSalary[String(year)] || s.minijobSalary[Object.keys(s.minijobSalary).sort().pop()] || 0);
      else if (j.type === 'selbst') (data.income || []).forEach(function (i) { var d = L.parseKey(i.date); if (d >= from && d < to && (!i.jobId || i.jobId === j.id)) amount += +i.betrag || 0; });
      res.jobs[j.id] = { minutes: mins, amount: amount };
      res.total += amount;
    });
    return res;
  };

  // nächstes freies Semester fehlt?
  L.semesterReminder = function (s, today) {
    var key = L.dateKey(today), last = '';
    s.semesters.forEach(function (p) { if (p.end > last) last = p.end; });
    if (!last) return 'Bitte Semestertermine der HTWG eintragen.';
    var diff = (L.parseKey(last) - L.parseKey(key)) / 864e5;
    if (diff < 45) return 'Die eingetragenen HTWG-Termine enden am ' + fmtDate(last) + last.slice(0, 4) + ' – bitte nächstes Semester eintragen.';
    return '';
  };

  root.StundoLogic = L;
  if (typeof module !== 'undefined' && module.exports) module.exports = L;
})(typeof window !== 'undefined' ? window : globalThis);
