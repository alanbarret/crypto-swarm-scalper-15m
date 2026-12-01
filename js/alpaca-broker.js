/**
 * @fileoverview Alpaca Markets Paper Trading Broker Connector
 * Connects directly from the browser to https://paper-api.alpaca.markets/v2
 * (CORS-enabled by Alpaca) using APCA-API-KEY-ID & APCA-API-SECRET-KEY.
 * Docs: https://docs.alpaca.markets/us/docs/getting-started
 */

const ALPACA_STORAGE_KEY = 'SWARM_ALPACA_PAPER_V1';
const ALPACA_PAPER_BASE_URL = 'https://paper-api.alpaca.markets';

const BINANCE_TO_ALPACA_MAP = {
  BTCUSDT: 'BTC/USD',
  ETHUSDT: 'ETH/USD',
  SOLUSDT: 'SOL/USD',
  BNBUSDT: 'BNB/USD',
  XRPUSDT: 'XRP/USD',
  DOGEUSDT: 'DOGE/USD',
  ADAUSDT: 'ADA/USD',
  AVAXUSDT: 'AVAX/USD'
};

const ALPACA_TO_BINANCE_MAP = Object.fromEntries(
  Object.entries(BINANCE_TO_ALPACA_MAP).flatMap(([bin, alp]) => [
    [alp, bin],
    [alp.replace('/', ''), bin]
  ])
);

export class AlpacaPaperBroker {
  constructor() {
    this.config = {
      enabled: false,
      apiKey: '',
      apiSecret: ''
    };
    this.account = null;
    this.positions = [];
    this.tradableCrypto = new Set();
    this.lastError = null;
    this.loadConfig();
  }

