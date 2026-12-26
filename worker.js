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

    if (url.pathname !== "/api/init" && url.pathname !== "/api/save") {
      return json({ error: "Not found" }, 404);
    }
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    try {
      const initData = request.headers.get("X-Telegram-Init-Data");
      const user = await verifyTelegram(initData, env.BOT_TOKEN);
      const playerId = await getPlayerId(env.DB, user);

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
