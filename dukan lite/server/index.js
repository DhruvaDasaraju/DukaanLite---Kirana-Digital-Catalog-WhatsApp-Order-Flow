// DukanLite API + static site, backed by MongoDB (database "mangoes")
// Many shops; customers and shopkeepers log in separately.
import express from 'express';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { connect, seed, col, toDoc, fromDoc, core, ROOT, DB_NAME } from './db.js';
import { hashPassword, verifyPassword, newToken, tokenHash, SESSION_DAYS, tooManyFailures, recordFailure, clearFailures } from './auth.js';

const PORT = Number(process.env.PORT) || 5510;
const { fail } = core;

const app = express();
app.disable('x-powered-by');

// Behind a hosting proxy (e.g. Render) every request arrives from the proxy, so the login
// limit would treat all visitors as one. TRUST_PROXY = number of proxies in front of the app,
// so req.ip becomes the real visitor. Unset (local use) = trust no proxy.
const TRUST_PROXY = Number(process.env.TRUST_PROXY);
if (Number.isInteger(TRUST_PROXY) && TRUST_PROXY > 0) app.set('trust proxy', TRUST_PROXY);
app.use(express.json({ limit: '2mb' })); // product photos are stored as small JPEG data URLs

/* ---------- live updates (Server-Sent Events) ---------- */
const clients = new Set();
function broadcast(req, data) {
  const payload = `event: change\ndata: ${JSON.stringify({ clientId: req.get('x-client-id') || '', ...data })}\n\n`;
  for (const res of clients) res.write(payload);
}
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();

/* ---------- helpers ---------- */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const notFound = (msg) => fail(msg, 404);
const shopOut = (doc) => (doc ? { id: doc._id, settings: doc.settings, staff: doc.staff } : null);
const userOut = (doc) => (doc ? core.publicUser(fromDoc(doc)) : null);

async function getShop(id) {
  return shopOut(await col('shops').findOne({ _id: String(id || '') }));
}
async function nextOrderId() {
  const c = await col('counters').findOne({ _id: 'orderId' });
  return (c?.seq || 1000) + 1;
}

/* ---------- auth ----------
   The browser sends X-Customer-Token and/or X-Shop-Token, so a customer and a shopkeeper
   can be logged in side by side (e.g. two tabs while testing). */
const TOKEN_HEADER = { customer: 'x-customer-token', shopkeeper: 'x-shop-token' };

async function userFor(req, role) {
  const token = req.get(TOKEN_HEADER[role]);
  if (!token) return null;
  const session = await col('sessions').findOne({ _id: tokenHash(token), role });
  if (!session || session.expiresAt < new Date()) return null;
  return col('users').findOne({ _id: session.userId, role });
}
app.use('/api', wrap(async (req, res, next) => {
  const [customer, shopkeeper] = await Promise.all([userFor(req, 'customer'), userFor(req, 'shopkeeper')]);
  req.auth = { customer, shopkeeper };
  next();
}));
const requireCustomer = (req) => req.auth.customer || fail('Please log in as a customer first', 401);
const requireShopkeeper = (req) => req.auth.shopkeeper || fail('Please log in as a shopkeeper first', 401);

async function startSession(user) {
  const token = newToken();
  await col('sessions').insertOne({
    _id: tokenHash(token), userId: user._id, role: user.role,
    createdAt: new Date(), expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5),
  });
  return token;
}

app.post('/api/auth/signup', wrap(async (req, res) => {
  const d = core.checkSignup(req.body);
  if (await col('users').findOne({ role: d.role, phone: d.phone })) fail(`A ${d.role} account with this number already exists. Log in instead.`, 409);
  const id = `u-${randomBytes(6).toString('hex')}`;
  let shopId = '';
  if (d.role === 'shopkeeper') {
    shopId = core.slugify(d.shop.shopName);
    if (await col('shops').findOne({ _id: shopId })) shopId = `${shopId}-${randomBytes(2).toString('hex')}`;
    await col('shops').insertOne({ _id: shopId, settings: d.shop, staff: [d.name], ownerId: id, createdAt: Date.now() });
  }
  const { salt, hash } = await hashPassword(d.password);
  const user = { _id: id, role: d.role, name: d.name, phone: d.phone, address: d.address, shopId, salt, hash, createdAt: Date.now() };
  try {
    await col('users').insertOne(user);
  } catch (err) {
    if (shopId) await col('shops').deleteOne({ _id: shopId });
    if (err.code === 11000) fail(`A ${d.role} account with this number already exists. Log in instead.`, 409);
    throw err;
  }
  if (shopId) broadcast(req, { type: 'shops' });
  res.status(201).json({ token: await startSession(user), user: userOut(user) });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const d = core.checkLogin(req.body);
  const key = `${d.role}:${d.phone}:${req.ip}`;
  if (tooManyFailures(key)) fail('Too many wrong tries. Please wait 15 minutes and try again.', 429);
  const user = await col('users').findOne({ role: d.role, phone: d.phone });
  if (!(await verifyPassword(d.password, user))) {
    recordFailure(key);
    fail('Wrong mobile number or password', 401);
  }
  clearFailures(key);
  res.json({ token: await startSession(user), user: userOut(user) });
}));

