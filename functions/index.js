const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const crypto = require('crypto');

admin.initializeApp();
const db = admin.firestore();
const SMTP_PASS = defineSecret('SMTP_PASS');
const ADMIN_PASSWORD = defineSecret('ADMIN_PASSWORD');
const SMTP_USER = 'christmassanta610@gmail.com';

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (s) => String(s ?? '').trim();
const wishMail = (wish) =>
  `The person you are the Secret Santa for wants:\n\n"${wish}"\n\nThey don't know who you are. Happy gifting!`;

function mailer() {
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: SMTP_USER, pass: SMTP_PASS.value() },
  });
  const from = `Secret Santa <${SMTP_USER}>`;
  return (to, text) =>
    transport.sendMail({ from, to, subject: 'Your Secret Santa match', text })
      .then(() => true).catch((e) => { console.error('Mail failed', to, e.message); return false; });
}

exports.submit = onRequest({ secrets: [SMTP_PASS], region: 'us-central1', maxInstances: 5 }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ message: 'POST only.' });
  const b = typeof req.body === 'object' && req.body ? req.body : {};
  const email = clean(b.email).toLowerCase();
  const got = clean(b.got_email).toLowerCase();
  const wish = clean(b.wish).slice(0, 1000);

  if (!emailRe.test(email) || !emailRe.test(got)) return res.status(400).json({ message: 'Enter valid email addresses.' });
  if (!wish) return res.status(400).json({ message: 'Tell us what gift you want.' });
  if (email === got) return res.status(400).json({ message: 'You cannot be your own Secret Santa.' });

  const entries = db.collection('entries');
  try {
    await db.runTransaction(async (tx) => {
      const mine = await tx.get(entries.doc(email));
      if (mine.exists) throw Object.assign(new Error('dup'), { dup: true });
      const clash = await tx.get(entries.where('got_email', '==', got));
      if (!clash.empty) throw Object.assign(new Error('clash'), { clash: true });
      tx.set(entries.doc(email), { email, wish, got_email: got, created_at: admin.firestore.FieldValue.serverTimestamp() });
    });
  } catch (e) {
    if (e.dup) return res.status(409).json({ message: 'This email has already submitted. Each person can only submit once.' });
    if (e.clash) return res.status(409).json({ message: 'Someone else already picked that person.' });
    console.error(e);
    return res.status(500).json({ message: 'Something went wrong. Try again.' });
  }

  const send = mailer();
  const target = await entries.doc(got).get();
  if (target.exists) await send(email, wishMail(target.data().wish));

  const givers = await entries.where('got_email', '==', email).get();
  await Promise.all(givers.docs.map((d) => send(d.id, wishMail(wish))));

  res.json({
    message: target.exists
      ? "Submitted. Check your email for your match's wish."
      : "Submitted. You'll get an email once the person you picked submits their answer.",
  });
});

// ---------- Admin API ----------
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();
const isAdmin = (req) => {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return token.length > 0 && crypto.timingSafeEqual(sha(token), sha(ADMIN_PASSWORD.value()));
};

exports.admin = onRequest({ secrets: [ADMIN_PASSWORD, SMTP_PASS], region: 'us-central1', maxInstances: 2 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isAdmin(req)) {
    await new Promise((r) => setTimeout(r, 1000)); // slow down password guessing
    return res.status(401).json({ message: 'Wrong admin password.' });
  }
  const entries = db.collection('entries');
  const m = req.path.match(/^\/api\/admin\/entries(?:\/(.+))?$/) || (req.path === '/api/admin/stats' ? [] : null);
  if (!m) return res.status(404).json({ message: 'Not found.' });

  // Counts only: no entry data leaves the server without a search.
  if (req.method === 'GET' && req.path === '/api/admin/stats') {
    const snap = await entries.get();
    const ids = new Set(snap.docs.map((d) => d.id));
    const received = snap.docs.filter((d) => ids.has(d.data().got_email)).length;
    return res.json({ total: snap.size, received, waiting: snap.size - received });
  }
  // Search by part of the person's own email. Other fields are not searched.
  if (req.method === 'GET' && !m[1]) {
    const q = clean(req.query.q).toLowerCase();
    if (q.length < 3) return res.status(400).json({ message: 'Type at least 3 characters of an email.' });
    const snap = await entries.get();
    const ids = new Set(snap.docs.map((d) => d.id));
    const list = snap.docs.filter((d) => d.id.includes(q)).map((d) => {
      const x = d.data();
      return { email: d.id, wish: x.wish, got_email: x.got_email, received: ids.has(x.got_email),
        created_at: x.created_at ? x.created_at.toDate().toISOString() : null };
    });
    return res.json({ entries: list });
  }
  if (req.method === 'PUT' && m[1]) {
    const oldId = decodeURIComponent(m[1]).toLowerCase();
    const b = typeof req.body === 'object' && req.body ? req.body : {};
    const email = clean(b.email).toLowerCase();
    const got = clean(b.got_email).toLowerCase();
    const wish = clean(b.wish).slice(0, 1000);
    const notify = b.notify !== false;
    if (!emailRe.test(email) || !emailRe.test(got)) return res.status(400).json({ message: 'Enter valid email addresses.' });
    if (!wish) return res.status(400).json({ message: 'The wish cannot be empty.' });
    if (email === got) return res.status(400).json({ message: 'Someone cannot be their own Secret Santa.' });

    let before;
    try {
      await db.runTransaction(async (tx) => {
        const old = await tx.get(entries.doc(oldId));
        if (!old.exists) throw Object.assign(new Error('gone'), { code: 404, msg: 'That entry no longer exists. Refresh the list.' });
        if (email !== oldId && (await tx.get(entries.doc(email))).exists)
          throw Object.assign(new Error('dup'), { code: 409, msg: `${email} already has an entry.` });
        const clash = await tx.get(entries.where('got_email', '==', got));
        const other = clash.docs.find((d) => d.id !== oldId);
        if (other) throw Object.assign(new Error('clash'), { code: 409, msg: `${other.id} already picked ${got}.` });
        before = old.data();
        if (email !== oldId) tx.delete(entries.doc(oldId));
        tx.set(entries.doc(email), { email, wish, got_email: got, created_at: before.created_at || null });
      });
    } catch (e) {
      if (e.code) return res.status(e.code).json({ message: e.msg });
      console.error(e);
      return res.status(500).json({ message: 'Could not save. Try again.' });
    }

    // Email only the matches this edit created or changed.
    let sent = 0;
    if (notify) {
      const send = mailer();
      const jobs = [];
      if (email !== oldId || got !== before.got_email) {
        const target = await entries.doc(got).get();
        if (target.exists) jobs.push(send(email, wishMail(target.data().wish)));
      }
      if (email !== oldId || wish !== before.wish) {
        const givers = await entries.where('got_email', '==', email).get();
        givers.docs.forEach((d) => jobs.push(send(d.id, wishMail(wish))));
      }
      sent = (await Promise.all(jobs)).filter(Boolean).length;
    }
    return res.json({ message: `Saved ${email}.` + (notify ? ` ${sent} email${sent === 1 ? '' : 's'} sent.` : ''), sent });
  }
  if (req.method === 'DELETE' && m[1]) {
    const id = decodeURIComponent(m[1]).toLowerCase();
    await entries.doc(id).delete();
    return res.json({ message: `Deleted ${id}.` });
  }
  res.status(405).json({ message: 'Method not allowed.' });
});
