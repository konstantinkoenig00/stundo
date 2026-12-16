/* Stundo – Push-Versand (läuft alle 30 Minuten über GitHub Actions) */
process.env.TZ = 'Europe/Berlin';
const admin = require('firebase-admin');
const webpush = require('web-push');
const L = require('../logic.js');

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
webpush.setVapidDetails('mailto:' + (process.env.VAPID_MAIL || 'stundo@example.com'), process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
const db = admin.firestore();

function merge(s) { return Object.assign(JSON.parse(JSON.stringify(L.DEFAULT_SETTINGS)), s || {}); }

async function run() {
  const now = new Date(), hour = now.getHours();
  const users = await db.collection('users').get();
  for (const u of users.docs) {
    const ref = u.ref, ud = u.data();
    const subs = await ref.collection('subs').get();
    if (subs.empty) continue;
    const since = L.addDays(now, -380).toISOString();
    const [en, td, sl] = await Promise.all([
      ref.collection('entries').where('start', '>=', since).get(),
      ref.collection('todos').where('done', '==', false).get(),
      ref.collection('slots').get()
    ]);
    const data = {
      settings: merge(ud.settings),
      entries: en.docs.map(d => Object.assign({ id: d.id }, d.data())),
      todos: td.docs.map(d => Object.assign({ id: d.id }, d.data())),
      slots: sl.docs.map(d => Object.assign({ id: d.id }, d.data()))
    };
    const s = data.settings, sent = ud.sent || {}, out = [];
    const add = (key, title, body) => { if (!sent[key]) { out.push({ key, title, body }); } };

    // Wochengrenzen
    const mon = L.dateKey(L.weekStart(now)), st = L.weekStatus(data, now), h = st.min / 60;
    if (st.phase.type === 'vorlesung') {
      if (h > s.limit) add('wover-' + mon, 'Stundo: Über 20 h!', `Diese Woche ${L.fmtH(st.min)} in der Vorlesungszeit – Werkstudentenstatus prüfen.`);
      else if (h >= s.limit) add('w20-' + mon, 'Stundo: 20 h erreicht', 'Diese Woche keine weiteren Stunden mehr.');
      else if (h >= s.warnAt) add('w16-' + mon, `Stundo: ${s.warnAt} h erreicht`, `Noch ${L.fmtH(s.limit * 60 - st.min)} bis zur 20-h-Grenze.`);
    } else if (h > s.limit) add('wfer-' + mon, 'Stundo: Über 20 h (Ferien)', 'Diese Woche zählt für das 26-Wochen-Konto.');

    // Wochenstart: Freiraum melden (Montag ab 7 Uhr)
    if (L.weekday(now) === 1 && hour >= 7) {
      const fr = L.freiraum(data, now);
      add('wstart-' + mon, 'Stundo: neue Woche', `${st.phase.type === 'vorlesung' ? 'Vorlesungszeit' : 'Semesterferien'} · Freiraum Selbstständigkeit: ${L.fmtH(fr.week)}.`);
    }

    // Arbeitszeitgesetz: Vortag prüfen (morgens)
    if (hour >= 7) {
      const y = L.dateKey(L.addDays(now, -1)), w = L.dayChecks(data, y);
      if (w.length) add('day-' + y, 'Stundo: Hinweis zu gestern', w.join(' '));
    }

    // To-dos: Vortag ab 18 Uhr, am Tag ab 7 Uhr
    const tomorrow = L.dateKey(L.addDays(now, 1)), today = L.dateKey(now);
    for (const t of data.todos) {
      const j = L.jobById(s, t.jobId), jn = j ? j.name : '';
      if (t.date === tomorrow && hour >= 18) add('todo1-' + t.id + t.date, 'Stundo: To-do morgen', `${jn}: ${t.text}`);
      if (t.date === today && hour >= 7) add('todo0-' + t.id + t.date, 'Stundo: To-do heute', `${jn}: ${t.text}`);
    }

    // Semestertermine
    const sr = L.semesterReminder(s, now);
    if (sr && hour >= 9) add('sem-' + today.slice(0, 7), 'Stundo: HTWG-Termine', sr);

    // 26-Wochen-Konto
    const ov = L.weeksOver(data.entries, now, s);
    if (ov.count >= 20 && hour >= 9) add('w26-' + today.slice(0, 7), 'Stundo: 26-Wochen-Konto', `${ov.count} von 26 Wochen über 20 h verbraucht.`);

    // Timer läuft sehr lange
    if (ud.timer && (now - new Date(ud.timer.start)) > 10 * 36e5) add('timer-' + ud.timer.start, 'Stundo: Timer läuft noch', 'Der Timer läuft seit über 10 Stunden – vergessen zu stoppen?');

    if (!out.length) continue;
    const newSent = {};
    for (const msg of out) {
      for (const sd of subs.docs) {
        try { await webpush.sendNotification(sd.data().sub, JSON.stringify({ title: msg.title, body: msg.body, tag: msg.key })); }
        catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await sd.ref.delete(); else console.error('Push-Fehler', e.statusCode || e.message); }
      }
      newSent[msg.key] = now.toISOString();
      console.log('gesendet:', msg.key);
    }
    // alte Schlüssel aufräumen (älter als 60 Tage)
    const all = Object.assign({}, sent, newSent), cut = L.addDays(now, -60).toISOString(), clean = {};
    Object.keys(all).forEach(k => { if (all[k] >= cut) clean[k] = all[k]; });
    await ref.update({ sent: clean });
  }
}
run().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
