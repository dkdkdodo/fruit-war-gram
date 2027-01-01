const ALLOWED_ORIGIN = "https://dkdkdodo.github.io";
const MAX_SAVE_BYTES = 100 * 1024;
const encoder = new TextEncoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
      "Vary": "Origin"
    }
  });
}

async function hmacSha256(keyBytes, message) {
  const key = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(signature);
}

function toHex(bytes) {
  return Array.from(bytes).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}

async function verifyTelegram(initData, botToken) {
  if (!initData || !botToken) throw new Error("Telegram authentication missing");

  const params = new URLSearchParams(initData);
  const seenParams = new Set();
  for (const [key] of params.entries()) {
    if (seenParams.has(key)) throw new Error("Duplicate Telegram authentication field");
    seenParams.add(key);
  }
  const receivedHash = params.get("hash");
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new Error("Invalid Telegram hash");
  }

  const entries = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b));

  const dataCheckString = entries.map(([key, value]) => `${key}=${value}`).join("\n");
  const secretKey = await hmacSha256(encoder.encode("WebAppData"), botToken);
  const calculatedHash = toHex(await hmacSha256(secretKey, dataCheckString));

  if (!safeEqual(calculatedHash, receivedHash.toLowerCase())) {
    throw new Error("Telegram authentication failed");
  }

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > 86400) {
    throw new Error("Telegram session expired");
  }

  let user;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch (_) {
    throw new Error("Invalid Telegram user");
  }
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) {
    throw new Error("Telegram user not found");
  }
  return user;
}

async function getPlayerId(DB, user) {
  const telegramId = String(user.id);
  await DB.prepare(`
    INSERT INTO players (telegram_id, username, first_name, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username = excluded.username,
      first_name = excluded.first_name,
      updated_at = CURRENT_TIMESTAMP
  `).bind(telegramId, user.username || null, user.first_name || null).run();

  const player = await DB.prepare(
    "SELECT id FROM players WHERE telegram_id = ?"
  ).bind(telegramId).first();

  if (!player) throw new Error("Player database record not found");
  return player.id;
}

function getRevision(gameData) {
  const value = Number(gameData && gameData._fwgCloud && gameData._fwgCloud.revision);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function parseStoredGameData(raw) {
  let data;
  try {
    data = JSON.parse(raw || "{}");
  } catch (_) {
    throw new Error("Saved game data is corrupted");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Saved game data has an invalid format");
  }
  return data;
}

function validateIncomingGameData(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { error: "Invalid game data" };
  }
  const source = value.localStorage;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return { error: "Invalid local save data" };
  }

  const entries = Object.entries(source);
  if (entries.length > 256) {
    return { error: "Too many save entries" };
  }

  const localStorageData = {};
  let totalBytes = 0;
  for (const [key, item] of entries) {
    if (!/^fwg[A-Za-z0-9_-]{0,120}$/.test(key)) {
      return { error: "Invalid save key" };
    }
    if (typeof item !== "string") {
      return { error: "Invalid save value" };
    }
    const valueBytes = encoder.encode(item).length;
    if (valueBytes > 80 * 1024) {
      return { error: "Save entry is too large" };
    }
    totalBytes += encoder.encode(key).length + valueBytes;
    if (totalBytes > MAX_SAVE_BYTES) {
      return { error: "Game save is too large" };
    }
    localStorageData[key] = item;
  }

  return { gameData: { localStorage: localStorageData } };
}

async function readPlayerSave(DB, playerId) {
  const row = await DB.prepare(
    "SELECT game_data, updated_at FROM player_saves WHERE player_id = ?"
  ).bind(playerId).first();

  if (!row) return { gameData: {}, revision: 0, updatedAt: null };
  const gameData = parseStoredGameData(row.game_data);
  return {
    gameData,
    revision: getRevision(gameData),
    updatedAt: row.updated_at || null
  };
}

const FWG_SHOP_CATALOG = Object.freeze({
  coin1:   { kind: "coins",   amount: 6000,   cost: 19 },
  coin2:   { kind: "coins",   amount: 20000,  cost: 49 },
  coin3:   { kind: "coins",   amount: 50000,  cost: 100 },
  coin4:   { kind: "coins",   amount: 200000, cost: 350 },
  coin5:   { kind: "coins",   amount: 800000, cost: 1299 },
  battery1:{ kind: "battery", amount: 30,     cost: 49 },
  battery2:{ kind: "battery", amount: 100,    cost: 99 },
  battery3:{ kind: "battery", amount: 330,    cost: 299 }
});

// Update tonNano prices to match your shop pack prices
const TON_SHOP_CATALOG = Object.freeze({
  coin1:   { kind: "coins",   amount: 6000,   tonNano: 500_000_000n },
  coin2:   { kind: "coins",   amount: 20000,  tonNano: 1_200_000_000n },
  coin3:   { kind: "coins",   amount: 50000,  tonNano: 2_500_000_000n },
  coin4:   { kind: "coins",   amount: 200000, tonNano: 8_000_000_000n },
  coin5:   { kind: "coins",   amount: 800000, tonNano: 25_000_000_000n },
  battery1:{ kind: "battery", amount: 30,     tonNano: 400_000_000n },
  battery2:{ kind: "battery", amount: 100,    tonNano: 900_000_000n },
  battery3:{ kind: "battery", amount: 330,    tonNano: 2_400_000_000n }
});

function safeFwgAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(number));
}

function parseGameSave(raw, fallbackRaw) {
  for (const candidate of [raw, fallbackRaw]) {
    if (typeof candidate !== "string" || !candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch (_) {}
  }
  return {};
}

function makeCanonicalFwgSave(raw, fallbackRaw, balance) {
  const game = parseGameSave(raw, fallbackRaw);
  game.fwg = safeFwgAmount(balance);
  for (const key of ["fwgBalance", "fwgTokens"]) {
    if (Object.prototype.hasOwnProperty.call(game, key)) game[key] = game.fwg;
  }
  return JSON.stringify(game);
}

function legacyFwgAmount(save) {
  const local = save && save.gameData && save.gameData.localStorage;
  const game = parseGameSave(local && local.fwgSave, null);
  const values = ["fwg", "fwgBalance", "fwgTokens"]
    .filter(key => Object.prototype.hasOwnProperty.call(game, key))
    .map(key => safeFwgAmount(game[key]));
  return values.length ? Math.max(...values) : 0;
}

async function ensureFwgSchema(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS fwg_accounts (
      player_id TEXT PRIMARY KEY,
      balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS fwg_ledger (
      id TEXT PRIMARY KEY,
      player_id TEXT NOT NULL,
      entry_type TEXT NOT NULL,
      amount INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      request_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(player_id, request_id)
    )
  `).run();
}

async function ensureTonShopSchema(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS ton_shop_purchases (
      id TEXT PRIMARY KEY,
      player_id TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      amount_nano TEXT NOT NULL,
      tx_hash TEXT,
      request_id TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(player_id, request_id)
    )
  `).run();
}

async function writeCanonicalFwgSave(DB, playerId, balance) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const save = await readPlayerSave(DB, playerId);
    const local = { ...(save.gameData.localStorage || {}) };
    const nextRaw = makeCanonicalFwgSave(local.fwgSave, null, balance);
    if (local.fwgSave === nextRaw) return save;

    local.fwgSave = nextRaw;
    const nextRevision = save.revision + 1;
    const stored = {
      localStorage: local,
      _fwgCloud: {
        revision: nextRevision,
        savedAt: new Date().toISOString()
      }
    };
    const result = await DB.prepare(`
      UPDATE player_saves
      SET game_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE player_id = ?
        AND COALESCE(CAST(json_extract(game_data, '$._fwgCloud.revision') AS INTEGER), 0) = ?
    `).bind(JSON.stringify(stored), playerId, save.revision).run();

    if (Number(result && result.meta && result.meta.changes || 0) === 1) {
      return readPlayerSave(DB, playerId);
    }
  }
  throw new Error("FWG save synchronization conflict");
}

async function ensureFwgAccount(DB, playerId) {
  await ensureFwgSchema(DB);
  await DB.prepare(`
    INSERT INTO player_saves (player_id, game_data)
    VALUES (?, '{}')
    ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId).run();
  const legacySave = await readPlayerSave(DB, playerId);
  const initialBalance = legacyFwgAmount(legacySave);

  const inserted = await DB.prepare(`
    INSERT INTO fwg_accounts (player_id, balance)
    VALUES (?, ?)
    ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId, initialBalance).run();

  const account = await DB.prepare(
    "SELECT balance FROM fwg_accounts WHERE player_id = ?"
  ).bind(playerId).first();
  if (!account) throw new Error("FWG account could not be initialized");

  if (Number(inserted && inserted.meta && inserted.meta.changes || 0) === 1) {
    await DB.prepare(`
      INSERT OR IGNORE INTO fwg_ledger
        (id, player_id, entry_type, amount, balance_after, request_id)
      VALUES (?, ?, 'migration', ?, ?, 'initial-migration')
    `).bind(randomId(), playerId, initialBalance, initialBalance).run();
  }

  const balance = safeFwgAmount(account.balance);
  const canonicalSave = await writeCanonicalFwgSave(DB, playerId, balance);
  return { balance, save: canonicalSave };
}

async function readFwgGameSave(save) {
  const local = (save && save.gameData && save.gameData.localStorage) || {};
  return parseGameSave(local.fwgSave, null);
}

