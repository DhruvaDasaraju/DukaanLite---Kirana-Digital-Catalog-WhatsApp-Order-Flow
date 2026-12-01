# Dukan Lite — Kirana digital catalog & WhatsApp order flow

[![Live demo](https://img.shields.io/badge/%E2%96%B6%20Live%20demo-open%20the%20website-22c55e?style=for-the-badge)](https://dhruvadasaraju.github.io/DukaanLite---Kirana-Digital-Catalog-WhatsApp-Order-Flow/)

A working, responsive web app built from the *DukaanLite* UI/UX deck (PRD v1.0 · PST_PD_098).
Customers pick a kirana store, browse its catalog, build a cart and send the order on WhatsApp. Each shopkeeper
tracks their own shop's orders on an orders board, and the delivery person packs it with a checklist and marks it delivered.
Customers and shopkeepers have **separate logins**, and there are **several shops** to choose from.

Front end: plain HTML/CSS/JS with [GSAP](https://gsap.com) (ScrollTrigger + Flip). Back end: Node.js + Express +
**MongoDB**. All shop data lives in the MongoDB database **`mangoes`**, so every phone and laptop sees the same
products and orders, with live updates.

> **Live demo:** [dhruvadasaraju.github.io/DukaanLite---Kirana-Digital-Catalog-WhatsApp-Order-Flow](https://dhruvadasaraju.github.io/DukaanLite---Kirana-Digital-Catalog-WhatsApp-Order-Flow/).
> It runs on GitHub Pages without the server, so the shop keeps its data in your own browser (orders don't sync
> between devices there). Try **Shop**, then **Shopkeeper → Orders board** in another tab. For shared, live orders
> across devices, run it with the server as below.

## Run it

You need Node.js 20+ and MongoDB.

**1. Start MongoDB** (installed at `~/.local/mongodb` on this Mac; keep this terminal open):

```bash
npm run db
```

**2. Start the website** (in a second terminal, inside this folder):

```bash
npm install
npm start
```

Open http://localhost:5510. On first start the server fills the `mangoes` database with the sample products,
orders and settings automatically.

> Tip: open the **Shop** in one window and **Shopkeeper → Orders board** in another (or on another device on
> your Wi-Fi). Place an order and it appears on the board instantly.

### Logins

Customers and shopkeepers log in on separate pages, and both can be logged in at the same time in one browser.

| Page | Who | Demo login (mobile · password) |
|---|---|---|
| `#/login` | Customer: browse any shop, order, track orders | Sunita Sharma · `9876501234` · `sunita123` |
| `#/shop-login` | Shopkeeper: orders board, products, settings, delivery for **their own shop** | Gupta General Store · `9811111111` · `gupta123` |
| | | Sharma Kirana Mart · `9822222222` · `sharma123` |
| | | Patel Provision Store · `9833333333` · `patel123` |

New customers can create an account, and new shopkeepers can **register a shop** (it appears in the shop list right away).
Passwords are stored as salted scrypt hashes; logins use random session tokens that expire after 30 days.
The demo logins are shown on the login pages for testing. Remove them (`DL.seedShops` / `DL.demoCustomers` in `public/js/data.js`) before real use.

### Using MongoDB Atlas (cloud) instead

Copy `.env.example` to `.env`, set `MONGODB_URI` to your Atlas connection string and keep `DB_NAME=mangoes`.
Then run `npm run seed` once and `npm start`.

### Database: `mangoes`

| Collection | What it holds |
|---|---|
| `shops` | One document per shop (`_id` = `gupta`, `sharma`, …): name, area, WhatsApp number, hours, minimum order, delivery staff, owner |
| `products` | Catalogue: shop, name, pack size, price, category, stock, search words, photo |
| `orders` | Every order: shop, customer account, address, items (priced by the server), total, status, rider, timeline, packing checklist (`_id` = order number) |
| `users` | Customer and shopkeeper accounts: name, mobile, password hash + salt, shop (for shopkeepers) |
| `sessions` | Logged-in sessions (only a SHA-256 of each token is stored; MongoDB deletes expired ones) |
| `counters` | `orderId`: the last order number used |

Useful commands: `npm run seed` (fill an empty database), `npm run seed:reset` (wipe and refill with sample data).
**Shopkeeper → Settings → Reset demo data** does the same from the website.

### API

| Method & path | Does |
|---|---|
| `POST /api/auth/signup` · `login` · `logout` | Customer or shopkeeper account (`role`), returns a session token |
| `GET /api/shops` | All shops with hours, minimum order and product count |
| `GET /api/state?shop=ID` | That shop's products, settings and staff, plus the orders you may see (your own as a customer, your shop's as a shopkeeper) |
| `POST /api/orders` | **Customer.** Place an order at a shop. The server checks stock and minimum order and re-prices every line |
| `PATCH /api/orders/:id` | **Shopkeeper, own shop.** Change status (one step at a time), rider, or packing checklist |
| `PUT /api/products/:id` · `PATCH` · `DELETE` | **Shopkeeper, own shop.** Add/edit, change price or stock, delete a product |
| `PUT /api/settings` | **Shopkeeper, own shop.** Shop settings and delivery staff |
| `GET /api/events` | Live updates (Server-Sent Events) |

The browser sends `X-Customer-Token` / `X-Shop-Token` headers. Each phone keeps only its login tokens, one cart per shop
and the last shop chosen. If the site is opened without the server (e.g. GitHub Pages), `public/js/local-api.js` answers
the same API in the browser with the same rules (`public/js/core.js`), keeping data in localStorage.

## Pages

| Route | Who | What it does |
|---|---|---|
| `#/` | Everyone | Landing page: animated hero with a self-playing shop demo, personas, how it works, features |
| `#/shops` | Everyone | Choose a shop: hours, open/closed, product count, minimum order. `#/shop?s=sharma` opens a shop directly |
| `#/login` · `#/shop-login` | Customer · Shopkeeper | Separate log in / create account pages (shopkeepers register a new shop) |
| `#/shop` | Sunita (customer) | Search (Hindi words too, like *doodh*, *chai*), category sidebar, sort, product grid, cart fixed on the right (bottom bar on phones) |
| `#/cart` | Customer | Two-column cart & checkout: quantity steppers, minimum-order check, price formula, delivery form with errors in plain words, **Order on WhatsApp** |
| `#/track/:id`, `#/my-orders` | Customer (logged in) | Order status timeline (New → Packed → Out for delivery → Delivered) |
| `#/orders` | Mr. Gupta (shopkeeper, logged in) | Kanban board with one column per status, assign a rider, move orders forward/back, live stats |
| `#/products` | Shopkeeper | Add / edit / delete products, inline price edit, in-stock toggle |
| `#/settings` | Shopkeeper | Shop name, **WhatsApp number**, hours, minimum order, delivery staff, share link, reset demo data |
| `#/delivery` | Raju (delivery) | Only assigned orders, big packing checklist, call / directions, Start delivery → Mark delivered |

## Make it yours

1. Go to **Shopkeeper → Settings** and set the shop's real WhatsApp number (with country code, like `919876543210`).
   The demo number is a placeholder.
2. Edit products in **Shopkeeper → Products**. Each product can have a real photo: click **Upload photo** and it is resized
   in the browser and saved with the product. Seed photos live in `img/products/` (credits in [CREDITS.md](CREDITS.md)).
3. The theme is white, black and green. Change the tokens at the top of `css/style.css`.

## Animations (GSAP)

- Hero headline line reveals, counters, floating groceries, mouse-parallax 3D mockup, magnetic CTA
- Looping in-mockup demo: cursor adds items, cart total counts up to ₹412, WhatsApp bubble pops in
- Product marquee that speeds up and reverses with scroll direction (ScrollTrigger velocity)
- Scroll-scrubbed "how it works" progress line, batched feature reveals
- **Flip** for category/search filtering, the sliding category pill, and cards moving between board columns
- Add-to-cart "fly to cart" arc with the product photo, badge bounce, animated totals, confetti on order placed / delivered
- Respects `prefers-reduced-motion`

## Scope (from the deck)

In: 3 demo roles, multiple shops, customer and shopkeeper logins, catalog, search, cart, WhatsApp handoff, order tracking, delivery checklist, MongoDB storage with live sync across devices.
Out: online payments & GST invoices, ONDC, OTP login, separate delivery-staff logins (delivery staff use their shop's login).

> **Before going live:** remove the demo logins, use HTTPS, and consider OTP verification of mobile numbers.

## Files

```
server/index.js        Express API + serves the website
server/db.js           MongoDB connection and seeding (database: mangoes)
server/auth.js         Password hashing (scrypt), session tokens, login rate limit
server/seed.js         npm run seed / seed:reset
public/index.html      App shell (nav, footer, toasts, modal)
public/css/style.css   Design tokens (white / black / green) + all styles
public/img/products/   Real product photos (see CREDITS.md)
public/js/data.js      Sample shops, logins, products and orders (used to seed MongoDB)
public/js/core.js      Shared rules (validation, order flow), used by the server and the browser
public/js/local-api.js Browser-only API for when there is no server (GitHub Pages)
public/js/store.js     Talks to the API, logins, live updates, one cart per shop
public/js/app.js       Router, views and GSAP animations
.env.example           MONGODB_URI / DB_NAME / PORT
```
