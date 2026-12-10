// Safety check before a public build: the Supabase key baked into the website must be the public
// (anon / publishable) key — never the admin key (service_role / sb_secret_), which bypasses all security.
const key = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();
const url = (process.env.VITE_SUPABASE_URL || '').trim();
function role(k) {
  if (k.startsWith('sb_secret_')) return 'secret';
  if (k.startsWith('sb_publishable_')) return 'publishable';
  const parts = k.split('.');
  if (parts.length !== 3) return 'unknown';
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role || 'unknown';
  } catch {
    return 'unknown';
  }
}
if (!key && !url) {
  console.log('No cloud settings given: the site will ask for them on first sign-in.');
  process.exit(0);
}
if (!key || !url) {
  console.error('SUPABASE_URL and SUPABASE_ANON_KEY must both be set (or both left empty).');
  process.exit(1);
}
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url)) {
  console.error('SUPABASE_URL should look like https://<project>.supabase.co');
  process.exit(1);
}
const r = role(key);
if (r === 'secret' || r === 'service_role') {
  console.error('STOP: SUPABASE_ANON_KEY is an admin key. Use the "anon public" / publishable key instead — the admin key must never be put in a website.');
  process.exit(1);
}
if (r !== 'anon' && r !== 'publishable') {
  console.error(`SUPABASE_ANON_KEY doesn't look like a Supabase public key (found: ${r}).`);
  process.exit(1);
}
console.log(`Cloud settings OK: public ${r} key.`);
