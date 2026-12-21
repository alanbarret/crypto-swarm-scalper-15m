/**
 * @fileoverview MetaApi Cloud MT5 Demo Connector for XAUUSD 5M Forex Scalping
 * Connects to any MT5 Demo broker (Exness, IC Markets, XM, Vantage, MetaQuotes, etc.)
 * via official MetaApi Cloud REST API using Auth Token + Account ID.
 */

const MT5_STORAGE_KEY = 'SWARM_MT5_METAAPI_V1';

const VALID_REGIONS = ['new-york', 'london', 'singapore', 'vint-hill'];

export class Mt5MetaApiBroker {
  constructor() {
    this.config = {
      enabled: false,
      token: '',
      accountId: '',
      region: 'new-york',
      symbol: 'XAUUSD'
    };
    this.account = null;
    this.positions = [];
    this.loadConfig();
  }

  loadConfig() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(MT5_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this.config.enabled = Boolean(parsed.enabled);
        this.config.token = String(parsed.token || '').trim();
        this.config.accountId = String(parsed.accountId || '').trim();
        this.config.region = VALID_REGIONS.includes(parsed.region) ? parsed.region : 'new-york';
        this.config.symbol = String(parsed.symbol || 'XAUUSD').trim() || 'XAUUSD';
      }
    } catch {
      // Ignore malformed storage
    }
  }

  saveConfig({ enabled, token, accountId, region, symbol }) {
    this.config.enabled = Boolean(enabled);
    this.config.token = String(token || '').trim();
    this.config.accountId = String(accountId || '').trim();
    this.config.region = VALID_REGIONS.includes(region) ? region : 'new-york';
    this.config.symbol = String(symbol || 'XAUUSD').trim() || 'XAUUSD';
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(MT5_STORAGE_KEY, JSON.stringify(this.config));
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  isConfigured() {
    return Boolean(this.config.token && this.config.accountId);
  }

  isEnabled() {
    return Boolean(this.config.enabled && this.isConfigured());
  }

  _clientBaseUrl(overrideCfg = null) {
    const cfg = overrideCfg || this.config;
    const region = VALID_REGIONS.includes(cfg.region) ? cfg.region : 'new-york';
    return `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(cfg.accountId)}`;
  }

  _marketDataBaseUrl(overrideCfg = null) {
    const cfg = overrideCfg || this.config;
    const region = VALID_REGIONS.includes(cfg.region) ? cfg.region : 'new-york';
    return `https://mt-market-data-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(cfg.accountId)}`;
  }

  async _request(baseUrl, method, path, body = null, overrideCfg = null) {
    const cfg = overrideCfg || this.config;
    if (!cfg.token || !cfg.accountId) {
      throw new Error('MetaApi Auth Token and MT5 Account ID are required.');
    }

    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'auth-token': cfg.token,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: body ? JSON.stringify(body) : undefined
    });

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: text };
    }

    if (!res.ok) {
      const msg = data?.message || data?.error || `HTTP ${res.status} from MetaApi`;
      throw new Error(msg);
    }
    return data;
  }

  async testConnection(overrideCfg = null) {
    const cfg = overrideCfg || this.config;
    const info = await this._request(this._clientBaseUrl(cfg), 'GET', '/account-information', null, cfg);
    this.account = {
      balance: Number(info.balance || 0),
      equity: Number(info.equity || info.balance || 0),
      freeMargin: Number(info.freeMargin || info.equity || 0),
      margin: Number(info.margin || 0),
      leverage: Number(info.leverage || 100),
      currency: info.currency || 'USD',
      broker: info.broker || info.server || 'MT5 Demo',
      login: info.login || ''
    };
    return this.account;
  }

  async syncAccountAndPositions() {
    if (!this.isEnabled()) return null;
    const base = this._clientBaseUrl();
    const now = new Date();
    const start = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

    const [info, positions, deals] = await Promise.all([
      this._request(base, 'GET', '/account-information'),
      this._request(base, 'GET', '/positions'),
      this._request(
        base,
        'GET',
        `/history-deals/time/${encodeURIComponent(start.toISOString())}/${encodeURIComponent(now.toISOString())}`
      ).catch(() => [])
    ]);

    const account = {
      balance: Number(info.balance || 0),
      equity: Number(info.equity || info.balance || 0),
      freeMargin: Number(info.freeMargin || info.equity || 0),
      margin: Number(info.margin || 0),
      leverage: Number(info.leverage || 100),
      currency: info.currency || 'USD',
      broker: info.broker || info.server || 'MT5 Demo',
      login: info.login || ''
    };
    this.account = account;

    const targetSym = this.config.symbol.toUpperCase();
    const openPositions = (Array.isArray(positions) ? positions : [])
      .filter((p) => {
        const s = String(p.symbol || '').toUpperCase();
        return s === targetSym || s.includes('XAU') || s.includes('GOLD');
      })
      .map((p) => ({
        id: String(p.id),
        symbol: p.symbol || this.config.symbol,
        side: p.type === 'POSITION_TYPE_SELL' ? 'SELL' : 'BUY',
        lots: Number(p.volume || 0),
        entryPrice: Number(p.openPrice || 0),
        currentPrice: Number(p.currentPrice || p.openPrice || 0),
        slPrice: Number(p.stopLoss || 0) || null,
        tpPrice: Number(p.takeProfit || 0) || null,
        profit: Number(p.profit || 0) + Number(p.swap || 0) + Number(p.commission || 0),
        openTime: p.time ? new Date(p.time).getTime() : Date.now(),
        source: 'MT5_DEMO'
      }));
    this.positions = openPositions;

    const closedDeals = (Array.isArray(deals) ? deals : [])
      .filter((d) => {
        const s = String(d.symbol || '').toUpperCase();
        const isGold = s === targetSym || s.includes('XAU') || s.includes('GOLD');
        return isGold && (d.entryType === 'DEAL_ENTRY_OUT' || d.entryType === 'DEAL_ENTRY_INOUT');
      })
      .map((d) => ({
        id: String(d.id || d.orderId || Date.now()),
        symbol: d.symbol || this.config.symbol,
        // Closing a BUY position produces a SELL deal and vice versa
        side: d.type === 'DEAL_TYPE_BUY' ? 'SELL' : 'BUY',
        lots: Number(d.volume || 0),
        exitPrice: Number(d.price || 0),
        pnl: Number(d.profit || 0) + Number(d.swap || 0) + Number(d.commission || 0),
        closedAt: d.time ? new Date(d.time).getTime() : Date.now(),
        reason: d.reason || 'MT5_DEAL'
      }))
      .sort((a, b) => b.closedAt - a.closedAt);

    return { account, positions: openPositions, closedDeals };
  }

  async fetchLiveQuote() {
    if (!this.isEnabled()) return null;
    const sym = encodeURIComponent(this.config.symbol);
    const q = await this._request(this._clientBaseUrl(), 'GET', `/symbols/${sym}/current-price`);
    const bid = Number(q.bid || 0);
    const ask = Number(q.ask || 0);
    return {
      symbol: this.config.symbol,
      bid,
      ask,
      mid: bid && ask ? (bid + ask) / 2 : bid || ask,
      spreadPips: bid && ask ? Number(((ask - bid) / 0.1).toFixed(1)) : 0,
      time: q.time ? new Date(q.time).getTime() : Date.now()
    };
  }

  async fetch5mCandles(limit = 120) {
    if (!this.isEnabled()) return null;
    const sym = encodeURIComponent(this.config.symbol);
    const raw = await this._request(
      this._marketDataBaseUrl(),
      'GET',
      `/historical-market-data/symbols/${sym}/timeframes/5m/candles?limit=${limit}`
    );
    if (!Array.isArray(raw) || raw.length < 20) return null;
    return raw.map((c, idx) => ({
      time: new Date(c.time).getTime(),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.tickVolume || c.volume || 100),
      isClosed: idx < raw.length - 1
    }));
  }

  async submitMarketOrder({ side, lots, slPrice = null, tpPrice = null, comment = 'SWARM_5M' }) {
    if (!this.isEnabled()) {
      throw new Error('MT5 Demo (MetaApi) is not connected.');
    }
    const cleanLots = Number(Math.max(0.01, Math.round(Number(lots) * 100) / 100).toFixed(2));
    const payload = {
      actionType: side === 'SELL' ? 'ORDER_TYPE_SELL' : 'ORDER_TYPE_BUY',
      symbol: this.config.symbol,
      volume: cleanLots,
      comment: String(comment).slice(0, 26)
    };
    if (slPrice && Number(slPrice) > 0) payload.stopLoss = Number(Number(slPrice).toFixed(2));
    if (tpPrice && Number(tpPrice) > 0) payload.takeProfit = Number(Number(tpPrice).toFixed(2));

    const res = await this._request(this._clientBaseUrl(), 'POST', '/trade', payload);
    if (res?.stringCode && !res.stringCode.includes('DONE') && !res.stringCode.includes('PLACED')) {
      throw new Error(`MT5 [${res.stringCode}]: ${res.message || 'Order rejected'}`);
    }
    return {
      ok: true,
      orderId: res?.orderId || res?.positionId || `mt5_${Date.now()}`,
      positionId: res?.positionId || res?.orderId,
      lots: cleanLots,
      side,
      symbol: this.config.symbol
    };
  }

  async closePosition(positionId) {
    if (!this.isEnabled()) {
      throw new Error('MT5 Demo (MetaApi) is not connected.');
    }
    const res = await this._request(this._clientBaseUrl(), 'POST', '/trade', {
      actionType: 'POSITION_CLOSE_ID',
      positionId: String(positionId)
    });
    if (res?.stringCode && !res.stringCode.includes('DONE')) {
      throw new Error(`MT5 Close [${res.stringCode}]: ${res.message || 'Close rejected'}`);
    }
    return { ok: true, positionId };
  }
}