  loadConfig() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(ALPACA_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this.config.enabled = Boolean(parsed.enabled);
        this.config.apiKey = String(parsed.apiKey || '').trim();
        this.config.apiSecret = String(parsed.apiSecret || '').trim();
      }
    } catch {
      // Ignore malformed storage
    }
  }

  saveConfig({ enabled, apiKey, apiSecret }) {
    this.config.enabled = Boolean(enabled);
    this.config.apiKey = String(apiKey || '').trim();
    this.config.apiSecret = String(apiSecret || '').trim();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ALPACA_STORAGE_KEY, JSON.stringify(this.config));
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  isConfigured() {
    return Boolean(this.config.apiKey && this.config.apiSecret);
  }

  isEnabled() {
    return Boolean(this.config.enabled && this.isConfigured());
  }

  toAlpacaSymbol(binanceSymbol) {
    if (BINANCE_TO_ALPACA_MAP[binanceSymbol]) return BINANCE_TO_ALPACA_MAP[binanceSymbol];
    if (binanceSymbol.endsWith('USDT')) {
      return `${binanceSymbol.slice(0, -4)}/USD`;
    }
    return binanceSymbol;
  }

  toAlpacaPositionSymbol(binanceSymbol) {
    return this.toAlpacaSymbol(binanceSymbol).replace('/', '');
  }

  fromAlpacaSymbol(alpacaSymbol) {
    const clean = String(alpacaSymbol || '').toUpperCase();
    if (ALPACA_TO_BINANCE_MAP[clean]) return ALPACA_TO_BINANCE_MAP[clean];
    const noSlash = clean.replace('/', '');
    if (ALPACA_TO_BINANCE_MAP[noSlash]) return ALPACA_TO_BINANCE_MAP[noSlash];
    if (noSlash.endsWith('USD')) return `${noSlash}T`;
    return noSlash;
  }

  isPairTradable(binanceSymbol) {
    if (this.tradableCrypto.size === 0) return true;
    return this.tradableCrypto.has(this.toAlpacaSymbol(binanceSymbol));
  }

  async _request(path, options = {}, overrideCreds = null) {
    const creds = overrideCreds || this.config;
    const headers = {
      'APCA-API-KEY-ID': String(creds.apiKey || '').trim(),
      'APCA-API-SECRET-KEY': String(creds.apiSecret || '').trim(),
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    const res = await fetch(`${ALPACA_PAPER_BASE_URL}${path}`, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) }
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: text };
    }
    if (!res.ok) {
      const msg = data?.message || data?.error || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  /**
   * Verifies credentials against GET /v2/account and fetches tradable crypto assets
   */
  async testConnection(overrideCreds = null) {
    const creds = overrideCreds || this.config;
    if (!creds.apiKey || !creds.apiSecret) {
      throw new Error('Both APCA-API-KEY-ID and APCA-API-SECRET-KEY are required.');
    }

    const account = await this._request('/v2/account', { method: 'GET' }, creds);
    this.account = account;
    this.lastError = null;

    try {
      const assets = await this._request('/v2/assets?status=active&asset_class=crypto', { method: 'GET' }, creds);
      if (Array.isArray(assets)) {
        this.tradableCrypto = new Set(
          assets.filter((a) => a.tradable).map((a) => a.symbol)
        );
      }
    } catch {
      // Non-fatal if assets list fails
    }

    return {
      accountNumber: account.account_number,
      status: account.status,
      equity: Number(account.equity || 0),
      cash: Number(account.cash || 0),
      buyingPower: Number(account.buying_power || 0),
      cryptoStatus: account.crypto_status || 'ACTIVE',
      tradablePairs: Array.from(this.tradableCrypto)
    };
  }

  /**
   * Fetches live Alpaca Paper account balance and open positions
   */
  async syncAccountAndPositions() {
    if (!this.isEnabled()) return null;
    const [account, positions, closedOrders] = await Promise.all([
      this._request('/v2/account', { method: 'GET' }),
      this._request('/v2/positions', { method: 'GET' }),
      this._request('/v2/orders?status=closed&limit=50', { method: 'GET' }).catch(() => [])
    ]);
    this.account = account;
    this.positions = Array.isArray(positions) ? positions : [];
    return {
      account: {
        accountNumber: account.account_number,
        status: account.status,
        equity: Number(account.equity || 0),
        cash: Number(account.cash || 0),
        buyingPower: Number(account.buying_power || 0),
        cryptoStatus: account.crypto_status || 'ACTIVE'
      },
      positions: this.positions,
      closedOrders: Array.isArray(closedOrders) ? closedOrders : []
    };
  }

  /**
   * Submits a real market order to Alpaca Paper API (POST /v2/orders) and checks fill
   */
  async submitOrder({ symbol, side, notionalUsd, clientOrderId }) {
    if (!this.isEnabled()) {
      throw new Error('Alpaca Paper Trading is not enabled.');
    }
    if (side !== 'LONG') {
      throw new Error('Alpaca Crypto Spot is LONG-only (SHORT not supported).');
    }

    const alpacaSymbol = this.toAlpacaSymbol(symbol);
    if (!this.isPairTradable(symbol)) {
      throw new Error(`${alpacaSymbol} is not tradable on Alpaca Paper.`);
    }

    const notional = Math.max(1, Number(notionalUsd || 10));
    const payload = {
      symbol: alpacaSymbol,
      notional: notional.toFixed(2),
      side: 'buy',
      type: 'market',
      time_in_force: 'gtc',
      client_order_id: String(clientOrderId || `swarm_${Date.now()}`).slice(0, 48)
    };

    let order = await this._request('/v2/orders', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    // Briefly poll for fill price if market order hasn't settled in the first response
    for (let i = 0; i < 3 && (!order.filled_avg_price || Number(order.filled_avg_price) <= 0); i++) {
      await new Promise((r) => setTimeout(r, 350));
      try {
        order = await this._request(`/v2/orders/${encodeURIComponent(order.id)}`, { method: 'GET' });
      } catch {
        break;
      }
    }

    return {
      ok: true,
      orderId: order.id,
      symbol: alpacaSymbol,
      notional: Number(payload.notional),
      filledAvgPrice: Number(order.filled_avg_price || 0),
      filledQty: Number(order.filled_qty || 0),
      status: order.status
    };
  }

  /**
   * Closes an open position directly on Alpaca Paper API (DELETE /v2/positions/{symbol})
   */
  async closePosition({ symbol }) {
    if (!this.isEnabled()) {
      throw new Error('Alpaca Paper Trading is not enabled.');
    }
    const posSymbol = this.toAlpacaPositionSymbol(symbol);
    try {
      const closed = await this._request(`/v2/positions/${encodeURIComponent(posSymbol)}`, {
        method: 'DELETE'
      });
      return {
        ok: true,
        symbol: posSymbol,
        orderId: closed?.id || null
      };
    } catch (err) {
      if (String(err.message).includes('position does not exist') || String(err.message).includes('404')) {
        return { ok: true, alreadyClosed: true, symbol: posSymbol };
      }
      throw err;
    }
  }
}
