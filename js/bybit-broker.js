/**
 * @fileoverview Bybit V5 Testnet / Demo Linear Perpetuals Broker Connector
 * Supports BOTH LONG & SHORT leveraged perpetuals (category: "linear")
 * on https://api-testnet.bybit.com (or https://api-demo.bybit.com).
 * Uses Web Crypto API (globalThis.crypto.subtle) so it works in both Browser and Node.js 22.
 */

const BYBIT_STORAGE_KEY = 'SWARM_BYBIT_TEST_V1';

const DEFAULT_QTY_STEPS = {
  BTCUSDT: { step: 0.001, min: 0.001, decimals: 3 },
  ETHUSDT: { step: 0.01, min: 0.01, decimals: 2 },
  SOLUSDT: { step: 0.1, min: 0.1, decimals: 1 },
  BNBUSDT: { step: 0.01, min: 0.01, decimals: 2 },
  XRPUSDT: { step: 1, min: 1, decimals: 0 },
  DOGEUSDT: { step: 1, min: 1, decimals: 0 },
  ADAUSDT: { step: 1, min: 1, decimals: 0 },
  AVAXUSDT: { step: 0.1, min: 0.1, decimals: 1 }
};

export class BybitTestBroker {
  constructor() {
    this.config = {
      enabled: false,
      env: 'TESTNET', // 'TESTNET' | 'DEMO'
      apiKey: '',
      apiSecret: ''
    };
    this.account = null;
    this.positions = [];
    this.qtyFilters = { ...DEFAULT_QTY_STEPS };
    this.loadConfig();
  }

  getBaseUrl(overrideEnv = null) {
    const env = overrideEnv || this.config.env || 'TESTNET';
    return env === 'DEMO' ? 'https://api-demo.bybit.com' : 'https://api-testnet.bybit.com';
  }

