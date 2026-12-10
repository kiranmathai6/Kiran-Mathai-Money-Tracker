/**
 * The Supabase key the app uses must be the public (anon / publishable) one. The admin key
 * (service_role / sb_secret_…) bypasses all database security and must never be stored in the app.
 * Returns a friendly problem description, or '' when the key is fine.
 */
export function publicKeyProblem(key: string): string {
  const k = key.trim();
  if (k.startsWith('sb_secret_')) return 'That’s the secret (admin) key — never put it in an app. Copy the publishable key instead.';
  if (k.startsWith('sb_publishable_')) return '';
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const role = JSON.parse(atob(b64 + '==='.slice((b64.length + 3) % 4)))?.role;
      if (role === 'anon') return '';
      if (role === 'service_role') return 'That’s the service_role (admin) key — never put it in an app. Copy the “anon public” key instead.';
    } catch {
      /* fall through */
    }
  }
  return 'That doesn’t look like a Supabase publishable (anon) key.';
}
