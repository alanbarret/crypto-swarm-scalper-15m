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

export class AlpacaPaperBroker {
  constructor() {
    this.config = {
      enabled: false,
      apiKey: '',
      apiSecret: ''
    };
    this.account = null;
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
    } catch (err) {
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
    } catch (err) {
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

  _headers() {
    return {
      'APCA-API-KEY-ID': this.config.apiKey,
      'APCA-API-SECRET-KEY': this.config.apiSecret,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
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
   * Mirrors a LONG trade entry onto Alpaca Paper Trading (POST /v2/orders).
   * Note: Alpaca Crypto Spot is LONG-only; SHORTs are skipped cleanly.
   */
  async mirrorOpen(position) {
    if (!this.isEnabled()) return { skipped: true, reason: 'Alpaca Paper disabled' };

    if (position.side !== 'LONG') {
      return {
        skipped: true,
        reason: 'Alpaca Crypto Spot is LONG-only; SHORT simulated locally'
      };
    }

    const alpacaSymbol = this.toAlpacaSymbol(position.symbol);
    if (this.tradableCrypto.size > 0 && !this.tradableCrypto.has(alpacaSymbol)) {
      return {
        skipped: true,
        reason: `${alpacaSymbol} not tradable on Alpaca Paper`
      };
    }

    const notional = Math.max(1, Number(position.notionalUsdt || position.notionalUsd || position.marginUsdt || 10));
    const payload = {
      symbol: alpacaSymbol,
      notional: notional.toFixed(2),
      side: 'buy',
      type: 'market',
      time_in_force: 'gtc',
      client_order_id: `swarm_${position.id}`.slice(0, 48)
    };

    const order = await this._request('/v2/orders', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    position.alpacaMirrored = true;
    position.alpacaOrderId = order.id;
    position.alpacaSymbol = alpacaSymbol;

    return {
      ok: true,
      orderId: order.id,
      symbol: alpacaSymbol,
      notional: payload.notional,
      status: order.status
    };
  }

  /**
   * Mirrors a trade exit onto Alpaca Paper Trading (DELETE /v2/positions/{symbol}).
   */
  async mirrorClose(trade) {
    if (!this.isEnabled()) return { skipped: true };
    if (trade.side !== 'LONG') return { skipped: true };

    const posSymbol = this.toAlpacaPositionSymbol(trade.symbol);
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
      // 404 means position was already closed or never filled on Alpaca
      if (String(err.message).includes('position does not exist') || String(err.message).includes('404')) {
        return { skipped: true, reason: 'No open Alpaca position' };
      }
      throw err;
    }
  }
}
