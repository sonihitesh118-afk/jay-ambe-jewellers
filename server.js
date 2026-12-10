const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ADMIN_PIN = process.env.ADMIN_PIN || '1234';
const MONGO_URI = process.env.MONGO_URI || '';
const DATA_FILE = path.join(__dirname, 'data.json');

const GOLD_API_KEY = process.env.GOLD_API_KEY || '';
const OWNER_WHATSAPP = process.env.OWNER_WHATSAPP || '';
const CALLMEBOT_API_KEY = process.env.CALLMEBOT_API_KEY || '';
const INDIA_DUTY_FACTOR = 1.06;

app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'allow' }));
app.use(express.json());

const configSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },
  baseGold24: Number,
  baseSilver: Number,
  goldSpread: Number,
  silverSpread: Number,
  goldOffset: { type: Number, default: 0 },
  silverOffset: { type: Number, default: 0 },
  autoTick: Boolean,
  tickerNotice: String,
  cityName: { type: String, default: 'AHMEDABAD & RAJKOT' }
});

const orderSchema = new mongoose.Schema({
  id: String,
  customer: String,
  phone: String,
  type: String,
  metal: String,
  grams: Number,
  rate: String,
  total: Number,
  status: String,
  time: String,
  date: String,
  createdAt: { type: Date, default: Date.now }
});

const ConfigModel = mongoose.model('Config', configSchema);
const OrderModel = mongoose.model('Order', orderSchema);

let dbConnected = false;
let lastApiGold24 = 0;
let lastApiSilver = 0;

let store = {
  config: {
    baseGold24: 88500,
    baseSilver: 98500,
    goldSpread: 350,
    silverSpread: 800,
    goldOffset: 0,
    silverOffset: 0,
    autoTick: true,
    tickerNotice: 'Welcome to JAY AMBE JEWELLERS — 100% BIS Hallmark 916 Gold & 999 Pure Bullion | Live Rates Open!',
    cityName: 'AHMEDABAD & RAJKOT'
  },
  live: {
    gold24: 88500,
    silver: 98500,
    goldOpen: 88500,
    silverOpen: 98500,
    goldHigh: 88500,
    goldLow: 88500,
    silverHigh: 98500,
    silverLow: 98500,
    spot: {
      goldUsd: 2910.00,
      silverUsd: 32.50,
      usdInr: 86.50,
      goldUp: true,
      silverUp: true
    }
  },
  orders: []
};

async function persistConfig() {
  if (dbConnected) {
    await ConfigModel.findOneAndUpdate({ key: 'main' }, store.config, { upsert: true });
  } else {
    fs.writeFile(DATA_FILE, JSON.stringify({ config: store.config, orders: store.orders }, null, 2), () => {});
  }
}

async function fetchLiveMarketRates() {
  try {
    let xauUsd = 0;
    let xagUsd = 0;
    let usdInr = store.live.spot.usdInr || 86.5;

    const fxRes = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(8000) });
    if (fxRes.ok) {
      const fxData = await fxRes.json();
      if (fxData?.rates?.INR > 50) usdInr = Number(fxData.rates.INR.toFixed(3));
    }

    if (GOLD_API_KEY) {
      const headers = { 'x-access-token': GOLD_API_KEY, 'Content-Type': 'application/json' };
      const [gRes, sRes] = await Promise.all([
        fetch('https://www.goldapi.io/api/XAU/USD', { headers, signal: AbortSignal.timeout(8000) }),
        fetch('https://www.goldapi.io/api/XAG/USD', { headers, signal: AbortSignal.timeout(8000) })
      ]);
      const gData = await gRes.json();
      const sData = await sRes.json();
      if (gData?.price > 500) xauUsd = gData.price;
      if (sData?.price > 5) xagUsd = sData.price;
    } else {
      const [gRes, sRes] = await Promise.all([
        fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(8000) }),
        fetch('https://api.gold-api.com/price/XAG', { signal: AbortSignal.timeout(8000) })
      ]);
      const gData = await gRes.json();
      const sData = await sRes.json();
      if (gData?.price > 500) xauUsd = gData.price;
      if (sData?.price > 5) xagUsd = sData.price;
    }

    store.live.spot.usdInr = usdInr;
    let updated = false;

    if (xauUsd > 500) {
      store.live.spot.goldUp = xauUsd >= store.live.spot.goldUsd;
      store.live.spot.goldUsd = Number(xauUsd.toFixed(2));
      lastApiGold24 = Math.round(((xauUsd / 31.1034768) * 10) * usdInr * INDIA_DUTY_FACTOR);
      const finalGold = lastApiGold24 + (store.config.goldOffset || 0);
      store.config.baseGold24 = finalGold;
      store.live.gold24 = finalGold;
      store.live.goldHigh = Math.max(store.live.goldHigh, finalGold);
      store.live.goldLow = Math.min(store.live.goldLow, finalGold);
      updated = true;
    }

    if (xagUsd > 5) {
      store.live.spot.silverUp = xagUsd >= store.live.spot.silverUsd;
      store.live.spot.silverUsd = Number(xagUsd.toFixed(2));
      lastApiSilver = Math.round(((xagUsd / 31.1034768) * 1000) * usdInr * INDIA_DUTY_FACTOR);
      const finalSilver = lastApiSilver + (store.config.silverOffset || 0);
      store.config.baseSilver = finalSilver;
      store.live.silver = finalSilver;
      store.live.silverHigh = Math.max(store.live.silverHigh, finalSilver);
      store.live.silverLow = Math.min(store.live.silverLow, finalSilver);
      updated = true;
    }

    if (updated) {
      console.log(`Live Market Synced: Gold 24K = Rs.${store.live.gold24}, Silver = Rs.${store.live.silver}`);
      await persistConfig();
      io.emit('marketUpdate', store);
    }
  } catch (err) {
    console.error('Live Market Fetch skipped:', err.message);
  }
}

