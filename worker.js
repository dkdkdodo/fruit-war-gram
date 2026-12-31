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
  if (!user || !user.id) throw new Error("Telegram user not found");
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

  const localStorageData = {};
  for (const [key, item] of Object.entries(source)) {
    if (!/^fwg[A-Za-z0-9_-]{0,120}$/.test(key)) {
      return { error: "Invalid save key" };
    }
    if (typeof item !== "string") {
      return { error: "Invalid save value" };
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

async function initializePlayer(DB, playerId) {
  await DB.prepare(`
    INSERT INTO player_saves (player_id, game_data)
    VALUES (?, '{}')
    ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId).run();

  return readPlayerSave(DB, playerId);
}

async function savePlayer(DB, playerId, cleanGameData, expectedRevision) {
  await DB.prepare(`
    INSERT INTO player_saves (player_id, game_data)
    VALUES (?, '{}')
    ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId).run();

  const current = await readPlayerSave(DB, playerId);
  if (current.revision !== expectedRevision) {
    return { conflict: true, ...current };
  }

  const nextRevision = current.revision + 1;
  const storedGameData = {
    localStorage: cleanGameData.localStorage,
    _fwgCloud: {
      revision: nextRevision,
      savedAt: new Date().toISOString()
    }
  };
  const serialized = JSON.stringify(storedGameData);
  if (encoder.encode(serialized).length > MAX_SAVE_BYTES) {
    return { tooLarge: true };
  }

  // Compare-and-swap: a second device cannot overwrite a newer revision silently.
  const updated = await DB.prepare(`
    UPDATE player_saves
    SET game_data = ?, updated_at = CURRENT_TIMESTAMP
    WHERE player_id = ?
      AND COALESCE(CAST(json_extract(game_data, '$._fwgCloud.revision') AS INTEGER), 0) = ?
  `).bind(serialized, playerId, current.revision).run();

  const changed = Number(updated && updated.meta && updated.meta.changes || 0);
  if (changed !== 1) {
    const latest = await readPlayerSave(DB, playerId);
    return { conflict: true, ...latest };
  }

  const latest = await readPlayerSave(DB, playerId);
  return { saved: true, revision: latest.revision, updatedAt: latest.updatedAt };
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
 await DB.prepare("INSERT INTO bank_accounts (player_id,last_accrual_at) VALUES (?,?) ON CONFLICT(player_id) DO NOTHING").bind(playerId,Date.now()-3*3600000).run();
}
function bankCost(level){return BigInt(Math.round(0.29*Math.pow(29.90/0.29,(level-1)/48)*100))*10000000n;}
function bankRate(level){return 200+(level-1)*7800/49;}
function bankHours(level){return 4+(level-1)*46/49;}
async function bankSnapshot(DB,playerId){
 await ensureBankAccount(DB,playerId);
 const a=await DB.prepare("SELECT level,stored_coins,last_accrual_at FROM bank_accounts WHERE player_id=?").bind(playerId).first();
 const now=Date.now(),cap=bankHours(a.level)*bankRate(a.level),old=Math.max(0,Number(a.stored_coins)||0);
 const elapsed=Math.max(0,(now-Number(a.last_accrual_at||now))/3600000);
 const earned=Math.min(cap,old+elapsed*bankRate(a.level)),full=earned>=cap;
 await DB.prepare("UPDATE bank_accounts SET stored_coins=?,last_accrual_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=?").bind(earned,now,playerId).run();
 return {level:Number(a.level),pendingCoins:Math.floor(earned),elapsedHours:Math.min(bankHours(a.level),earned/bankRate(a.level)),full};
}
async function ensureBankFreeAccount(DB,playerId){
 await DB.prepare("CREATE TABLE IF NOT EXISTS bank_free_accounts (player_id TEXT PRIMARY KEY,last_claim_at INTEGER NOT NULL,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
 await DB.prepare("INSERT INTO bank_free_accounts (player_id,last_claim_at) VALUES (?,?) ON CONFLICT(player_id) DO NOTHING").bind(playerId,Date.now()-3*3600000).run();
}
async function bankFreeSnapshot(DB,playerId){
 await ensureBankFreeAccount(DB,playerId);
 const row=await DB.prepare("SELECT last_claim_at FROM bank_free_accounts WHERE player_id=?").bind(playerId).first();
 const elapsedMs=Math.max(0,Date.now()-Number(row?.last_claim_at||Date.now()));
 const freePendingCoins=Math.min(150,Math.floor(elapsedMs/72000));
 return {freePendingCoins,freeElapsedSeconds:Math.min(10800,elapsedMs/1000),freeFull:freePendingCoins>=150};
}
async function handleBankRoutes(request,env,url,playerId){
 if(!url.pathname.startsWith("/api/bank/"))return null;const DB=env.DB;
 if(url.pathname==="/api/bank/state"){
  const snap=await bankSnapshot(DB,playerId);
  const free=await bankFreeSnapshot(DB,playerId);
  return json({ok:true,...snap,...free});
}
 if(url.pathname==="/api/bank/upgrade"){
  const body=await request.json(),expected=Number(body.expectedLevel);if(!Number.isInteger(expected)||expected<1||expected>=50)return json({ok:false,error:"Invalid bank level."},400);
  const cost=bankCost(expected);await ensureBankAccount(DB,playerId);const a=await DB.prepare("SELECT level FROM bank_accounts WHERE player_id=?").bind(playerId).first();
  if(Number(a.level)!==expected)return json({ok:false,error:"Bank level changed. Refresh and try again."},409);
  const bal=await readTonAccount(DB,playerId);if(BigInt(bal.balance_nano||0)<cost)return json({ok:false,error:"INSUFFICIENT GRAM BALANCE"},400);
  const newLevel=expected+1,id=randomId();
  const batch=await DB.batch([
   DB.prepare("UPDATE bank_accounts SET level=?,stored_coins=0,last_accrual_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=? AND level=? AND EXISTS (SELECT 1 FROM ton_accounts WHERE player_id=? AND balance_nano>=?)").bind(newLevel,Date.now(),playerId,expected,playerId,cost.toString()),
   DB.prepare("UPDATE ton_accounts SET balance_nano=balance_nano-?,updated_at=CURRENT_TIMESTAMP WHERE player_id=? AND balance_nano>=? AND EXISTS (SELECT 1 FROM bank_accounts WHERE player_id=? AND level=?)").bind(cost.toString(),playerId,cost.toString(),playerId,newLevel)
  ]);
  if(Number(batch?.[0]?.meta?.changes||0)!==1||Number(batch?.[1]?.meta?.changes||0)!==1)return json({ok:false,error:"Upgrade could not be completed. Refresh and try again."},409);
  const fresh=await readTonAccount(DB,playerId);await DB.prepare("INSERT INTO bank_ledger (id,player_id,entry_type,amount,balance_after) VALUES (?,?,?,?,?)").bind(id,playerId,"bank_upgrade","-"+cost.toString(),String(fresh.balance_nano)).run();
  return json({ok:true,level:newLevel,balanceTon:nanoToTonString(BigInt(fresh.balance_nano||0))});
 }
 if(url.pathname==="/api/bank/claim"){
  const snap=await bankSnapshot(DB,playerId),free=await bankFreeSnapshot(DB,playerId);
  const claimedBank=Math.floor(snap.pendingCoins),claimedFree=Math.floor(free.freePendingCoins);
  const coins=claimedBank+claimedFree;
  if(coins<1)return json({ok:true,claimed:0,claimedBank:0,claimedFree:0,coins:0});

  await DB.prepare(`
   INSERT INTO player_saves (player_id,game_data)
   VALUES (?, '{}')
   ON CONFLICT(player_id) DO NOTHING
  `).bind(playerId).run();

  let game=null,credited=false;
  for(let attempt=0;attempt<5;attempt++){
   const save=await readPlayerSave(DB,playerId);
   const local=save.gameData.localStorage||{};
   game={};
   try{game=JSON.parse(local.fwgSave||"{}")}catch(_){}
   if(!game||typeof game!=="object"||Array.isArray(game))game={};
   game.coins=Math.max(0,Number(game.coins)||0)+coins;
   const next=save.revision+1;
   const stored={
    localStorage:{...local,fwgSave:JSON.stringify(game)},
    _fwgCloud:{revision:next,savedAt:new Date().toISOString()}
   };
   const upd=await DB.prepare(
    "UPDATE player_saves SET game_data=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=? AND COALESCE(CAST(json_extract(game_data,'$._fwgCloud.revision') AS INTEGER),0)=?"
   ).bind(JSON.stringify(stored),playerId,save.revision).run();
   if(Number(upd?.meta?.changes||0)===1){credited=true;break;}
  }
  if(!credited)return json({ok:false,error:"Your game save is updating. Tap CLAIM again in a moment."},409);

  const now=Date.now();
  if(claimedBank>0){
   const reset=await DB.prepare("UPDATE bank_accounts SET stored_coins=0,last_accrual_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=?").bind(now,playerId).run();
   if(Number(reset?.meta?.changes||0)!==1)return json({ok:false,error:"Bank storage could not reset. Please refresh."},409);
   await DB.prepare("INSERT INTO bank_ledger (id,player_id,entry_type,amount,balance_after) VALUES (?,?,?,?,?)").bind(randomId(),playerId,"bank_claim",String(claimedBank),null).run();
  }
  if(claimedFree>0){
   const resetFree=await DB.prepare("UPDATE bank_free_accounts SET last_claim_at=?,updated_at=CURRENT_TIMESTAMP WHERE player_id=?").bind(now,playerId).run();
   if(Number(resetFree?.meta?.changes||0)!==1)return json({ok:false,error:"Free storage could not reset. Please refresh."},409);
   await DB.prepare("INSERT INTO bank_ledger (id,player_id,entry_type,amount,balance_after) VALUES (?,?,?,?,?)").bind(randomId(),playerId,"bank_free_claim",String(claimedFree),null).run();
  }
  return json({ok:true,claimed:coins,claimedBank,claimedFree,coins:game.coins});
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
  "/api/bank/state",
  "/api/bank/upgrade",
  "/api/bank/claim",
  "/api/ton/state",
  "/api/ton/link",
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
          updatedAt: result.updatedAt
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
          updatedAt: result.updatedAt
        }, 409);
      }

      return json({
        ok: true,
        saved: true,
        revision: result.revision,
        updatedAt: result.updatedAt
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