app.post('/api/auth/logout', wrap(async (req, res) => {
  const role = core.ROLES.includes(req.body?.role) ? req.body.role : fail('Unknown account type');
  const token = req.get(TOKEN_HEADER[role]);
  if (token) await col('sessions').deleteOne({ _id: tokenHash(token) });
  res.json({ ok: true });
}));

/* ---------- shops & state ---------- */
app.get('/api/health', (req, res) => res.json({ ok: true, db: DB_NAME }));

// Shows the caller only their own address as the server sees it (to check the TRUST_PROXY setting)
app.get('/api/whoami', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ip: req.ip, ips: req.ips, forwardedFor: req.get('x-forwarded-for') || '', trustProxy: Number.isInteger(TRUST_PROXY) && TRUST_PROXY > 0 ? TRUST_PROXY : 0 });
});

async function shopList() {
  const [shops, products] = await Promise.all([
    col('shops').find().sort({ createdAt: 1 }).toArray(),
    // only the start of each photo: enough to keep 'img/products/…' paths without loading uploaded photos
    col('products').find({}, { projection: { shopId: 1, cat: 1, inStock: 1, img: { $substrCP: [{ $ifNull: ['$img', ''] }, 0, 60] } } }).toArray(),
  ]);
  return shops.map((s) => core.shopCard(shopOut(s), products.filter((p) => p.shopId === s._id)));
}

app.get('/api/shops', wrap(async (req, res) => res.json(await shopList())));

// Everything one page needs: the chosen shop's catalogue, plus the orders this person may see
app.get('/api/state', wrap(async (req, res) => {
  const { customer, shopkeeper } = req.auth;
  const shopId = String(req.query.shop || '');
  const shop = shopId ? await getShop(shopId) : null;
  if (shopId && !shop) notFound('Shop not found');

  const orderQueries = [];
  if (shopkeeper) orderQueries.push({ shopId: shopkeeper.shopId });
  if (customer) orderQueries.push({ customerId: customer._id });
  const [products, orders, shops, nextId] = await Promise.all([
    shop ? col('products').find({ shopId: shop.id }).toArray() : [],
    orderQueries.length ? col('orders').find({ $or: orderQueries }).sort({ createdAt: -1 }).toArray() : [],
    shopList(),
    nextOrderId(),
  ]);
  res.set('Cache-Control', 'no-store');
  res.json({
    shop: shop ? shop.id : '',
    shops,
    products: products.map(fromDoc),
    orders: orders.map(fromDoc),
    settings: shop ? shop.settings : null,
    staff: shop ? shop.staff : [],
    nextOrderId: nextId,
    me: { customer: userOut(customer), shopkeeper: userOut(shopkeeper) },
  });
}));

/* ---------- products (shopkeeper, own shop only) ---------- */
app.put('/api/products/:id', wrap(async (req, res) => {
  const sk = requireShopkeeper(req);
  const p = core.cleanProduct(req.params.id, req.body);
  const existing = await col('products').findOne({ _id: p.id });
  if (existing && existing.shopId !== sk.shopId) fail('That product belongs to another shop', 403);
  await col('products').replaceOne({ _id: p.id }, toDoc({ ...p, shopId: sk.shopId }), { upsert: true });
  broadcast(req, { type: 'products', shopId: sk.shopId });
  res.json({ ...p, shopId: sk.shopId });
}));