async function initDatabase() {
  if (MONGO_URI) {
    try {
      await mongoose.connect(MONGO_URI);
      dbConnected = true;
      console.log('MongoDB Connected Successfully');
      const savedCfg = await ConfigModel.findOne({ key: 'main' }).lean();
      if (savedCfg) {
        store.config = {
          baseGold24: savedCfg.baseGold24,
          baseSilver: savedCfg.baseSilver,
          goldSpread: savedCfg.goldSpread,
          silverSpread: savedCfg.silverSpread,
          goldOffset: savedCfg.goldOffset || 0,
          silverOffset: savedCfg.silverOffset || 0,
          autoTick: savedCfg.autoTick,
          tickerNotice: savedCfg.tickerNotice,
          cityName: savedCfg.cityName || 'AHMEDABAD & RAJKOT'
        };
      } else {
        await ConfigModel.create({ key: 'main', ...store.config });
      }
      store.orders = await OrderModel.find().sort({ createdAt: -1 }).limit(200).lean();
    } catch (err) {
      console.error('MongoDB Error, using data.json:', err.message);
    }
  }

  if (!dbConnected && fs.existsSync(DATA_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      store.config = { ...store.config, ...saved.config };
      store.orders = saved.orders || [];
    } catch (e) {}
  }

  store.live.gold24 = store.config.baseGold24;
  store.live.silver = store.config.baseSilver;
  store.live.goldOpen = store.config.baseGold24;
  store.live.silverOpen = store.config.baseSilver;
  store.live.goldHigh = store.config.baseGold24;
  store.live.goldLow = store.config.baseGold24;
  store.live.silverHigh = store.config.baseSilver;
  store.live.silverLow = store.config.baseSilver;

  await fetchLiveMarketRates();
  setInterval(fetchLiveMarketRates, 60000);
}
initDatabase();

async function sendOwnerWhatsAppAlert(order) {
  if (!OWNER_WHATSAPP || !CALLMEBOT_API_KEY) return;
  try {
    const msg = `JAY AMBE JEWELLERS - New ${order.type} Order!\nID: ${order.id}\nCustomer: ${order.customer} (${order.phone})\nMetal: ${order.metal} (${order.grams}g)\nRate: ${order.rate}\nTotal: Rs.${order.total}`;
    const url = `https://api.callmebot.com/whatsapp.php?phone=${OWNER_WHATSAPP}&text=${encodeURIComponent(msg)}&apikey=${CALLMEBOT_API_KEY}`;
    await fetch(url);
  } catch (err) {}
}

setInterval(() => {
  if (store.config.autoTick) {
    const gDelta = Math.round((Math.random() - 0.5) * 30);
    const sDelta = Math.round((Math.random() - 0.5) * 70);
    store.live.gold24 = Math.max(store.config.baseGold24 - 250, Math.min(store.config.baseGold24 + 250, store.live.gold24 + gDelta));
    store.live.silver = Math.max(store.config.baseSilver - 500, Math.min(store.config.baseSilver + 500, store.live.silver + sDelta));
  } else {
    store.live.gold24 = store.config.baseGold24;
    store.live.silver = store.config.baseSilver;
  }

  store.live.goldHigh = Math.max(store.live.goldHigh, store.live.gold24);
  store.live.goldLow = Math.min(store.live.goldLow, store.live.gold24);
  store.live.silverHigh = Math.max(store.live.silverHigh, store.live.silver);
  store.live.silverLow = Math.min(store.live.silverLow, store.live.silver);

  io.emit('marketTick', { live: store.live, config: store.config });
}, 2500);

