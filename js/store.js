/* DukanLite — data store
   Server mode (default when the Node server is running): shops, products, orders and accounts
   live in MongoDB (database "mangoes"); every device sees the same data and gets live updates.
   Local mode (fallback when opened without the server, e.g. GitHub Pages): js/local-api.js
   answers the same API calls from this browser's localStorage.

   The state the pages read always describes ONE shop at a time (state.shop) plus the
   orders the logged-in customer / shopkeeper may see. This device keeps only its login
   tokens, one cart per shop and the shop the customer chose last. */
window.DL = window.DL || {};

DL.store = (() => {
  const DEVICE_KEY = 'dukaanlite:device:v3';
  const AUTH_KEY = 'dukaanlite:auth:v1';
  const SHARED = ['shop', 'shops', 'products', 'orders', 'settings', 'staff', 'nextOrderId', 'me'];
  const HEADERS = { customer: 'X-Customer-Token', shopkeeper: 'X-Shop-Token' };
  const clientId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const remoteListeners = new Set();
  const statusListeners = new Set();
  let mode = 'local';
  let online = true;
  let tokens = {};
  let device = { carts: {}, chosenShop: '' };
  const state = {
    shop: '', shops: [], products: [], orders: [], settings: null, staff: [], nextOrderId: 0,
    me: { customer: null, shopkeeper: null }, cart: {},
  };

  const readJSON = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } };
  const writeJSON = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } };
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o[k]]));

  function loadDevice() {
    const d = readJSON(DEVICE_KEY) || {};
    device = { carts: d.carts && typeof d.carts === 'object' ? d.carts : {}, chosenShop: typeof d.chosenShop === 'string' ? d.chosenShop : '' };
    tokens = pick(readJSON(AUTH_KEY) || {}, ['customer', 'shopkeeper']);
    state.cart = device.carts[state.shop] || {};
  }
  function save() {
    if (state.shop) device.carts[state.shop] = state.cart;
    writeJSON(DEVICE_KEY, device);
  }
  const saveTokens = () => writeJSON(AUTH_KEY, tokens);

  const emitRemote = () => remoteListeners.forEach((fn) => fn());
  const setOnline = (v) => { if (v !== online) { online = v; statusListeners.forEach((fn) => fn(v)); } };

  async function api(method, path, body) {
    const auth = {};
    Object.entries(tokens).forEach(([role, t]) => { if (t) auth[HEADERS[role]] = t; });
    if (mode === 'local') {
      try {
        return JSON.parse(JSON.stringify(await DL.localApi.handle(method, path, body, tokens)));
      } catch (err) {
        if (!err.status || err.status >= 500) console.error(err);
        throw err;
      }
    }
    let res;
    try {
      res = await fetch(`/api${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': clientId, ...auth },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
      });
    } catch (e) {
      setOnline(false);
      throw new Error('Can’t reach the shop server. Check your internet connection.');
    }
    setOnline(true);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function pull() {
    let d;
    try {
      d = await api('GET', `/state${state.shop ? `?shop=${encodeURIComponent(state.shop)}` : ''}`);
    } catch (err) {
      if (err.status !== 404 || !state.shop) throw err;
      // the shop is gone (e.g. demo reset): forget it and load without one
      if (device.chosenShop === state.shop) device.chosenShop = '';
      state.shop = '';
      save();
      d = await api('GET', '/state');
    }
    Object.assign(state, pick(d, SHARED));
    // a token the server no longer accepts (expired, logged out elsewhere, demo reset): drop it
    let changed = false;
    ['customer', 'shopkeeper'].forEach((role) => { if (tokens[role] && !state.me[role]) { delete tokens[role]; changed = true; } });
    if (changed) saveTokens();
    state.cart = device.carts[state.shop] || {};
  }

  /* Load a shop's catalogue (and its orders for its shopkeeper) */
  async function useShop(id, { force = false } = {}) {
    if (!force && id === state.shop && state.settings) return;
    save();
    state.shop = id || '';
    await pull();
  }

  function connectEvents() {
    if (!window.EventSource) return;
    const es = new EventSource('/api/events');
    let dropped = false;
    es.addEventListener('change', async (e) => {
      let d = {};
      try { d = JSON.parse(e.data); } catch (err) { /* ignore */ }
      if (d.clientId === clientId) return; // our own write, already applied
      const me = state.me || {};
      const relevant = !d.shopId
        || d.shopId === state.shop
        || (me.shopkeeper && d.shopId === me.shopkeeper.shopId)
        || (me.customer && d.customerId && d.customerId === me.customer.id);
      if (!relevant) return;
      try { await pull(); emitRemote(); } catch (err) { /* will retry on next event */ }
    });
    es.onerror = () => { dropped = true; setOnline(false); };
    es.onopen = async () => {
      setOnline(true);
      if (dropped) { dropped = false; try { await pull(); emitRemote(); } catch (err) { /* ignore */ } }
    };
  }

  // another tab changed this device's cart / login, or (local mode) the browser database
  window.addEventListener('storage', async (e) => {
    if (e.key === DEVICE_KEY || e.key === AUTH_KEY) {
      loadDevice();
      try { await pull(); } catch (err) { /* ignore */ }
      emitRemote();
    } else if (mode === 'local' && e.key === DL.localApi.KEY) {
      try { await pull(); emitRemote(); } catch (err) { /* ignore */ }
    }
  });

  async function init() {
    loadDevice();
    mode = 'local';
    if (location.protocol !== 'file:') {
      try {
        const r = await fetch('/api/health', { cache: 'no-store' });
        if (r.ok && (await r.json()).ok) mode = 'server';
      } catch (e) { /* no server: browser-only mode */ }
    }
    state.shop = device.chosenShop;
    await pull();
    if (mode === 'server') connectEvents();
  }

  const ready = init();

  return {
    ready,
    get: () => state,
    set(mutator) { mutator(state); save(); },
    api,
    refresh: pull,
    useShop,
    mode: () => mode,
    isOnline: () => online,
    chosenShop: () => (state.shops.some((s) => s.id === device.chosenShop) ? device.chosenShop : ''),
    chooseShop(id) { device.chosenShop = id; save(); },
    me: () => state.me || { customer: null, shopkeeper: null },
    async login(role, phone, password) {
      const r = await api('POST', '/auth/login', { role, phone, password });
      tokens[role] = r.token;
      saveTokens();
      await pull();
      return r.user;
    },
    async signup(body) {
      const r = await api('POST', '/auth/signup', body);
      tokens[body.role] = r.token;
      saveTokens();
      if (body.role === 'shopkeeper') state.shop = r.user.shopId;
      await pull();
      return r.user;
    },
    async logout(role) {
      try { await api('POST', '/auth/logout', { role }); } catch (e) { /* logging out anyway */ }
      delete tokens[role];
      saveTokens();
      await pull();
    },
    onRemote(fn) { remoteListeners.add(fn); return () => remoteListeners.delete(fn); },
    onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
    async reset() {
      await api('POST', '/reset');
      tokens = {};
      saveTokens();
      device = { carts: {}, chosenShop: '' };
      state.shop = '';
      save();
      await pull();
    },
  };
})();