app.patch('/api/products/:id', wrap(async (req, res) => {
  const sk = requireShopkeeper(req);
  const set = core.productPatch(req.body);
  const r = await col('products').findOneAndUpdate({ _id: req.params.id, shopId: sk.shopId }, { $set: set }, { returnDocument: 'after' });
  if (!r) notFound('Product not found in your shop');
  broadcast(req, { type: 'products', shopId: sk.shopId });
  res.json(fromDoc(r));
}));

app.delete('/api/products/:id', wrap(async (req, res) => {
  const sk = requireShopkeeper(req);
  const r = await col('products').deleteOne({ _id: req.params.id, shopId: sk.shopId });
  if (!r.deletedCount) notFound('Product not found in your shop');
  broadcast(req, { type: 'products', shopId: sk.shopId });
  res.json({ ok: true });
}));

/* ---------- orders ---------- */
// Customer places an order. The server re-prices every line from the database, so totals can't be tampered with.
app.post('/api/orders', wrap(async (req, res) => {
  const cu = requireCustomer(req);
  const shop = (await getShop(req.body?.shopId)) || notFound('Shop not found');
  const input = core.checkOrderInput(req.body);
  const inStockProducts = (await col('products').find({ _id: { $in: [...input.wanted.keys()] }, shopId: shop.id, inStock: true }).toArray()).map(fromDoc);
  core.buildOrder({ id: 0, input, inStockProducts, shop, customerId: cu._id, now: Date.now() }); // validate before using an order number
  const counter = await col('counters').findOneAndUpdate({ _id: 'orderId' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  const order = core.buildOrder({ id: counter.seq, input, inStockProducts, shop, customerId: cu._id, now: Date.now() });
  await col('orders').insertOne(toDoc(order));
  // remember the delivery details on the customer's account for next time
  await col('users').updateOne({ _id: cu._id }, { $set: { address: input.address } });
  broadcast(req, { type: 'orders', shopId: shop.id, customerId: cu._id, newOrder: order.id });
  res.status(201).json(order);
}));

// Shopkeeper (or their delivery staff on the same login) changes status / rider / checklist
app.patch('/api/orders/:id', wrap(async (req, res) => {
  const sk = requireShopkeeper(req);
  const id = Number(req.params.id);
  const current = await col('orders').findOne({ _id: id, shopId: sk.shopId });
  if (!current) notFound('Order not found in your shop');
  const shop = await getShop(sk.shopId);
  const { set, unset } = core.orderPatch(current, req.body, shop.staff, Date.now());
  const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) };
  const r = await col('orders').findOneAndUpdate({ _id: id }, update, { returnDocument: 'after' });
  broadcast(req, { type: 'orders', shopId: sk.shopId, customerId: current.customerId });
  res.json(fromDoc(r));
}));

/* ---------- shop settings (own shop) ---------- */
app.put('/api/settings', wrap(async (req, res) => {
  const sk = requireShopkeeper(req);
  const { settings, staff } = core.cleanSettings(req.body);
  await col('shops').updateOne({ _id: sk.shopId }, { $set: { settings, staff } });
  broadcast(req, { type: 'settings', shopId: sk.shopId });
  res.json({ settings, staff });
}));

// Demo reset: put all the sample shops, accounts and orders back (logs everyone out)
app.post('/api/reset', wrap(async (req, res) => {
  requireShopkeeper(req);
  await seed({ reset: true });
  broadcast(req, { type: 'reset' });
  res.json({ ok: true });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

/* ---------- static site ---------- */
app.use(express.static(join(ROOT, 'public'), { extensions: ['html'], maxAge: '1h', setHeaders: (res, path) => { if (path.endsWith('.html') || path.endsWith('.js') || path.endsWith('.css')) res.setHeader('Cache-Control', 'no-cache'); } }));

/* ---------- errors ---------- */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server. Please try again.' : err.message });
});

/* ---------- start ---------- */
try {
  await connect();
  const r = await seed();
  if (r.seeded) console.log(`Seeded ${r.shops} shops, ${r.products} products, ${r.orders} orders and ${r.users} accounts into "${DB_NAME}"`);
  app.listen(PORT, () => console.log(`Dukan Lite running at http://localhost:${PORT}  (MongoDB database: ${DB_NAME})`));
} catch (err) {
  console.error(`\nCould not connect to MongoDB: ${err.message}`);
  console.error('Start it first with:  npm run db   (or set MONGODB_URI in .env to use MongoDB Atlas)\n');
  process.exit(1);
}
