#!/usr/bin/env bash
# Syncs live STARTRADER MT5 Demo account balance, open positions, and closed trade history
# from the local mt5-startrader Docker container to the dedicated `mt5-state` GitHub branch
# (never pollutes `main` or triggers GitHub Pages rebuilds).
set -euo pipefail

REPO="${MT5_STATE_REPO:-alanbarret/crypto-swarm-scalper-15m}"
BRANCH="${MT5_STATE_BRANCH:-mt5-state}"
CONTAINER="${MT5_CONTAINER:-mt5-startrader}"
TOKEN="${GH_TOKEN:-}"

if [ -z "$TOKEN" ]; then
  # Reuse existing GitHub PAT from user's crontab if GH_TOKEN env var is not explicitly set
  TOKEN=$(crontab -l 2>/dev/null | grep -oE 'ghp_[A-Za-z0-9_]+' | head -n 1 || true)
fi

if [ -z "$TOKEN" ]; then
  echo "ERROR: GH_TOKEN not set and no ghp_ token found in crontab." >&2
  exit 1
fi

PY_CODE='
import json, datetime, MetaTrader5 as m
if not m.initialize():
    raise SystemExit("MT5 initialize failed")
a = m.account_info()
t = m.terminal_info()
if not a:
    raise SystemExit("No MT5 account_info")

login_str = str(a.login)
masked = "***" + login_str[-4:] if len(login_str) > 4 else login_str

positions = []
for p in (m.positions_get() or []):
    positions.append({
        "ticket": int(p.ticket),
        "symbol": p.symbol,
        "side": "BUY" if p.type == 0 else "SELL",
        "volume": round(float(p.volume), 2),
        "openPrice": round(float(p.price_open), 2),
        "currentPrice": round(float(p.price_current), 2),
        "sl": round(float(p.sl), 2),
        "tp": round(float(p.tp), 2),
        "profit": round(float(p.profit), 2),
        "swap": round(float(p.swap), 2),
        "magic": int(p.magic),
        "comment": str(p.comment or ""),
        "openTime": datetime.datetime.utcfromtimestamp(int(p.time)).strftime("%Y-%m-%dT%H:%M:%SZ")
    })

now_utc = datetime.datetime.utcnow() + datetime.timedelta(days=1)
start_utc = now_utc - datetime.timedelta(days=31)
deals = m.history_deals_get(start_utc, now_utc) or []

entry_by_pos = {}
for d in deals:
    if d.entry == 0 and d.position_id:
        entry_by_pos[int(d.position_id)] = {
            "price": round(float(d.price), 2),
            "side": "BUY" if d.type == 0 else "SELL",
            "comment": str(d.comment or "")
        }

closed = []
for d in deals:
    if d.entry in (1, 2) and d.symbol:
        pos_id = int(d.position_id)
        ent = entry_by_pos.get(pos_id, {})
        net = round(float(d.profit) + float(d.commission) + float(d.swap), 2)
        side = ent.get("side") or ("SELL" if d.type == 0 else "BUY")
        closed.append({
            "ticket": int(d.ticket),
            "positionId": pos_id,
            "symbol": d.symbol,
            "side": side,
            "volume": round(float(d.volume), 2),
            "entryPrice": ent.get("price", 0.0),
            "closePrice": round(float(d.price), 2),
            "profit": round(float(d.profit), 2),
            "commission": round(float(d.commission), 2),
            "swap": round(float(d.swap), 2),
            "netPnl": net,
            "magic": int(d.magic),
            "comment": str(d.comment or ent.get("comment") or ""),
            "closeTime": datetime.datetime.utcfromtimestamp(int(d.time)).strftime("%Y-%m-%dT%H:%M:%SZ")
        })

closed.sort(key=lambda x: x["closeTime"], reverse=True)
wins = sum(1 for x in closed if x["netPnl"] > 0)
losses = sum(1 for x in closed if x["netPnl"] < 0)
total_closed = len(closed)
net_closed = round(sum(x["netPnl"] for x in closed), 2)
win_rate = round((wins / total_closed) * 100.0, 1) if total_closed > 0 else 0.0

payload = {
    "updatedAt": datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
    "account": {
        "loginMasked": masked,
        "server": str(a.server),
        "currency": str(a.currency),
        "balance": round(float(a.balance), 2),
        "equity": round(float(a.equity), 2),
        "floatingPnl": round(float(a.profit), 2),
        "margin": round(float(a.margin), 2),
        "marginFree": round(float(a.margin_free), 2),
        "leverage": int(a.leverage),
        "connected": bool(t.connected) if t else False,
        "algoEnabled": bool(t.trade_allowed) if t else False
    },
    "stats": {
        "totalClosed": total_closed,
        "wins": wins,
        "losses": losses,
        "winRate": win_rate,
        "netClosedPnl": net_closed
    },
    "openPositions": positions,
    "closedTrades": closed[:50]
}
print(json.dumps(payload))
'

JSON_DATA=$(sudo docker exec -u abc -e WINEPREFIX=/config/.wine -e DISPLAY=:1 "$CONTAINER" \
  wine 'C:\Program Files\Python39\python.exe' -c "$PY_CODE" 2>/dev/null | tail -n 1)

if [ -z "$JSON_DATA" ] || ! echo "$JSON_DATA" | jq -e '.account.balance' >/dev/null 2>&1; then
  echo "ERROR: Failed to read MT5 state JSON from container $CONTAINER" >&2
  exit 1
fi

B64_CONTENT=$(printf '%s' "$JSON_DATA" | base64 -w 0)
API_URL="https://api.github.com/repos/${REPO}/contents/mt5-state.json"

EXISTING_SHA=$(curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  "${API_URL}?ref=${BRANCH}" | jq -r '.sha // empty')

if [ -n "$EXISTING_SHA" ]; then
  BODY=$(jq -n --arg msg "Sync MT5 live state" --arg content "$B64_CONTENT" --arg branch "$BRANCH" --arg sha "$EXISTING_SHA" \
    '{message: $msg, content: $content, branch: $branch, sha: $sha}')
else
  BODY=$(jq -n --arg msg "Init MT5 live state" --arg content "$B64_CONTENT" --arg branch "$BRANCH" \
    '{message: $msg, content: $content, branch: $branch}')
fi

HTTP_CODE=$(curl -sS -o /tmp/mt5_sync_resp.json -w "%{http_code}" -X PUT \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: application/vnd.github+json" \
  "$API_URL" -d "$BODY")

if [ "$HTTP_CODE" != "200" ] && [ "$HTTP_CODE" != "201" ]; then
  echo "ERROR: GitHub API returned HTTP $HTTP_CODE: $(cat /tmp/mt5_sync_resp.json)" >&2
  exit 1
fi

echo "Synced MT5 state -> ${REPO}@${BRANCH} (HTTP ${HTTP_CODE})"
