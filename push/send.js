/* Stundo – Push-Versand (läuft alle 5 Minuten über GitHub Actions).
   Die Rechenlogik wird direkt aus index.html gelesen – Änderungen nur dort nötig. */
process.env.TZ = 'Europe/Berlin';
const fs = require('fs'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = html.split('/*LOGIC-START*/')[1].split('/*LOGIC-END*/')[0];
const ctx = { globalThis: {}, module: { exports: {} } }; vm.createContext(ctx); vm.runInContext(code, ctx);
const L = ctx.module.exports.freiraum ? ctx.module.exports : ctx.globalThis.StundoLogic;

const admin = require('firebase-admin');
const webpush = require('web-push');
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
webpush.setVapidDetails('mailto:' + (process.env.VAPID_MAIL || 'stundo@example.com'), process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
const db = admin.firestore();
const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const hm = d => L.pad(d.getHours()) + ':' + L.pad(d.getMinutes());
function merge(s) { const o = Object.assign(JSON.parse(JSON.stringify(L.DEFAULT_SETTINGS)), s || {}); if (!o.profile) o.profile = { name: '' }; return o; }
const docs = snap => snap.docs.map(d => Object.assign({ id: d.id }, d.data()));

async function run() {
  const now = new Date(), hour = now.getHours();
  const users = await db.collection('users').get();
  for (const u of users.docs) {
    const ref = u.ref, ud = u.data();
    const since = L.addDays(now, -380).toISOString();
    const [subs, en, td, ev, pj] = await Promise.all([
      ref.collection('subs').get(),
      ref.collection('entries').where('start', '>=', since).get(),
      ref.collection('todos').where('done', '==', false).get(),
      ref.collection('events').get(),
      ref.collection('projects').get()
    ]);
    const data = { settings: merge(ud.settings), entries: docs(en), todos: docs(td), events: docs(ev), projects: docs(pj), timer: ud.timer || null };
    const s = data.settings, sent = ud.sent || {}, out = [];
    const add = (key, title, body, url) => { if (!sent[key]) out.push({ key, title, body, url: url || '' }); };
    const todayKey = L.dateKey(now);

    // --- Timer mit Stoppzeit: automatisch beenden ---
    const t = data.timer;
    if (t && t.stopAt && new Date(t.stopAt) <= now) {
      const e = { jobId: t.jobId, start: t.start, end: t.stopAt, pause: 0, projekt: t.projekt || '', projectId: t.projectId || '', beschreibung: t.beschreibung || '', eventKey: t.eventKey || '', createdAt: now.toISOString(), source: 'termin-auto' };
      if (new Date(e.end) > new Date(e.start)) await ref.collection('entries').doc('t' + Date.parse(t.start)).set(e);
      await ref.update({ timer: null });
      data.timer = null; data.entries.push(e);
      add('autostop-' + t.start, 'Zeit gespeichert', `${(L.jobById(s, t.jobId) || {}).name || ''}: ${L.fmtH(L.roundedMin(e, s.rounding))}${t.beschreibung ? ' · ' + t.beschreibung : ''}`, '');
    } else if (t && t.stopAt) {
      const st = new Date(t.stopAt);
      if (st - now <= 30 * 6e4) add('stopwarn-' + t.start + '-' + t.stopAt, `Achtung: Timer stoppt in ${Math.max(1, Math.round((st - now) / 6e4))} Min (${hm(st)})`, `${t.beschreibung || (L.jobById(s, t.jobId) || {}).name || ''} – tippen für ±15 min oder jetzt stoppen`, '?a=stop');
    }

    // --- Termine: 30 Min vorher ---
    L.occurrences(data.events, L.dateKey(L.addDays(now, -1)), L.dateKey(L.addDays(now, 1))).forEach(o => {
      if (o.ev.remind === false) return;
      const mins = (o.start - now) / 6e4;
      if (mins > 30 || o.end <= now) return;
      const c = L.calInfo(s, o.ev.cal), p = data.projects.find(x => x.id === o.ev.projectId);
      if (c.job) {
        if (data.timer && data.timer.eventKey === o.key) return;
        if (data.entries.some(e => e.eventKey === o.key)) return;
        add('evs-' + o.key, `${mins > 0 ? 'Gleich' : 'Jetzt'}: ${o.ev.title || 'Termin'} (${hm(o.start)})`, `${c.name}${p ? ' · ' + p.name : ''} – Zeit starten?`, '?a=start&ev=' + encodeURIComponent(o.key));
      } else if (mins > 0) {
        add('evr-' + o.key, `${o.ev.title || 'Termin'} um ${hm(o.start)}`, `${c.name}${o.ev.ort ? ' · ' + o.ev.ort : ''}`, '');
      }
    });

    // --- Wochengrenzen ---
    const mon = L.dateKey(L.weekStart(now)), st = L.weekStatus(data, now), h = st.min / 60;
    if (st.phase.type === 'vorlesung') {
      if (h > s.limit) add('wover-' + mon, 'Stundo: Über 20 h!', `Diese Woche ${L.fmtH(st.min)} in der Vorlesungszeit – Werkstudentenstatus prüfen.`);
      else if (h >= s.limit) add('w20-' + mon, 'Stundo: 20 h erreicht', 'Diese Woche keine weiteren Stunden mehr.');
      else if (h >= s.warnAt) add('w16-' + mon, `Stundo: ${s.warnAt} h erreicht`, `Noch ${L.fmtH(s.limit * 60 - st.min)} bis zur 20-h-Grenze.`);
    } else if (h > s.limit) add('wfer-' + mon, 'Stundo: Über 20 h (Ferien)', 'Diese Woche zählt für das 26-Wochen-Konto.');

    // --- Sonntag 18 Uhr: Potenzial ---
    if (L.weekday(now) === 7 && hour >= 18) {
      const fr = L.freiraum(data, now), name = L.potName(s);
      if (fr.week > 0) add('pot-' + mon, `Potenzial für ${name}: ${L.fmtH(fr.week)}`, 'Diese Woche ist noch Zeit frei. Tippen zum Eintragen.', '?a=selbst');
      else add('pot-' + mon, `Kein Potenzial diese Woche`, `${name}: Die Wochengrenze ist erreicht.`, '');
    }

    // --- Monatsende 18 Uhr: Nachweis ---
    if (L.addDays(now, 1).getDate() === 1 && hour >= 18) {
      const ym = todayKey.slice(0, 7);
      add('rep-' + ym, `Monatsnachweis ${MON[now.getMonth()]} bereit`, 'Tippen, um den Stundennachweis als PDF zu erstellen.', '?a=report&m=' + ym);
    }

    // --- Arbeitszeitgesetz: Vortag prüfen (morgens) ---
    if (hour >= 7) {
      const y = L.dateKey(L.addDays(now, -1)), w = L.dayChecks(data, y);
      if (w.length) add('day-' + y, 'Stundo: Hinweis zu gestern', w.join(' '));
    }

    // --- Aufgaben: Vortag ab 18 Uhr, am Tag ab 7 Uhr ---
    const tomorrow = L.dateKey(L.addDays(now, 1));
    for (const x of data.todos) {
      const c = L.calInfo(s, x.cal || x.jobId);
      if (x.date === tomorrow && hour >= 18) add('todo1-' + x.id + x.date, 'Aufgabe morgen', `${c.name}: ${x.text}`);
      if (x.date === todayKey && hour >= 7) add('todo0-' + x.id + x.date, 'Aufgabe heute', `${c.name}: ${x.text}`);
    }

    // --- Semestertermine, 26-Wochen-Konto, vergessener Timer ---
    const sr = L.semesterReminder(s, now);
    if (sr && hour >= 9) add('sem-' + todayKey.slice(0, 7), 'Stundo: HTWG-Termine', sr);
    const ov = L.weeksOver(data.entries, now, s);
    if (ov.count >= 20 && hour >= 9) add('w26-' + todayKey.slice(0, 7), 'Stundo: 26-Wochen-Konto', `${ov.count} von 26 Wochen über 20 h verbraucht.`);
    if (data.timer && !data.timer.stopAt && (now - new Date(data.timer.start)) > 10 * 36e5) add('timer-' + data.timer.start, 'Timer läuft noch', 'Der Timer läuft seit über 10 Stunden – vergessen zu stoppen?', '?a=stop');

    if (!out.length) continue;
    const newSent = {};
    for (const msg of out) {
      for (const sd of subs.docs) {
        try { await webpush.sendNotification(sd.data().sub, JSON.stringify({ title: msg.title, body: msg.body, tag: msg.key, url: msg.url }), { TTL: 3600 }); }
        catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await sd.ref.delete(); else console.error('Push-Fehler', e.statusCode || e.message); }
      }
      newSent[msg.key] = now.toISOString();
      console.log('gesendet:', msg.key);
    }
    const all = Object.assign({}, sent, newSent), cut = L.addDays(now, -60).toISOString(), clean = {};
    Object.keys(all).forEach(k => { if (all[k] >= cut) clean[k] = all[k]; });
    await ref.update({ sent: clean });
  }
}
run().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