io.on('connection', (socket) => {
  socket.emit('initData', store);

  socket.on('adminLogin', (pin, callback) => {
    callback(pin === ADMIN_PIN ? { success: true } : { success: false, message: 'Galat Admin PIN!' });
  });

  socket.on('updateConfig', async (newConfig) => {
    if (lastApiGold24 > 0 && newConfig.baseGold24) {
      newConfig.goldOffset = newConfig.baseGold24 - lastApiGold24;
    }
    if (lastApiSilver > 0 && newConfig.baseSilver) {
      newConfig.silverOffset = newConfig.baseSilver - lastApiSilver;
    }
    store.config = { ...store.config, ...newConfig };
    store.live.gold24 = store.config.baseGold24;
    store.live.silver = store.config.baseSilver;
    store.live.goldHigh = store.config.baseGold24;
    store.live.goldLow = store.config.baseGold24;
    store.live.silverHigh = store.config.baseSilver;
    store.live.silverLow = store.config.baseSilver;
    await persistConfig();
    io.emit('marketUpdate', store);
  });

  socket.on('placeOrder', async (order) => {
    const newOrder = {
      ...order,
      id: 'JA-' + Math.floor(100000 + Math.random() * 900000),
      status: 'PENDING',
      time: new Date().toLocaleTimeString('en-IN'),
      date: new Date().toLocaleDateString('en-IN')
    };
    store.orders.unshift(newOrder);
    if (store.orders.length > 200) store.orders.pop();
    if (dbConnected) {
      await OrderModel.create(newOrder);
    } else {
      fs.writeFile(DATA_FILE, JSON.stringify({ config: store.config, orders: store.orders }, null, 2), () => {});
    }
    io.emit('orderAdded', newOrder);
    sendOwnerWhatsAppAlert(newOrder);
  });

  socket.on('updateOrderStatus', async ({ orderId, status }) => {
    const order = store.orders.find(o => o.id === orderId);
    if (order) {
      order.status = status;
      if (dbConnected) {
        await OrderModel.updateOne({ id: orderId }, { status });
      } else {
        fs.writeFile(DATA_FILE, JSON.stringify({ config: store.config, orders: store.orders }, null, 2), () => {});
      }
      io.emit('orderStatusChanged', { orderId, status });
    }
  });
});

// PNG Icon Generator (192x192 & 512x512)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateAppIconPng(size) {
  const rowBytes = 1 + size * 4;
  const raw = Buffer.alloc(rowBytes * size);
  const cx = size / 2, cy = size / 2;
  const outerR = size * 0.42, innerR = size * 0.36;
  const J = ['00111','00010','00010','00010','10010','10010','01100'];
  const A = ['01110','10001','10001','11111','10001','10001','10001'];

  for (let y = 0; y < size; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = x - cx, dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      let r = 221, g = 75, b = 22, a = 255;
      if (dist <= outerR && dist >= innerR) { r = 255; g = 224; b = 138; }
      else if (dist < innerR) { r = 255; g = 255; b = 255; }

      const s = size * 0.045;
      const gy = Math.floor((y - (cy - s * 3.5)) / s);
      if (gy >= 0 && gy < 7) {
        const gxJ = Math.floor((x - (cx - s * 5.5)) / s);
        const gxA = Math.floor((x - (cx + s * 0.5)) / s);
        if ((gxJ >= 0 && gxJ < 5 && J[gy][gxJ] === '1') || (gxA >= 0 && gxA < 5 && A[gy][gxA] === '1')) {
          r = 221; g = 75; b = 22;
        }
      }
      raw[idx] = r; raw[idx + 1] = g; raw[idx + 2] = b; raw[idx + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const icon192 = generateAppIconPng(192);
const icon512 = generateAppIconPng(512);

app.get('/icon-192.png', (req, res) => res.type('image/png').send(icon192));
app.get('/icon-512.png', (req, res) => res.type('image/png').send(icon512));

app.get('/icon.svg', (req, res) => {
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="100" fill="#dd4b16"/><circle cx="256" cy="256" r="195" fill="#ffffff"/><text x="256" y="295" font-family="Georgia,serif" font-weight="900" font-size="180" text-anchor="middle" fill="#dd4b16">JA</text></svg>`);
});

app.get('/manifest.json', (req, res) => {
  res.json({
    id: '/',
    name: 'Jay Ambe Jewellers - Live Bullion',
    short_name: 'Jay Ambe',
    description: 'Live 24K, 22K, 18K Gold, Silver & Coin Rates with Instant Booking by Jay Ambe Jewellers.',
    start_url: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#ffffff',
    theme_color: '#dd4b16',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
    ]
  });
});

app.get('/sw.js', (req, res) => {
  res.type('application/javascript').send(`
    self.addEventListener('install', () => self.skipWaiting());
    self.addEventListener('activate', () => self.clients.claim());
    self.addEventListener('fetch', (e) => {
      if (e.request.method !== 'GET') return;
      e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
    });
  `);
});

server.listen(PORT, () => {
  console.log(`Jay Ambe Jewellers Server running at http://localhost:${PORT}`);
});