  loadConfig() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(BYBIT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this.config.enabled = Boolean(parsed.enabled);
        this.config.env = parsed.env === 'DEMO' ? 'DEMO' : 'TESTNET';
        this.config.apiKey = String(parsed.apiKey || '').trim();
        this.config.apiSecret = String(parsed.apiSecret || '').trim();
      }
    } catch {
      // Ignore malformed storage
    }
  }

  saveConfig({ enabled, env, apiKey, apiSecret }) {
    this.config.enabled = Boolean(enabled);
    this.config.env = env === 'DEMO' ? 'DEMO' : 'TESTNET';
    this.config.apiKey = String(apiKey || '').trim();
    this.config.apiSecret = String(apiSecret || '').trim();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(BYBIT_STORAGE_KEY, JSON.stringify(this.config));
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

  isPairTradable() {
    return true; // All 8 USDT linear perps are supported on Bybit V5
  }

  async _sign(payloadStr, secret) {
    const enc = new TextEncoder();
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(payloadStr));
    return Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async _request(method, path, paramsOrBody = null, overrideCreds = null) {
    const creds = overrideCreds || this.config;
    const apiKey = String(creds.apiKey || '').trim();
    const apiSecret = String(creds.apiSecret || '').trim();
    const baseUrl = this.getBaseUrl(creds.env);
    const timestamp = String(Date.now());
    const recvWindow = '5000';

    let url = `${baseUrl}${path}`;
    let signPayload = '';
    let bodyStr = undefined;

    if (method === 'GET') {
      const qs = paramsOrBody ? new URLSearchParams(paramsOrBody).toString() : '';
      if (qs) url += `?${qs}`;
      signPayload = `${timestamp}${apiKey}${recvWindow}${qs}`;
    } else {
      bodyStr = JSON.stringify(paramsOrBody || {});
      signPayload = `${timestamp}${apiKey}${recvWindow}${bodyStr}`;
    }

    const signature = await this._sign(signPayload, apiSecret);
    const headers = {
      'X-BAPI-API-KEY': apiKey,
      'X-BAPI-TIMESTAMP': timestamp,
      'X-BAPI-RECV-WINDOW': recvWindow,
      'X-BAPI-SIGN': signature,
      'Content-Type': 'application/json'
    };

    const res = await fetch(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : bodyStr
    });

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { retMsg: text };
    }

    if (!res.ok) {
      throw new Error(data?.retMsg || `HTTP ${res.status} (Check Bybit region/CORS or API keys)`);
    }
    if (data && typeof data.retCode === 'number' && data.retCode !== 0) {
      throw new Error(`Bybit [${data.retCode}]: ${data.retMsg || 'API Error'}`);
    }
    return data?.result || data;
  }

  async _ensureQtyFilter(symbol) {
    if (this.qtyFilters[symbol]) return this.qtyFilters[symbol];
    try {
      const res = await fetch(`${this.getBaseUrl()}/v5/market/instruments-info?category=linear&symbol=${symbol}`);
      const json = await res.json();
      const lot = json?.result?.list?.[0]?.lotSizeFilter;
      if (lot) {
        const step = Number(lot.qtyStep || 0.001);
        const min = Number(lot.minOrderQty || step);
        const decimals = (String(step).split('.')[1] || '').length;
        this.qtyFilters[symbol] = { step, min, decimals };
        return this.qtyFilters[symbol];
      }
    } catch {
      // Fallback to default
    }
    return { step: 0.001, min: 0.001, decimals: 3 };
  }

  _formatQty(rawQty, filter) {
    const stepped = Math.floor(rawQty / filter.step) * filter.step;
    const clamped = Math.max(filter.min, stepped);
    return clamped.toFixed(filter.decimals);
  }

  async testConnection(overrideCreds = null) {
    const creds = overrideCreds || this.config;
    if (!creds.apiKey || !creds.apiSecret) {
      throw new Error('Both Bybit API Key and API Secret are required.');
    }
    const result = await this._request(
      'GET',
      '/v5/account/wallet-balance',
      { accountType: 'UNIFIED' },
      creds
    );
    const acct = result?.list?.[0] || {};
    const usdtCoin = (acct.coin || []).find((c) => c.coin === 'USDT') || {};
    const equity = Number(acct.totalEquity || usdtCoin.equity || 0);
    const available = Number(acct.totalAvailableBalance || usdtCoin.availableToWithdraw || usdtCoin.walletBalance || equity);
    this.account = { equity, available, accountType: acct.accountType || 'UNIFIED' };
    return {
      env: creds.env || this.config.env,
      accountType: acct.accountType || 'UNIFIED',
      equity,
      buyingPower: available
    };
  }

  async syncAccountAndPositions() {
    if (!this.isEnabled()) return null;
    const [walletRes, posRes, pnlRes] = await Promise.all([
      this._request('GET', '/v5/account/wallet-balance', { accountType: 'UNIFIED' }),
      this._request('GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' }),
      this._request('GET', '/v5/position/closed-pnl', { category: 'linear', limit: '50' }).catch(() => ({ list: [] }))
    ]);

    const acct = walletRes?.list?.[0] || {};
    const usdtCoin = (acct.coin || []).find((c) => c.coin === 'USDT') || {};
    const equity = Number(acct.totalEquity || usdtCoin.equity || 0);
    const available = Number(acct.totalAvailableBalance || usdtCoin.walletBalance || equity);
    this.account = { equity, available };

    const openList = (posRes?.list || []).filter((p) => Number(p.size) > 0);
    this.positions = openList;

    return {
      account: {
        equity,
        cash: available,
        buyingPower: available,
        status: 'ACTIVE'
      },
      positions: openList.map((p) => ({
        symbol: p.symbol,
        side: p.side === 'Buy' ? 'LONG' : 'SHORT',
        qty: Number(p.size || 0),
        avg_entry_price: Number(p.avgPrice || 0),
        current_price: Number(p.markPrice || p.avgPrice || 0),
        market_value: Number(p.positionValue || 0),
        unrealized_pl: Number(p.unrealisedPnl || 0),
        leverage: Number(p.leverage || 5),
        tpPrice: Number(p.takeProfit || 0) || null,
        slPrice: Number(p.stopLoss || 0) || null
      })),
      closedPnlRecords: pnlRes?.list || []
    };
  }

  async setLeverage(symbol, leverage) {
    const levStr = String(Math.max(1, Math.round(Number(leverage) || 5)));
    try {
      await this._request('POST', '/v5/position/set-leverage', {
        category: 'linear',
        symbol,
        buyLeverage: levStr,
        sellLeverage: levStr
      });
    } catch (err) {
      // Ignore "leverage not modified" (110043)
      if (!String(err.message).includes('110043')) {
        throw err;
      }
    }
  }

  async _getBybitTickerPrices(symbol, fallbackPrice) {
    const fb = Number(fallbackPrice || 0);
    try {
      const res = await fetch(`${this.getBaseUrl()}/v5/market/tickers?category=linear&symbol=${symbol}`);
      const json = await res.json();
      const t = json?.result?.list?.[0];
      const lastPrice = Number(t?.lastPrice || 0) || fb;
      const bid1Price = Number(t?.bid1Price || 0) || lastPrice;
      const ask1Price = Number(t?.ask1Price || 0) || lastPrice;
      if (lastPrice > 0) return { lastPrice, bid1Price, ask1Price };
    } catch {
      // Fallback to provided price
    }
    return { lastPrice: fb, bid1Price: fb, ask1Price: fb };
  }

  async cancelStaleOrders(maxAgeMs = 12 * 60 * 1000) {
    if (!this.isEnabled()) return { activePendingSymbols: new Set(), canceledCount: 0 };
    const activePendingSymbols = new Set();
    let canceledCount = 0;
    try {
      const res = await this._request('GET', '/v5/order/realtime', { category: 'linear', settleCoin: 'USDT' });
      const orders = res?.list || [];
      const now = Date.now();
      for (const ord of orders) {
        if (ord.reduceOnly) continue; // Never cancel TP/SL or reduce-only orders
        const createdMs = Number(ord.createdTime || 0);
        if (createdMs > 0 && now - createdMs >= maxAgeMs) {
          try {
            await this._request('POST', '/v5/order/cancel', {
              category: 'linear',
              symbol: ord.symbol,
              orderId: ord.orderId
            });
            canceledCount++;
          } catch {
            // Order may have just filled
          }
        } else if (ord.symbol) {
          activePendingSymbols.add(ord.symbol);
        }
      }
    } catch {
      // Non-fatal; continue worker run
    }
    return { activePendingSymbols, canceledCount };
  }

  async submitOrder({ symbol, side, notionalUsd, currentPrice, leverage = 5, tpPrice = null, slPrice = null, clientOrderId, useMaker = false }) {
    if (!this.isEnabled()) {
      throw new Error('Bybit Testnet is not enabled.');
    }
    if (!currentPrice || currentPrice <= 0) {
      throw new Error(`Invalid market price for ${symbol}`);
    }

    await this.setLeverage(symbol, leverage);
    const [filter, book] = await Promise.all([
      this._ensureQtyFilter(symbol),
      this._getBybitTickerPrices(symbol, currentPrice)
    ]);
    const bybitPrice = book.lastPrice;
    const priceDecimals = bybitPrice >= 1000 ? 2 : bybitPrice >= 10 ? 3 : bybitPrice >= 1 ? 4 : 5;
    const entryAnchor = useMaker
      ? (side === 'SHORT' ? book.ask1Price : book.bid1Price)
      : bybitPrice;
    const qtyStr = this._formatQty(Number(notionalUsd) / entryAnchor, filter);

    const refPrice = Number(currentPrice);
    const tpPct = tpPrice && refPrice > 0 ? Math.max(0.002, Math.abs(Number(tpPrice) - refPrice) / refPrice) : 0.008;
    const slPct = slPrice && refPrice > 0 ? Math.max(0.002, Math.abs(Number(slPrice) - refPrice) / refPrice) : 0.0045;

    const adjTp = side === 'SHORT'
      ? (entryAnchor * (1 - tpPct)).toFixed(priceDecimals)
      : (entryAnchor * (1 + tpPct)).toFixed(priceDecimals);
    const adjSl = side === 'SHORT'
      ? (entryAnchor * (1 + slPct)).toFixed(priceDecimals)
      : (entryAnchor * (1 - slPct)).toFixed(priceDecimals);

    const basePayload = {
      category: 'linear',
      symbol,
      side: side === 'SHORT' ? 'Sell' : 'Buy',
      qty: qtyStr,
      takeProfit: adjTp,
      stopLoss: adjSl,
      tpslMode: 'Full',
      orderLinkId: String(clientOrderId || `byb_${Date.now()}`).slice(0, 36)
    };

    if (useMaker) {
      const limitPayload = {
        ...basePayload,
        orderType: 'Limit',
        price: entryAnchor.toFixed(priceDecimals),
        timeInForce: 'PostOnly'
      };
      try {
        const res = await this._request('POST', '/v5/order/create', limitPayload);
        return {
          ok: true,
          orderId: res.orderId,
          symbol,
          side,
          orderType: 'Limit(PostOnly)',
          qty: Number(qtyStr),
          notional: Number(notionalUsd),
          filledAvgPrice: entryAnchor,
          status: 'Submitted_Maker'
        };
      } catch (err) {
        // Fallback to Market if PostOnly crosses spread or is rejected
        console.warn(`[Bybit] PostOnly Limit failed for ${symbol} (${err.message}), falling back to Market.`);
      }
    }

    const marketPayload = {
      ...basePayload,
      orderType: 'Market',
      orderLinkId: String(`${clientOrderId || `byb_${Date.now()}`}_m`).slice(0, 36)
    };
    const res = await this._request('POST', '/v5/order/create', marketPayload);
    return {
      ok: true,
      orderId: res.orderId,
      symbol,
      side,
      orderType: 'Market',
      qty: Number(qtyStr),
      notional: Number(notionalUsd),
      filledAvgPrice: bybitPrice,
      status: 'Submitted'
    };
  }

  async closePosition({ symbol, side, qty }) {
    if (!this.isEnabled()) {
      throw new Error('Bybit Testnet is not enabled.');
    }
    const closeSide = side === 'SHORT' ? 'Buy' : 'Sell';
    const payload = {
      category: 'linear',
      symbol,
      side: closeSide,
      orderType: 'Market',
      qty: qty && Number(qty) > 0 ? String(qty) : '0',
      reduceOnly: true
    };
    const res = await this._request('POST', '/v5/order/create', payload);
    return {
      ok: true,
      symbol,
      orderId: res.orderId || null
    };
  }

  async setTradingStop({ symbol, stopLoss = null, takeProfit = null }) {
    if (!this.isEnabled()) {
      throw new Error('Bybit Testnet is not enabled.');
    }
    const payload = {
      category: 'linear',
      symbol,
      positionIdx: 0,
      tpslMode: 'Full'
    };
    if (stopLoss && Number(stopLoss) > 0) payload.stopLoss = String(stopLoss);
    if (takeProfit && Number(takeProfit) > 0) payload.takeProfit = String(takeProfit);
    try {
      await this._request('POST', '/v5/position/trading-stop', payload);
      return { ok: true, symbol, stopLoss: payload.stopLoss, takeProfit: payload.takeProfit };
    } catch (err) {
      // 34040 = "not modified" (stopLoss already set to this price)
      if (String(err.message).includes('34040')) {
        return { ok: true, unchanged: true, symbol };
      }
      throw err;
    }
  }
}