async function creditShopPackToSave(DB, playerId, pack) {
  await DB.prepare(`
    INSERT INTO player_saves (player_id, game_data)
    VALUES (?, '{}')
    ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId).run();

  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await readPlayerSave(DB, playerId);
    const local = { ...(current.gameData.localStorage || {}) };
    const gameSave = parseGameSave(local.fwgSave, null);

    if (pack.kind === "coins") {
      gameSave.coins = Math.max(0, Number(gameSave.coins) || 0) + pack.amount;
    } else {
      gameSave.batteryReserve = Math.max(0, Math.floor(Number(gameSave.batteryReserve) || 0)) + pack.amount;
    }

    local.fwgSave = JSON.stringify(gameSave);
    const nextRevision = current.revision + 1;
    const stored = {
      localStorage: local,
      _fwgCloud: {
        revision: nextRevision,
        savedAt: new Date().toISOString()
      }
    };
    const serialized = JSON.stringify(stored);
    if (encoder.encode(serialized).length > MAX_SAVE_BYTES) {
      throw new Error("Game save is too large.");
    }

    const updated = await DB.prepare(`
      UPDATE player_saves
      SET game_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE player_id = ?
        AND COALESCE(CAST(json_extract(game_data, '$._fwgCloud.revision') AS INTEGER), 0) = ?
    `).bind(serialized, playerId, current.revision).run();

    if (Number(updated && updated.meta && updated.meta.changes || 0) === 1) {
      return { revision: nextRevision, localStorage: local, gameSave };
    }
  }
  throw new Error("Save conflict while crediting pack.");
}

async function handleFwgRoutes(request, env, url, playerId) {
  if (!url.pathname.startsWith("/api/fwg/")) return null;
  const DB = env.DB;

  if (url.pathname === "/api/fwg/state") {
    const account = await ensureFwgAccount(DB, playerId);
    return json({
      ok: true,
      fwgBalance: account.balance,
      revision: account.save.revision,
      localStorage: account.save.gameData.localStorage || {}
    });
  }

  if (url.pathname !== "/api/fwg/shop-purchase") return null;

  let body;
  try {
    body = await request.json();
  } catch (_) {
    return json({ ok: false, error: "Invalid purchase request." }, 400);
  }

  const itemId = String(body && body.itemId || "");
  const requestId = String(body && body.requestId || "");
  const item = FWG_SHOP_CATALOG[itemId];
  if (!item || !/^[a-zA-Z0-9_-]{12,100}$/.test(requestId)) {
    return json({ ok: false, error: "Invalid purchase request." }, 400);
  }

  const account = await ensureFwgAccount(DB, playerId);
  const previous = await DB.prepare(
    "SELECT id FROM fwg_ledger WHERE player_id = ? AND request_id = ?"
  ).bind(playerId, requestId).first();

  if (previous) {
    const latest = await readPlayerSave(DB, playerId);
    const gameSave = await readFwgGameSave(latest);
    return json({
      ok: true,
      alreadyProcessed: true,
      fwgBalance: account.balance,
      revision: latest.revision,
      localStorage: latest.gameData.localStorage || {},
      gameSave
    });
  }

  const current = await readPlayerSave(DB, playerId);
  const local = { ...(current.gameData.localStorage || {}) };
  const gameSave = parseGameSave(local.fwgSave, null);
  const newBalance = account.balance - item.cost;
  if (newBalance < 0) {
    return json({
      ok: false,
      error: "NOT ENOUGH FWG",
      fwgBalance: account.balance
    }, 400);
  }

  if (item.kind === "coins") {
    gameSave.coins = Math.max(0, Number(gameSave.coins) || 0) + item.amount;
  } else {
    gameSave.batteryReserve = Math.max(0, Math.floor(Number(gameSave.batteryReserve) || 0)) + item.amount;
  }
  gameSave.fwg = newBalance;
  local.fwgSave = JSON.stringify(gameSave);

  const nextRevision = current.revision + 1;
  const stored = {
    localStorage: local,
    _fwgCloud: {
      revision: nextRevision,
      savedAt: new Date().toISOString()
    }
  };
  const serialized = JSON.stringify(stored);
  if (encoder.encode(serialized).length > MAX_SAVE_BYTES) {
    return json({ ok: false, error: "Game save is too large." }, 413);
  }

  const batch = await DB.batch([
    DB.prepare(`
      UPDATE fwg_accounts
      SET balance = ?, updated_at = CURRENT_TIMESTAMP
      WHERE player_id = ?
        AND balance = ?
        AND balance >= ?
        AND EXISTS (
          SELECT 1 FROM player_saves
          WHERE player_id = ?
            AND COALESCE(CAST(json_extract(game_data, '$._fwgCloud.revision') AS INTEGER), 0) = ?
        )
    `).bind(newBalance, playerId, account.balance, item.cost, playerId, current.revision),

    DB.prepare(`
      UPDATE player_saves
      SET game_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE player_id = ?
        AND COALESCE(CAST(json_extract(game_data, '$._fwgCloud.revision') AS INTEGER), 0) = ?
        AND EXISTS (
          SELECT 1 FROM fwg_accounts
          WHERE player_id = ? AND balance = ?
        )
    `).bind(serialized, playerId, current.revision, playerId, newBalance),

    DB.prepare(`
      INSERT OR IGNORE INTO fwg_ledger
        (id, player_id, entry_type, amount, balance_after, request_id)
      SELECT ?, ?, 'shop_purchase', ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM fwg_accounts WHERE player_id = ? AND balance = ?)
        AND EXISTS (
          SELECT 1 FROM player_saves
          WHERE player_id = ?
            AND COALESCE(CAST(json_extract(game_data, '$._fwgCloud.revision') AS INTEGER), 0) = ?
        )
    `).bind(randomId(), playerId, -item.cost, newBalance, requestId, playerId, newBalance, playerId, nextRevision)
  ]);

  const accountChanged = Number(batch && batch[0] && batch[0].meta && batch[0].meta.changes || 0);
  const saveChanged = Number(batch && batch[1] && batch[1].meta && batch[1].meta.changes || 0);
  if (accountChanged !== 1 || saveChanged !== 1) {
    const duplicate = await DB.prepare(
      "SELECT id FROM fwg_ledger WHERE player_id = ? AND request_id = ?"
    ).bind(playerId, requestId).first();
    if (duplicate) {
      const latest = await ensureFwgAccount(DB, playerId);
      const currentSave = await readPlayerSave(DB, playerId);
      const latestGameSave = await readFwgGameSave(currentSave);
      return json({
        ok: true,
        alreadyProcessed: true,
        fwgBalance: latest.balance,
        revision: currentSave.revision,
        localStorage: currentSave.gameData.localStorage || {},
        gameSave: latestGameSave
      });
    }
    const latest = await ensureFwgAccount(DB, playerId);
    return json({
      ok: false,
      error: "The game data changed. Refresh and try again.",
      code: "FWG_CONFLICT",
      fwgBalance: latest.balance,
      revision: latest.save.revision,
      gameData: latest.save.gameData
    }, 409);
  }

  return json({
    ok: true,
    fwgBalance: newBalance,
    revision: nextRevision,
    localStorage: local,
    gameSave
  });
}

async function initializePlayer(DB, playerId) {
  await DB.prepare(`
    INSERT INTO player_saves (player_id, game_data)
    VALUES (?, '{}')
    ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId).run();

  const account = await ensureFwgAccount(DB, playerId);
  return {
    ...account.save,
    fwgBalance: account.balance
  };
}

