import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';

const dir = path.dirname(fileURLToPath(import.meta.url));
if (fs.existsSync(path.join(dir, '.env'))) process.loadEnvFile(path.join(dir, '.env'));

const db = new DatabaseSync(process.env.DB_PATH || path.join(dir, 'santa.db'));
db.exec(`CREATE TABLE IF NOT EXISTS entries (
  email TEXT PRIMARY KEY,
  wish TEXT NOT NULL,
  got_email TEXT NOT NULL
)`);

const transport = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null;

async function sendMail(to, subject, text) {
  if (!transport) return console.log(`\n--- EMAIL (console mode) ---\nTo: ${to}\nSubject: ${subject}\n${text}\n`);
  try {
    await transport.sendMail({ from: process.env.MAIL_FROM, to, subject, text });
  } catch (e) {
    console.error('Mail failed for', to, e.message);
  }
}

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (s) => String(s ?? '').trim();

function wishMail(wish) {
  return `The person you are the Secret Santa for wants:\n\n"${wish}"\n\nThey don't know who you are. Happy gifting!`;
}

async function handleSubmit(body) {
  const email = clean(body.email).toLowerCase();
  const got = clean(body.got_email).toLowerCase();
  const wish = clean(body.wish).slice(0, 1000);
  if (!emailRe.test(email) || !emailRe.test(got)) return [400, 'Enter valid email addresses.'];
  if (!wish) return [400, 'Tell us what gift you want.'];
  if (email === got) return [400, 'You cannot be your own Secret Santa.'];

  const clash = db.prepare('SELECT 1 FROM entries WHERE got_email = ? AND email != ?').get(got, email);
  if (clash) return [409, 'Someone else already picked that person.'];

  db.prepare(`INSERT INTO entries (email, wish, got_email) VALUES (?, ?, ?)
              ON CONFLICT(email) DO UPDATE SET wish = excluded.wish, got_email = excluded.got_email`)
    .run(email, wish, got);

  // 1. If the person I got has already answered, send me their answer.
  const target = db.prepare('SELECT wish FROM entries WHERE email = ?').get(got);
  if (target) await sendMail(email, 'Your Secret Santa match', wishMail(target.wish));

  // 2. Whoever got me receives my answer.
  const givers = db.prepare('SELECT email FROM entries WHERE got_email = ?').all(email);
  for (const g of givers) await sendMail(g.email, 'Your Secret Santa match', wishMail(wish));

  return [200, target
    ? 'Submitted. Check your email for your match\'s wish.'
    : 'Submitted. You\'ll get an email once the person you picked submits their answer.'];
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/api/submit') {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 10000) return res.writeHead(413).end(); }
    let body;
    try { body = JSON.parse(raw); } catch { body = {}; }
    const [status, message] = await handleSubmit(body);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ message }));
  }
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(dir, 'public', 'index.html')));
  }
  res.writeHead(404).end('Not found');
});

server.listen(process.env.PORT || 3000, () => console.log('Secret Santa running on port', process.env.PORT || 3000));
