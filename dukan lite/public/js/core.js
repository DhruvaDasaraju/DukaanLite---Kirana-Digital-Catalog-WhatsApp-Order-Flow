/* DukanLite — shared rules
   Pure functions used by BOTH the Node server (server/index.js loads this file)
   and the browser-only mode (js/local-api.js), so validation and the order flow
   behave the same everywhere. Every function throws an Error with .status on bad input. */
window.DL = window.DL || {};

DL.core = (() => {
  const CATEGORIES = ['Staples', 'Dairy', 'Snacks', 'Beverages', 'Household'];
  const STATUSES = ['new', 'packed', 'out', 'delivered'];
  const ROLES = ['customer', 'shopkeeper'];

  function fail(message, status = 400) {
    const e = new Error(message);
    e.status = status;
    throw e;
  }
  const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const normPhone = (v) => String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'shop';

  function checkPhone(raw) {
    const phone = normPhone(raw);
    if (phone.length !== 10) fail('Phone must be 10 digits');
    if (!/^[6-9]/.test(phone)) fail('Mobile numbers start with 6, 7, 8 or 9');
    return phone;
  }

  /* ---------- accounts ---------- */
  function checkLogin(body) {
    const b = body || {};
    const role = ROLES.includes(b.role) ? b.role : fail('Unknown account type');
    const phone = normPhone(b.phone);
    const password = typeof b.password === 'string' ? b.password : '';
    if (!phone || !password) fail('Enter your mobile number and password');
    return { role, phone, password };
  }

  function checkSignup(body) {
    const b = body || {};
    const role = ROLES.includes(b.role) ? b.role : fail('Unknown account type');
    const name = str(b.name, 60);
    if (name.length < 2) fail('Please enter your name');
    const phone = checkPhone(b.phone);
    const password = typeof b.password === 'string' ? b.password : '';
    if (password.length < 6) fail('Password must be at least 6 characters');
    if (password.length > 100) fail('Password is too long');
    const out = { role, name, phone, password, address: str(b.address, 300) };
    if (role === 'shopkeeper') {
      const s = b.shop || {};
      const shopName = str(s.shopName, 80);
      if (shopName.length < 3) fail('Please enter the shop name');
      const whatsapp = String(s.whatsapp || '').replace(/\D/g, '');
      if (whatsapp.length < 11 || whatsapp.length > 15) fail('Use the shop WhatsApp number with country code, like 919876543210');
      out.shop = { shopName, area: str(s.area, 120), whatsapp, openHour: 8, closeHour: 21, minOrder: 0, deliveryMins: 30 };
    }
    return out;
  }

  /* public view of a user (never includes the password hash) */
  const publicUser = (u) => (u ? { id: u.id, role: u.role, name: u.name, phone: u.phone, address: u.address || '', shopId: u.shopId || '' } : null);

  /* ---------- shops ---------- */
  function cleanSettings(body) {
    const b = body || {};
    const s = b.settings || {};
    const settings = {
      shopName: str(s.shopName, 80) || fail('Please enter the shop name'),
      area: str(s.area, 120),
      whatsapp: String(s.whatsapp || '').replace(/\D/g, ''),
      openHour: Math.min(23, Math.max(0, Math.round(Number(s.openHour)) || 0)),
      closeHour: Math.min(24, Math.max(1, Math.round(Number(s.closeHour)) || 24)),
      minOrder: Math.max(0, Math.round(Number(s.minOrder) || 0)),
      deliveryMins: Math.min(120, Math.max(5, Math.round(Number(s.deliveryMins)) || 30)),
    };
    if (settings.whatsapp.length < 11 || settings.whatsapp.length > 15) fail('Use the full WhatsApp number with country code, like 919876543210');
    const staff = Array.isArray(b.staff) ? [...new Set(b.staff.map((x) => str(x, 40)).filter(Boolean))] : [];
    if (!staff.length) fail('Add at least one delivery person');
    return { settings, staff };
  }

  /* A shop as shown in the store list. products: that shop's products ({ cat, img, inStock } is enough) */
  function shopCard(shop, products = []) {
    const cats = CATEGORIES.filter((c) => products.some((p) => p.cat === c));
    const photos = products
      .filter((p) => p.inStock !== false && typeof p.img === 'string' && /^img\/products\/[\w-]+\.(jpg|jpeg|png|webp)$/.test(p.img))
      .map((p) => p.img);
    return {
      id: shop.id,
      shopName: shop.settings.shopName,
      area: shop.settings.area,
      openHour: shop.settings.openHour,
      closeHour: shop.settings.closeHour,
      minOrder: shop.settings.minOrder,
      deliveryMins: shop.settings.deliveryMins || 30,
      productCount: products.length,
      cats,
      photos: [...new Set(photos)].slice(0, 4),
    };
  }

  /* ---------- products ---------- */
  function cleanProduct(id, body) {
    if (!/^[\w-]{1,40}$/.test(String(id))) fail('Invalid product id');
    const b = body || {};
    const p = {
      id: String(id),
      name: str(b.name, 80),
      unit: str(b.unit, 30),
      price: Math.round(Number(b.price)),
      cat: CATEGORIES.includes(b.cat) ? b.cat : fail('Choose a valid category'),
      inStock: b.inStock !== false,
      tags: str(b.tags, 200),
      img: typeof b.img === 'string' ? b.img : '',
    };
    if (!p.name) fail('Please enter a product name');
    if (!p.unit) fail('Add the pack size, like 1 kg or 500 ml');
    if (!Number.isFinite(p.price) || p.price < 1 || p.price > 100000) fail('Price must be at least ₹1');
    if (p.img && !/^(img\/products\/[\w-]+\.(jpg|jpeg|png|webp)|data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$/.test(p.img)) fail('Product photo is not a valid image');
    if (p.img.length > 1500000) fail('Product photo is too large');
    return p;
  }

  function productPatch(body) {
    const b = body || {};
    const set = {};
    if ('price' in b) {
      const price = Math.round(Number(b.price));
      if (!Number.isFinite(price) || price < 1 || price > 100000) fail('Price must be at least ₹1');
      set.price = price;
    }
    if ('inStock' in b) set.inStock = !!b.inStock;
    if (!Object.keys(set).length) fail('Nothing to update');
    return set;
  }

  /* ---------- orders ---------- */
  function checkOrderInput(body) {
    const b = body || {};
    const name = str(b.name, 80);
    const address = str(b.address, 300);
    if (name.length < 2) fail('Please enter your name');
    const phone = checkPhone(b.phone);
    if (address.length < 10) fail('Add a bit more detail to the address: house number, street or landmark');
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 60) fail('Your cart is empty');
    const wanted = new Map();
    for (const it of b.items) {
      const qty = Math.round(Number(it && it.qty));
      if (it && typeof it.id === 'string' && qty >= 1 && qty <= 99) wanted.set(it.id, qty);
    }
    if (!wanted.size) fail('Your cart is empty');
    return { name, phone, address, note: str(b.note, 140), wanted };
  }

  /* inStockProducts: the shop's in-stock products whose ids are in `wanted` (priced from the database) */
  function buildOrder({ id, input, inStockProducts, shop, customerId, now }) {
    const items = inStockProducts
      .filter((p) => input.wanted.has(p.id))
      .map((p) => ({ id: p.id, name: p.name, unit: p.unit, price: p.price, img: p.img || '', qty: input.wanted.get(p.id) }));
    if (!items.length) fail('None of the items in your cart are in stock right now');
    const total = items.reduce((a, i) => a + i.price * i.qty, 0);
    const min = Number(shop.settings.minOrder) || 0;
    if (total < min) fail(`Add ₹${min - total} more. The minimum order is ₹${min}.`);
    return {
      id,
      shopId: shop.id,
      shopName: shop.settings.shopName,
      shopWhatsapp: shop.settings.whatsapp,
      customerId: customerId || '',
      name: input.name, phone: input.phone, address: input.address, note: input.note,
      items, total,
      status: 'new', assignee: '', createdAt: now, history: { new: now }, checked: [],
    };
  }

  /* Returns MongoDB-style { set, unset } using dot notation for history.* */
  function orderPatch(current, body, staff, now) {
    const b = body || {};
    const set = {};
    const unset = {};
    if ('assignee' in b) {
      const a = str(b.assignee, 40);
      if (a && !staff.includes(a)) fail('That delivery person is not in the staff list');
      set.assignee = a;
    }
    if ('checked' in b) {
      if (!Array.isArray(b.checked)) fail('Invalid checklist');
      const ids = new Set(current.items.map((i) => i.id));
      set.checked = [...new Set(b.checked.filter((x) => ids.has(x)))];
    }
    if ('status' in b) {
      const to = STATUSES.indexOf(b.status);
      const from = STATUSES.indexOf(current.status);
      if (to < 0) fail('Unknown status');
      if (to !== from) {
        if (to > from + 1) fail('Orders move one step at a time');
        const assignee = set.assignee !== undefined ? set.assignee : current.assignee;
        if (b.status === 'out' && !assignee) fail('Choose who will deliver it first');
        set.status = b.status;
        if (to > from) set[`history.${b.status}`] = now;
        else STATUSES.slice(to + 1).forEach((k) => { unset[`history.${k}`] = ''; });
        if (to >= 2) set.checked = current.items.map((i) => i.id);
      }
    }
    if (!Object.keys(set).length && !Object.keys(unset).length) fail('Nothing to update');
    return { set, unset };
  }

  /* Apply a { set, unset } patch to a plain object (browser-only mode) */
  function applyPatch(obj, { set = {}, unset = {} }) {
    const walk = (path, fn) => {
      const keys = path.split('.');
      let o = obj;
      for (const k of keys.slice(0, -1)) { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; o = o[k]; }
      fn(o, keys[keys.length - 1]);
    };
    Object.entries(set).forEach(([k, v]) => walk(k, (o, last) => { o[last] = v; }));
    Object.keys(unset).forEach((k) => walk(k, (o, last) => { delete o[last]; }));
    return obj;
  }

  return {
    CATEGORIES, STATUSES, ROLES, fail, str, normPhone, slugify, checkPhone,
    checkLogin, checkSignup, publicUser, cleanSettings, shopCard,
    cleanProduct, productPatch, checkOrderInput, buildOrder, orderPatch, applyPatch,
  };
})();
