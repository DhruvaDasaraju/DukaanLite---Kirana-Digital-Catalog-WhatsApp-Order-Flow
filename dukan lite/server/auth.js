// Passwords and login sessions (Node's built-in crypto, no extra packages)
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const KEYLEN = 64;

export const SESSION_DAYS = 30;

// Store a random salt + scrypt hash, never the password itself
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = (await scryptAsync(password, salt, KEYLEN)).toString('hex');
  return { salt, hash };
}

export async function verifyPassword(password, user) {
  if (!user || !user.salt || !user.hash) {
    await scryptAsync(password, 'no-user-salt', KEYLEN); // same work either way, so timing doesn't reveal unknown numbers
    return false;
  }
  const given = await scryptAsync(password, user.salt, KEYLEN);
  const stored = Buffer.from(user.hash, 'hex');
  return stored.length === given.length && timingSafeEqual(stored, given);
}

// The browser keeps the token; the database keeps only its SHA-256, so a leaked database can't be used to log in
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token) => createHash('sha256').update(String(token)).digest('hex');

// Slow down password guessing: 8 failed tries per phone + IP in 15 minutes
const failures = new Map();
const WINDOW = 15 * 60 * 1000;
export function tooManyFailures(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > WINDOW) return false;
  return f.count >= 8;
}
export function recordFailure(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > WINDOW) failures.set(key, { count: 1, first: Date.now() });
  else f.count += 1;
}
export const clearFailures = (key) => failures.delete(key);