async function savePlayer(DB, playerId, cleanGameData, expectedRevision) {
  await DB.prepare(`
    INSERT INTO player_saves (player_id, game_data)
    VALUES (?, '{}')
    ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId).run();

  const account = await ensureFwgAccount(DB, playerId);
  const current = await readPlayerSave(DB, playerId);
  if (current.revision !== expectedRevision) {
    return { conflict: true, ...current, fwgBalance: account.balance };
  }

  const nextRevision = current.revision + 1;
  const localStorageData = { ...cleanGameData.localStorage };
  localStorageData.fwgSave = makeCanonicalFwgSave(
    localStorageData.fwgSave,
    current.gameData.localStorage && current.gameData.localStorage.fwgSave,
    account.balance
  );
  const storedGameData = {
    localStorage: localStorageData,
    _fwgCloud: {
      revision: nextRevision,
      savedAt: new Date().toISOString()
    }
  };
  const serialized = JSON.stringify(storedGameData);
  if (encoder.encode(serialized).length > MAX_SAVE_BYTES) {
    return { tooLarge: true };
  }

  const updated = await DB.prepare(`
    UPDATE player_saves
    SET game_data = ?, updated_at = CURRENT_TIMESTAMP
    WHERE player_id = ?
      AND COALESCE(CAST(json_extract(game_data, '$._fwgCloud.revision') AS INTEGER), 0) = ?
  `).bind(serialized, playerId, current.revision).run();

  const changed = Number(updated && updated.meta && updated.meta.changes || 0);
  if (changed !== 1) {
    const latest = await readPlayerSave(DB, playerId);
    return { conflict: true, ...latest, fwgBalance: account.balance };
  }

  const latest = await readPlayerSave(DB, playerId);
  return { saved: true, revision: latest.revision, updatedAt: latest.updatedAt, fwgBalance: account.balance };
}

const HOT_WALLET = "UQCFveACEBeaSypp9SzAuwtYThN98IUHQN3KHVq_a6trT13g";
const MIN_NANO = 200_000_000n;
const FEE_NANO = 50_000_000n;
const TONAPI = "https://tonapi.io/v2";

function tonsToNano(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return BigInt(Math.round(n * 1e9));
}

function nanoToTonString(nano) {
  const whole = nano / 1_000_000_000n;
  const frac = (nano % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? String(whole) + "." + frac : String(whole);
}

function randomId() {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ensureTonAccount(DB, playerId) {
  await DB.prepare(
    "INSERT INTO ton_accounts (player_id) VALUES (?) ON CONFLICT(player_id) DO NOTHING"
  ).bind(playerId).run();
}

async function readTonAccount(DB, playerId) {
  await ensureTonAccount(DB, playerId);
  return DB.prepare(
    "SELECT wallet_address, balance_nano FROM ton_accounts WHERE player_id = ?"
  ).bind(playerId).first();
}

async function sendTelegram(botToken, chatId, text) {
  if (!botToken) return;
  await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}

async function findDepositOnChain(comment, minNano, apiKey) {
  const headers = apiKey ? { Authorization: "Bearer " + apiKey } : {};
  const url = TONAPI + "/blockchain/accounts/" + encodeURIComponent(HOT_WALLET) + "/transactions?limit=40";
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error("TonAPI unavailable");
  const data = await response.json();
  const txs = Array.isArray(data.transactions) ? data.transactions : [];
  for (const tx of txs) {
    const inMsg = tx.in_msg;
    if (!inMsg) continue;
    const text = (inMsg.decoded_body && (inMsg.decoded_body.text || inMsg.decoded_body.comment))
      || inMsg.message
      || "";
    if (String(text).trim() !== comment) continue;
    const value = BigInt(inMsg.value || 0);
    if (value < minNano) continue;
    return { hash: tx.hash, value };
  }
  return null;
}

async function ensureBankAccount(DB, playerId) {
  await DB.prepare("CREATE TABLE IF NOT EXISTS bank_accounts (player_id TEXT PRIMARY KEY, level INTEGER NOT NULL DEFAULT 1, stored_coins REAL NOT NULL DEFAULT 0, last_accrual_at INTEGER NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS bank_ledger (id TEXT PRIMARY KEY, player_id TEXT NOT NULL, entry_type TEXT NOT NULL, amount TEXT NOT NULL, balance_after TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await DB.prepare("INSERT INTO bank_accounts (player_id,level,last_accrual_at) VALUES (?,1,?) ON CONFLICT(player_id) DO NOTHING").bind(playerId, Date.now()).run();
  await DB.prepare("UPDATE bank_accounts SET level=1,last_accrual_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=? AND level=0").bind(Date.now(), playerId).run();
}
function bankCost(level) { return BigInt(Math.round(0.29 * Math.pow(29.90 / 0.29, (level - 1) / 48) * 100)) * 10000000n; }
function bankRate(level) { return 200 + (level - 1) * 7800 / 49; }
function bankHours(level) { return 4 + (level - 1) * 46 / 49; }
async function bankSnapshot(DB, playerId) {
  await ensureBankAccount(DB, playerId);
  const a = await DB.prepare("SELECT level,stored_coins,last_accrual_at FROM bank_accounts WHERE player_id=?").bind(playerId).first();
  const now = Date.now(), cap = bankHours(a.level) * bankRate(a.level), old = Math.max(0, Number(a.stored_coins) || 0);
  const elapsed = Math.max(0, (now - Number(a.last_accrual_at || now)) / 3600000);
  const earned = Math.min(cap, old + elapsed * bankRate(a.level)), full = earned >= cap;
  await DB.prepare("UPDATE bank_accounts SET stored_coins=?,last_accrual_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=?").bind(earned, now, playerId).run();
  return { level: Number(a.level), pendingCoins: Math.floor(earned), elapsedHours: Math.min(bankHours(a.level), earned / bankRate(a.level)), full };
}
async function handleBankRoutes(request, env, url, playerId) {
  if (!url.pathname.startsWith("/api/bank/")) return null;
  const DB = env.DB;
  if (url.pathname === "/api/bank/state") {
    const snap = await bankSnapshot(DB, playerId);
    return json({ ok: true, ...snap });
  }
  if (url.pathname === "/api/bank/upgrade") {
    const body = await request.json(), expected = Number(body.expectedLevel);
    if (!Number.isInteger(expected) || expected < 1 || expected >= 50) return json({ ok: false, error: "Invalid bank level." }, 400);
    await ensureBankAccount(DB, playerId);
    const a = await DB.prepare("SELECT level FROM bank_accounts WHERE player_id=?").bind(playerId).first();
    if (Number(a.level) !== expected) return json({ ok: false, error: "Bank level changed. Refresh and try again." }, 409);
    const cost = bankCost(expected);
    const bal = await readTonAccount(DB, playerId);
    if (BigInt(bal.balance_nano || 0) < cost) return json({ ok: false, error: "INSUFFICIENT GRAM BALANCE" }, 400);
    const newLevel = expected + 1, id = randomId();
    const batch = await DB.batch([
      DB.prepare("UPDATE bank_accounts SET level=?,stored_coins=0,last_accrual_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=? AND level=? AND EXISTS (SELECT 1 FROM ton_accounts WHERE player_id=? AND balance_nano>=?)").bind(newLevel, Date.now(), playerId, expected, playerId, cost.toString()),
      DB.prepare("UPDATE ton_accounts SET balance_nano=balance_nano-?,updated_at=CURRENT_TIMESTAMP WHERE player_id=? AND balance_nano>=? AND EXISTS (SELECT 1 FROM bank_accounts WHERE player_id=? AND level=?)").bind(cost.toString(), playerId, cost.toString(), playerId, newLevel)
    ]);
    if (Number(batch?.[0]?.meta?.changes || 0) !== 1 || Number(batch?.[1]?.meta?.changes || 0) !== 1) return json({ ok: false, error: "Upgrade could not be completed. Refresh and try again." }, 409);
    const fresh = await readTonAccount(DB, playerId);
    await DB.prepare("INSERT INTO bank_ledger (id,player_id,entry_type,amount,balance_after) VALUES (?,?,?,?,?)").bind(id, playerId, "bank_upgrade", "-" + cost.toString(), String(fresh.balance_nano)).run();
    return json({ ok: true, level: newLevel, balanceTon: nanoToTonString(BigInt(fresh.balance_nano || 0)) });
  }
  if (url.pathname === "/api/bank/claim") {
    const snap = await bankSnapshot(DB, playerId);
    const coins = Math.max(0, Math.floor(Number(snap.pendingCoins) || 0));
    if (coins < 1) return json({ ok: true, claimed: 0, claimedBank: 0, coins: 0 });

    await DB.prepare(`
      INSERT INTO player_saves (player_id,game_data)
      VALUES (?, '{}')
      ON CONFLICT(player_id) DO NOTHING
    `).bind(playerId).run();

    let game = null, credited = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const save = await readPlayerSave(DB, playerId);
      const local = save.gameData.localStorage || {};
      game = {};
      try { game = JSON.parse(local.fwgSave || "{}"); } catch (_) {}
      if (!game || typeof game !== "object" || Array.isArray(game)) game = {};
      game.coins = Math.max(0, Number(game.coins) || 0) + coins;
      const next = save.revision + 1;
      const stored = {
        localStorage: { ...local, fwgSave: JSON.stringify(game) },
        _fwgCloud: { revision: next, savedAt: new Date().toISOString() }
      };
      const upd = await DB.prepare(
        "UPDATE player_saves SET game_data=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=? AND COALESCE(CAST(json_extract(game_data,'$._fwgCloud.revision') AS INTEGER),0)=?"
      ).bind(JSON.stringify(stored), playerId, save.revision).run();
      if (Number(upd?.meta?.changes || 0) === 1) { credited = true; break; }
    }
    if (!credited) return json({ ok: false, error: "Your game save is updating. Tap CLAIM again in a moment." }, 409);

    const now = Date.now();
    const reset = await DB.prepare("UPDATE bank_accounts SET stored_coins=0,last_accrual_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=?").bind(now, playerId).run();
    if (Number(reset?.meta?.changes || 0) !== 1) return json({ ok: false, error: "Bank storage could not reset. Please refresh." }, 409);
    await DB.prepare("INSERT INTO bank_ledger (id,player_id,entry_type,amount,balance_after) VALUES (?,?,?,?,?)").bind(randomId(), playerId, "bank_claim", String(coins), null).run();
    return json({ ok: true, claimed: coins, claimedBank: coins, coins: game.coins });
  }
  return null;
}

async function handleTonRoutes(request, env, url, user, playerId) {
  if (url.pathname === "/api/ton/state" && request.method === "POST") {
    const account = await readTonAccount(env.DB, playerId);
    const pending = await env.DB.prepare(
      "SELECT id, net_nano, status, created_at FROM ton_withdrawals WHERE player_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 5"
    ).bind(playerId).all();
    return json({
      ok: true,
      balanceTon: nanoToTonString(BigInt(account.balance_nano || 0)),
      walletAddress: account.wallet_address || null,
      pendingWithdrawals: pending.results || []
    });
  }

  if (url.pathname === "/api/ton/link" && request.method === "POST") {
    const body = await request.json();
    const walletAddress = String(body.walletAddress || "").trim();
    if (!/^(0:[0-9a-fA-F]{64}|[EU]Q[A-Za-z0-9_-]{46})$/.test(walletAddress)) {
      return json({ ok: false, error: "Invalid wallet address." }, 400);
    }
    await ensureTonAccount(env.DB, playerId);
    await env.DB.prepare(
      "UPDATE ton_accounts SET wallet_address = ?, updated_at = CURRENT_TIMESTAMP WHERE player_id = ?"
    ).bind(walletAddress, playerId).run();
    return json({ ok: true });
  }

  if (url.pathname === "/api/ton/shop-purchase" && request.method === "POST") {
    const body = await request.json();
    const packId = String(body && body.packId || "");
    const requestId = String(body && body.requestId || "");
    const pack = TON_SHOP_CATALOG[packId];
    if (!pack || !/^[a-zA-Z0-9_-]{12,100}$/.test(requestId)) {
      return json({ ok: false, error: "Invalid purchase request." }, 400);
    }

    await ensureTonShopSchema(env.DB);
    const existing = await env.DB.prepare(
      "SELECT id FROM ton_shop_purchases WHERE player_id = ? AND request_id = ?"
    ).bind(playerId, requestId).first();
    if (existing) {
      const account = await readTonAccount(env.DB, playerId);
      const save = await readPlayerSave(env.DB, playerId);
      return json({
        ok: true,
        alreadyProcessed: true,
        balanceTon: nanoToTonString(BigInt(account.balance_nano || 0)),
        revision: save.revision,
        localStorage: save.gameData.localStorage || {}
      });
    }

    const account = await readTonAccount(env.DB, playerId);
    const balanceNano = BigInt(account.balance_nano || 0);
    if (balanceNano < pack.tonNano) {
      return json({ ok: false, error: "Insufficient in-game TON balance." }, 400);
    }

    const deducted = await env.DB.prepare(`
      UPDATE ton_accounts
      SET balance_nano = balance_nano - ?, updated_at = CURRENT_TIMESTAMP
      WHERE player_id = ? AND balance_nano >= ?
    `).bind(pack.tonNano.toString(), playerId, pack.tonNano.toString()).run();

    if (Number(deducted?.meta?.changes || 0) !== 1) {
      return json({ ok: false, error: "Insufficient in-game TON balance." }, 400);
    }

    const credited = await creditShopPackToSave(env.DB, playerId, pack);
    await env.DB.prepare(`
      INSERT OR IGNORE INTO ton_shop_purchases
        (id, player_id, pack_id, mode, amount_nano, request_id)
      VALUES (?, ?, ?, 'in_game_balance', ?, ?)
    `).bind(randomId(), playerId, packId, pack.tonNano.toString(), requestId).run();

    const fresh = await readTonAccount(env.DB, playerId);
    return json({
      ok: true,
      balanceTon: nanoToTonString(BigInt(fresh.balance_nano || 0)),
      revision: credited.revision,
      localStorage: credited.localStorage,
      gameSave: credited.gameSave
    });
  }

  if (url.pathname === "/api/ton/shop-direct-confirm" && request.method === "POST") {
    const body = await request.json();
    const packId = String(body && body.packId || "");
    const requestId = String(body && body.requestId || "");
    const pack = TON_SHOP_CATALOG[packId];
    if (!pack || !/^[a-zA-Z0-9_-]{12,100}$/.test(requestId)) {
      return json({ ok: false, error: "Invalid direct payment request." }, 400);
    }

    await ensureTonShopSchema(env.DB);
    const existing = await env.DB.prepare(
      "SELECT id FROM ton_shop_purchases WHERE player_id = ? AND request_id = ?"
    ).bind(playerId, requestId).first();
    if (existing) {
      const account = await readTonAccount(env.DB, playerId);
      const save = await readPlayerSave(env.DB, playerId);
      return json({
        ok: true,
        credited: true,
        alreadyProcessed: true,
        balanceTon: nanoToTonString(BigInt(account.balance_nano || 0)),
        revision: save.revision,
        localStorage: save.gameData.localStorage || {}
      });
    }

    const comment = `fwgshop:${requestId}`;
    const found = await findDepositOnChain(comment, pack.tonNano, env.TON_API_KEY);
    if (!found) {
      return json({ ok: true, credited: false, comment, address: HOT_WALLET });
    }

    const usedTx = await env.DB.prepare(
      "SELECT id FROM ton_shop_purchases WHERE tx_hash = ?"
    ).bind(found.hash).first();
    if (usedTx) {
      return json({ ok: false, error: "This transaction was already used." }, 409);
    }

    const credited = await creditShopPackToSave(env.DB, playerId, pack);
    await env.DB.prepare(`
      INSERT OR IGNORE INTO ton_shop_purchases
        (id, player_id, pack_id, mode, amount_nano, tx_hash, request_id)
      VALUES (?, ?, ?, 'hot_wallet', ?, ?, ?)
    `).bind(randomId(), playerId, packId, pack.tonNano.toString(), found.hash, requestId).run();

    const account = await readTonAccount(env.DB, playerId);
    return json({
      ok: true,
      credited: true,
      txHash: found.hash,
      balanceTon: nanoToTonString(BigInt(account.balance_nano || 0)),
      revision: credited.revision,
      localStorage: credited.localStorage,
      gameSave: credited.gameSave
    });
  }

  if (url.pathname === "/api/ton/deposit/create" && request.method === "POST") {
    const body = await request.json();
    const amountNano = tonsToNano(body.amountTon);
    if (amountNano === null || amountNano < MIN_NANO) {
      return json({ ok: false, error: "Minimum deposit is 0.2 TON." }, 400);
    }
    const depositId = randomId();
    const comment = `fwgdep:${depositId}`;
    await env.DB.prepare(`
      INSERT INTO ton_deposits (id, player_id, amount_nano, comment, status)
      VALUES (?, ?, ?, ?, 'pending')
    `).bind(depositId, playerId, amountNano.toString(), comment).run();
    return json({
      ok: true,
      depositId,
      comment,
      address: HOT_WALLET,
      amountNano: amountNano.toString()
    });
  }

  if (url.pathname === "/api/ton/deposit/confirm" && request.method === "POST") {
    const body = await request.json();
    const depositId = String(body.depositId || "");
    const row = await env.DB.prepare(
      "SELECT * FROM ton_deposits WHERE id = ? AND player_id = ?"
    ).bind(depositId, playerId).first();
    if (!row) return json({ ok: false, error: "Deposit request not found." }, 404);

    if (row.status === "credited") {
      const account = await readTonAccount(env.DB, playerId);
      return json({
        ok: true,
        credited: true,
        creditedTon: nanoToTonString(BigInt(row.amount_nano)),
        balanceTon: nanoToTonString(BigInt(account.balance_nano || 0))
      });
    }

    const found = await findDepositOnChain(row.comment, BigInt(row.amount_nano), env.TON_API_KEY);
    if (!found) return json({ ok: true, credited: false });

    const used = await env.DB.prepare(
      "SELECT id FROM ton_deposits WHERE tx_hash = ?"
    ).bind(found.hash).first();
    if (used) return json({ ok: false, error: "This transaction was already used." }, 409);

    await ensureTonAccount(env.DB, playerId);
    await env.DB.prepare(`
      UPDATE ton_accounts
      SET balance_nano = balance_nano + ?, updated_at = CURRENT_TIMESTAMP
      WHERE player_id = ?
    `).bind(row.amount_nano, playerId).run();
    await env.DB.prepare(`
      UPDATE ton_deposits
      SET status = 'credited', tx_hash = ?, credited_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).bind(found.hash, depositId).run();

    const account = await readTonAccount(env.DB, playerId);
    await sendTelegram(
      env.BOT_TOKEN,
      user.id,
      `Deposit of ${nanoToTonString(BigInt(row.amount_nano))} TON confirmed and added to your game balance.`
    );
    return json({
      ok: true,
      credited: true,
      creditedTon: nanoToTonString(BigInt(row.amount_nano)),
      balanceTon: nanoToTonString(BigInt(account.balance_nano || 0)),
      txHash: found.hash
    });
  }

  if (url.pathname === "/api/ton/withdraw" && request.method === "POST") {
    const body = await request.json();
    const amountNano = tonsToNano(body.amountTon);
    if (amountNano === null || amountNano < MIN_NANO) {
      return json({ ok: false, error: "Minimum withdrawal is 0.2 TON." }, 400);
    }
    if (amountNano <= FEE_NANO) {
      return json({ ok: false, error: "Amount after the 0.05 fee must be greater than zero." }, 400);
    }
    const account = await readTonAccount(env.DB, playerId);
    if (!account.wallet_address) {
      return json({ ok: false, error: "Connect your wallet first." }, 400);
    }
    const balance = BigInt(account.balance_nano || 0);
    if (balance < amountNano) {
      return json({ ok: false, error: "Insufficient TON balance." }, 400);
    }
    const net = amountNano - FEE_NANO;
    const id = randomId();
    const updated = await env.DB.prepare(`
      UPDATE ton_accounts
      SET balance_nano = balance_nano - ?, updated_at = CURRENT_TIMESTAMP
      WHERE player_id = ? AND balance_nano >= ?
    `).bind(amountNano.toString(), playerId, amountNano.toString()).run();
    if (Number(updated.meta && updated.meta.changes || 0) !== 1) {
      return json({ ok: false, error: "Insufficient TON balance." }, 400);
    }
    await env.DB.prepare(`
      INSERT INTO ton_withdrawals
        (id, player_id, telegram_id, wallet_address, amount_nano, fee_nano, net_nano, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')
    `).bind(
      id, playerId, String(user.id), account.wallet_address,
      amountNano.toString(), FEE_NANO.toString(), net.toString()
    ).run();

    await sendTelegram(
      env.BOT_TOKEN,
      user.id,
      `Your withdrawal is approved and will be sent to wallet ${account.wallet_address}. Net amount: ${nanoToTonString(net)} TON. Within 24 hours.`
    );

    const fresh = await readTonAccount(env.DB, playerId);
    return json({
      ok: true,
      withdrawalId: id,
      netTon: nanoToTonString(net),
      feeTon: "0.05",
      balanceTon: nanoToTonString(BigInt(fresh.balance_nano || 0))
    });
  }

  return null;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    if (origin && origin !== ALLOWED_ORIGIN) {
      return json({ error: "Origin not allowed" }, 403);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return json({ ok: true, database: true });
      } catch (_) {
        return json({ ok: false, error: "Database unavailable" }, 500);
      }
    }

    const tonPaths = [
      "/api/fwg/state",
      "/api/fwg/shop-purchase",
      "/api/bank/state",
      "/api/bank/upgrade",
      "/api/bank/claim",
      "/api/ton/state",
      "/api/ton/link",
      "/api/ton/shop-purchase",
      "/api/ton/shop-direct-confirm",
      "/api/ton/deposit/create",
      "/api/ton/deposit/confirm",
      "/api/ton/withdraw"
    ];
    if (
      url.pathname !== "/api/init" &&
      url.pathname !== "/api/save" &&
      !tonPaths.includes(url.pathname)
    ) {
      return json({ error: "Not found" }, 404);
    }

    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    try {
      const initData = request.headers.get("X-Telegram-Init-Data");
      const user = await verifyTelegram(initData, env.BOT_TOKEN);
      const playerId = await getPlayerId(env.DB, user);
      const fwgResult = await handleFwgRoutes(request, env, url, playerId);
      if (fwgResult) return fwgResult;
      const bankResult = await handleBankRoutes(request, env, url, playerId);
      if (bankResult) return bankResult;
      const tonResult = await handleTonRoutes(request, env, url, user, playerId);
      if (tonResult) return tonResult;

      if (url.pathname === "/api/init") {
        const result = await initializePlayer(env.DB, playerId);
        return json({
          ok: true,
          gameData: result.gameData,
          revision: result.revision,
          updatedAt: result.updatedAt,
          fwgBalance: result.fwgBalance
        });
      }

      const contentLength = Number(request.headers.get("Content-Length") || 0);
      if (contentLength > MAX_SAVE_BYTES + 2048) {
        return json({ error: "Request too large" }, 413);
      }

      const rawBody = await request.text();
      if (encoder.encode(rawBody).length > MAX_SAVE_BYTES + 2048) {
        return json({ error: "Request too large" }, 413);
      }

      let body;
      try {
        body = JSON.parse(rawBody);
      } catch (_) {
        return json({ error: "Invalid JSON" }, 400);
      }

      if (!Number.isSafeInteger(body && body.expectedRevision) || body.expectedRevision < 0) {
        return json({
          error: "This game version must be refreshed before cloud saving.",
          code: "CLIENT_UPDATE_REQUIRED"
        }, 428);
      }

      const validation = validateIncomingGameData(body.gameData);
      if (validation.error) return json({ error: validation.error }, 400);

      const result = await savePlayer(
        env.DB,
        playerId,
        validation.gameData,
        body.expectedRevision
      );

      if (result.tooLarge) return json({ error: "Game save is too large" }, 413);
      if (result.conflict) {
        return json({
          ok: false,
          code: "SAVE_CONFLICT",
          error: "A newer cloud save already exists.",
          gameData: result.gameData,
          revision: result.revision,
          updatedAt: result.updatedAt,
          fwgBalance: result.fwgBalance
        }, 409);
      }

      return json({
        ok: true,
        saved: true,
        revision: result.revision,
        updatedAt: result.updatedAt,
        fwgBalance: result.fwgBalance
      });
    } catch (error) {
      const message = error && error.message ? error.message : "";
      if (message.includes("Telegram") || message.includes("Invalid Telegram") ||
          message.includes("session expired")) {
        return json({ error: "Authentication failed" }, 401);
      }
      return json({ error: "Server error" }, 500);
    }
  }
};
