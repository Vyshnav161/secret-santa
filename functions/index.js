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

  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: SMTP_USER, pass: SMTP_PASS.value() },
  });
  const from = `Secret Santa <${SMTP_USER}>`;
  const send = (to, text) =>
    transport.sendMail({ from, to, subject: 'Your Secret Santa match', text }).catch((e) => console.error('Mail failed', to, e.message));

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

exports.admin = onRequest({ secrets: [ADMIN_PASSWORD], region: 'us-central1', maxInstances: 2 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isAdmin(req)) {
    await new Promise((r) => setTimeout(r, 1000)); // slow down password guessing
    return res.status(401).json({ message: 'Wrong admin password.' });
  }
  const entries = db.collection('entries');
  const m = req.path.match(/^\/api\/admin\/entries(?:\/(.+))?$/);
  if (!m) return res.status(404).json({ message: 'Not found.' });

  if (req.method === 'GET' && !m[1]) {
    const snap = await entries.get();
    const list = snap.docs.map((d) => {
      const x = d.data();
      return { email: d.id, wish: x.wish, got_email: x.got_email, created_at: x.created_at ? x.created_at.toDate().toISOString() : null };
    });
    return res.json({ entries: list });
  }
  if (req.method === 'DELETE' && m[1]) {
    const id = decodeURIComponent(m[1]).toLowerCase();
    await entries.doc(id).delete();
    return res.json({ message: `Deleted ${id}.` });
  }
  res.status(405).json({ message: 'Method not allowed.' });
});
