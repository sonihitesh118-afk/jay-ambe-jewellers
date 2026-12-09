const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ADMIN_PIN = process.env.ADMIN_PIN || '1234';
const MONGO_URI = process.env.MONGO_URI || '';
const DATA_FILE = path.join(__dirname, 'data.json');

const OWNER_WHATSAPP = process.env.OWNER_WHATSAPP || '';
const CALLMEBOT_API_KEY = process.env.CALLMEBOT_API_KEY || '';

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

const configSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },
  baseGold24: Number,
  baseSilver: Number,
  goldSpread: Number,
  silverSpread: Number,
  autoTick: Boolean,
  tickerNotice: String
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

let store = {
  config: {
    baseGold24: 88500,
    baseSilver: 98500,
    goldSpread: 350,
    silverSpread: 800,
    autoTick: true,
    tickerNotice: 'Welcome to JAY AMBE JEWELLERS — 100% BIS Hallmark 916 Gold & 999 Fine Bullion | Instant Booking Open!'
  },
  live: {
    gold24: 88500,
    silver: 98500,
    goldOpen: 88500,
    silverOpen: 98500,
    goldHigh: 88500,
    goldLow: 88500,
    silverHigh: 98500,
    silverLow: 98500
  },
  orders: []
};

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
          autoTick: savedCfg.autoTick,
          tickerNotice: savedCfg.tickerNotice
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
}
initDatabase();

async function persistConfig() {
  if (dbConnected) {
    await ConfigModel.findOneAndUpdate({ key: 'main' }, store.config, { upsert: true });
  } else {
    fs.writeFile(DATA_FILE, JSON.stringify({ config: store.config, orders: store.orders }, null, 2), () => {});
  }
}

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
    const gDelta = Math.round((Math.random() - 0.49) * 60);
    const sDelta = Math.round((Math.random() - 0.49) * 130);
    store.live.gold24 = Math.max(store.config.baseGold24 - 1200, Math.min(store.config.baseGold24 + 1200, store.live.gold24 + gDelta));
    store.live.silver = Math.max(store.config.baseSilver - 2500, Math.min(store.config.baseSilver + 2500, store.live.silver + sDelta));
  } else {
    store.live.gold24 = store.config.baseGold24;
    store.live.silver = store.config.baseSilver;
  }

  store.live.goldHigh = Math.max(store.live.goldHigh, store.live.gold24);
  store.live.goldLow = Math.min(store.live.goldLow, store.live.gold24);
  store.live.silverHigh = Math.max(store.live.silverHigh, store.live.silver);
  store.live.silverLow = Math.min(store.live.silverLow, store.live.silver);

  io.emit('marketTick', { live: store.live, config: store.config });
}, 2000);

io.on('connection', (socket) => {
  socket.emit('initData', store);

  socket.on('adminLogin', (pin, callback) => {
    callback(pin === ADMIN_PIN ? { success: true } : { success: false, message: 'Galat Admin PIN!' });
  });

  socket.on('updateConfig', async (newConfig) => {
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

server.listen(PORT, () => {
  console.log(`Jay Ambe Jewellers Server running at http://localhost:${PORT}`);
});