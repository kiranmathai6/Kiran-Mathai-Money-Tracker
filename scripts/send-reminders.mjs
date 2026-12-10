// Sends today's phone reminders (payday prompt, payments due tomorrow).
// Run by .github/workflows/reminders.yml. Needs: SUPABASE_DB_URL, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.
// Reads only what the database function mm_reminders() returns; prints no personal data to the log.
import { execFileSync } from 'node:child_process';
import webpush from 'web-push';

const { SUPABASE_DB_URL: db, VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT } = process.env;
if (!db || !pub || !priv) {
  console.log('::notice::Reminder secrets not set — skipping.');
  process.exit(0);
}
webpush.setVapidDetails(VAPID_SUBJECT || 'https://github.com/', pub, priv);

const psql = (sql) => execFileSync('psql', [db, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
const rows = JSON.parse(psql("select coalesce(json_agg(r), '[]') from public.mm_reminders() r").trim() || '[]');
let sent = 0;
let gone = 0;
for (const r of rows) {
  try {
    await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, JSON.stringify({ title: r.title, body: r.body, url: r.url, tag: r.title }), { TTL: 6 * 3600 });
    sent++;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) {
      // the phone unsubscribed or the subscription expired: stop sending to it
      execFileSync('psql', [db, '-At', '-v', 'ON_ERROR_STOP=1', '-v', `ep=${r.endpoint}`], { input: "select public.mm_push_gone(:'ep');", encoding: 'utf8' });
      gone++;
    } else {
      console.error('send failed with status', e.statusCode ?? 'unknown');
      process.exitCode = 1;
    }
  }
}
console.log(`reminders: ${rows.length} due, ${sent} sent, ${gone} expired subscriptions removed`);
