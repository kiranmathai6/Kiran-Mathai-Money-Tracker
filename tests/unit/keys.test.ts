import { describe, expect, it } from 'vitest';
import { publicKeyProblem } from '../../src/lib/keys';

const jwt = (role: string) => {
  const b = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ iss: 'supabase', role, ref: 'abcdefghij' })}.signature`;
};

describe('publicKeyProblem', () => {
  it('accepts the public keys', () => {
    expect(publicKeyProblem(jwt('anon'))).toBe('');
    expect(publicKeyProblem('sb_publishable_abc123')).toBe('');
  });
  it('refuses admin keys', () => {
    expect(publicKeyProblem(jwt('service_role'))).toMatch(/admin/);
    expect(publicKeyProblem('sb_secret_abc123')).toMatch(/admin/);
  });
  it('refuses anything else', () => {
    expect(publicKeyProblem('hello')).not.toBe('');
  });
});
