/* DukanLite — browser-only API
   Used when the site runs without the Node server (GitHub Pages, or opening index.html directly).
   It answers the same /api calls as server/index.js, with the same rules from js/core.js,
   but keeps everything in this browser's localStorage. Good for demos; there is no real
   security here because the whole "database" lives on this one device. */
window.DL = window.DL || {};

DL.localApi = (() => {
  const KEY = 'dukaanlite:db:v3';
  const C = DL.core;
  const { fail } = C;
  const SESSION_MS = 30 * 864e5;

  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  const randomHex = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); };

  async function hashPassword(password, salt) {
    if (window.crypto && crypto.subtle) {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
      return hex(bits);
    }
    let h = 5381; // no WebCrypto (very old browser / insecure context): simple fallback
    for (const ch of salt + password) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
    return `x${h.toString(16)}`;
  }
  async function makeUser({ id, name, phone, password, address = '' }, role, shopId = '') {
    const salt = randomHex(16);
    return { id, role, name, phone, address, shopId, salt, hash: await hashPassword(password, salt), createdAt: Date.now() };
  }

  let db = null;
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } };
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* storage full: keep working in memory */ } };

  async function seed() {
    const shops = DL.seedShops;
    const orders = DL.seedOrders();
    db = {
      version: 3,
      shops: shops.map((s) => ({ id: s.id, settings: { ...s.settings }, staff: [...s.staff], ownerId: s.owner.id, createdAt: Date.now() })),
      users: [
        ...(await Promise.all(shops.map((s) => makeUser(s.owner, 'shopkeeper', s.id)))),
        ...(await Promise.all(DL.demoCustomers.map((c) => makeUser(c, 'customer')))),
      ],
      products: DL.seedCatalog(),
      orders,
      sessions: {},
      seq: orders.reduce((a, o) => Math.max(a, o.id), 1000),
    };
    persist();
  }

  let ready = null;
  function init() {
    if (!ready) {
      ready = (async () => {
        const d = load();
        if (d && d.version === 3 && Array.isArray(d.shops)) db = d; else await seed();
      })();
    }
    return ready;
  }

  const userFor = (token, role) => {
    const s = token && db.sessions[token];
    if (!s || s.role !== role || s.expiresAt < Date.now()) return null;
    return db.users.find((u) => u.id === s.userId && u.role === role) || null;
  };
  const shopById = (id) => db.shops.find((s) => s.id === id) || null;
  const shopCards = () => db.shops.map((s) => C.shopCard(s, db.products.filter((p) => p.shopId === s.id)));
  function startSession(user) {
    const token = randomHex(24);
    db.sessions[token] = { userId: user.id, role: user.role, expiresAt: Date.now() + SESSION_MS };
    return token;
  }

  async function handle(method, fullPath, body, tokens = {}) {
    await init();
    db = load() || db; // another tab may have written since
    const [path, qs = ''] = fullPath.split('?');
    const query = new URLSearchParams(qs);
    const customer = userFor(tokens.customer, 'customer');
    const shopkeeper = userFor(tokens.shopkeeper, 'shopkeeper');
    const needCustomer = () => customer || fail('Please log in as a customer first', 401);
    const needShopkeeper = () => shopkeeper || fail('Please log in as a shopkeeper first', 401);
    const route = `${method} ${path}`;
    let m;

    if (route === 'GET /health') return { ok: true, db: 'browser' };
    if (route === 'GET /shops') return shopCards();

    if (route === 'GET /state') {
      const shopId = query.get('shop') || '';
      const shop = shopId ? shopById(shopId) : null;
      if (shopId && !shop) fail('Shop not found', 404);
      const orders = db.orders
        .filter((o) => (shopkeeper && o.shopId === shopkeeper.shopId) || (customer && o.customerId === customer.id))
        .sort((a, b) => b.createdAt - a.createdAt);
      return {
        shop: shop ? shop.id : '',
        shops: shopCards(),
        products: shop ? db.products.filter((p) => p.shopId === shop.id) : [],
        orders,
        settings: shop ? shop.settings : null,
        staff: shop ? shop.staff : [],
        nextOrderId: db.seq + 1,
        me: { customer: C.publicUser(customer), shopkeeper: C.publicUser(shopkeeper) },
      };
    }

    if (route === 'POST /auth/signup') {
      const d = C.checkSignup(body);
      if (db.users.some((u) => u.role === d.role && u.phone === d.phone)) fail(`A ${d.role} account with this number already exists. Log in instead.`, 409);
      const id = `u-${randomHex(6)}`;
      let shopId = '';
      if (d.role === 'shopkeeper') {
        shopId = C.slugify(d.shop.shopName);
        if (shopById(shopId)) shopId = `${shopId}-${randomHex(2)}`;
        db.shops.push({ id: shopId, settings: d.shop, staff: [d.name], ownerId: id, createdAt: Date.now() });
      }
      const user = await makeUser({ id, name: d.name, phone: d.phone, password: d.password, address: d.address }, d.role, shopId);
      db.users.push(user);
      const token = startSession(user);
      persist();
      return { token, user: C.publicUser(user) };
    }

    if (route === 'POST /auth/login') {
      const d = C.checkLogin(body);
      const user = db.users.find((u) => u.role === d.role && u.phone === d.phone);
      if (!user || (await hashPassword(d.password, user.salt)) !== user.hash) fail('Wrong mobile number or password', 401);
      const token = startSession(user);
      persist();
      return { token, user: C.publicUser(user) };
    }

    if (route === 'POST /auth/logout') {
      const role = C.ROLES.includes(body && body.role) ? body.role : fail('Unknown account type');
      if (tokens[role]) { delete db.sessions[tokens[role]]; persist(); }
      return { ok: true };
    }

    if ((m = path.match(/^\/products\/([^/]+)$/))) {
      const sk = needShopkeeper();
      const id = decodeURIComponent(m[1]);
      const i = db.products.findIndex((p) => p.id === id);
      if (method === 'PUT') {
        const p = C.cleanProduct(id, body);
        if (i >= 0 && db.products[i].shopId !== sk.shopId) fail('That product belongs to another shop', 403);
        const saved = { ...p, shopId: sk.shopId };
        if (i >= 0) db.products[i] = saved; else db.products.unshift(saved);
        persist();
        return saved;
      }
      if (i < 0 || db.products[i].shopId !== sk.shopId) fail('Product not found in your shop', 404);
      if (method === 'PATCH') {
        Object.assign(db.products[i], C.productPatch(body));
        persist();
        return db.products[i];
      }
      if (method === 'DELETE') {
        db.products.splice(i, 1);
        persist();
        return { ok: true };
      }
    }

    if (route === 'POST /orders') {
      const cu = needCustomer();
      const shop = shopById(body && body.shopId) || fail('Shop not found', 404);
      const input = C.checkOrderInput(body);
      const inStockProducts = db.products.filter((p) => p.shopId === shop.id && p.inStock && input.wanted.has(p.id));
      const order = C.buildOrder({ id: db.seq + 1, input, inStockProducts, shop, customerId: cu.id, now: Date.now() });
      db.seq += 1;
      db.orders.unshift(order);
      cu.address = input.address;
      persist();
      return order;
    }

    if ((m = path.match(/^\/orders\/(\d+)$/)) && method === 'PATCH') {
      const sk = needShopkeeper();
      const o = db.orders.find((x) => x.id === Number(m[1]) && x.shopId === sk.shopId) || fail('Order not found in your shop', 404);
      C.applyPatch(o, C.orderPatch(o, body, shopById(sk.shopId).staff, Date.now()));
      persist();
      return o;
    }

    if (route === 'PUT /settings') {
      const sk = needShopkeeper();
      const { settings, staff } = C.cleanSettings(body);
      Object.assign(shopById(sk.shopId), { settings, staff });
      persist();
      return { settings, staff };
    }

    if (route === 'POST /reset') {
      needShopkeeper();
      await seed();
      return { ok: true };
    }

    fail('Not found', 404);
  }

  return { KEY, handle };
})();
