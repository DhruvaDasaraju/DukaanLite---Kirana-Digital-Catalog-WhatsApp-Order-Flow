// MongoDB connection + seeding for the "mangoes" database
import { MongoClient } from 'mongodb';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { hashPassword } from './auth.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Tiny .env loader (KEY=value lines) so no extra dependency is needed
const envFile = join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

export const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
export const DB_NAME = process.env.DB_NAME || 'mangoes';

/* Load the front-end's data.js (seed data) and core.js (shared rules) so there is one source of truth */
function loadShared() {
  const ctx = {};
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['public/js/data.js', 'public/js/core.js']) vm.runInContext(readFileSync(join(ROOT, f), 'utf8'), ctx, { filename: f });
  return ctx.DL;
}
const DL = loadShared();
export const core = DL.core;

let client;
let db;

export async function connect() {
  if (db) return db;
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  db = client.db(DB_NAME);
  await Promise.all([
    db.collection('products').createIndex({ shopId: 1, cat: 1 }),
    db.collection('orders').createIndex({ shopId: 1, status: 1, createdAt: -1 }),
    db.collection('orders').createIndex({ customerId: 1, createdAt: -1 }),
    db.collection('users').createIndex({ role: 1, phone: 1 }, { unique: true }),
    db.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }), // MongoDB deletes expired logins
  ]);
  return db;
}

export async function close() {
  if (client) await client.close();
  client = null;
  db = null;
}

export const col = (name) => db.collection(name);

/* Map between API objects ({ id }) and MongoDB documents ({ _id }) */
export const toDoc = ({ id, ...rest }) => ({ _id: id, ...rest });
export const fromDoc = (doc) => {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { id: _id, ...rest };
};

async function userDoc({ id, name, phone, password, address = '' }, role, shopId = '') {
  const { salt, hash } = await hashPassword(password);
  return { _id: id, role, name, phone, address, shopId, salt, hash, createdAt: Date.now() };
}

/* Seeds when the database has no shops yet (first run, or an older single-shop database). */
export async function seed({ reset = false } = {}) {
  await connect();
  if (!reset && (await col('shops').estimatedDocumentCount()) > 0) return { seeded: false };
  // 'settings' held the single shop in the old version; it is replaced by 'shops'
  await Promise.all(['shops', 'products', 'orders', 'users', 'sessions', 'counters', 'settings'].map((c) => col(c).deleteMany({})));
  const shops = DL.seedShops;
  const users = [
    ...(await Promise.all(shops.map((s) => userDoc(s.owner, 'shopkeeper', s.id)))),
    ...(await Promise.all(DL.demoCustomers.map((c) => userDoc(c, 'customer')))),
  ];
  const products = DL.seedCatalog();
  const orders = DL.seedOrders();
  await col('shops').insertMany(shops.map((s) => ({ _id: s.id, settings: s.settings, staff: s.staff, ownerId: s.owner.id, createdAt: Date.now() })));
  await col('users').insertMany(users);
  await col('products').insertMany(products.map(toDoc));
  await col('orders').insertMany(orders.map(toDoc));
  const maxId = orders.reduce((a, o) => Math.max(a, o.id), 1000);
  await col('counters').insertOne({ _id: 'orderId', seq: maxId });
  return { seeded: true, shops: shops.length, products: products.length, orders: orders.length, users: users.length };
}
