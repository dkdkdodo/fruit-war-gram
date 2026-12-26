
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
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(message)
  );

  return new Uint8Array(signature);
}

function toHex(bytes) {
  return Array.from(bytes)
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;

  let result = 0;

  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return result === 0;
}

async function verifyTelegram(initData, botToken) {
  if (!initData || !botToken) {
    throw new Error("Telegram authentication missing");
  }

  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");

  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new Error("Invalid Telegram hash");
  }

  const entries = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b));

  const dataCheckString = entries
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = await hmacSha256(
    encoder.encode("WebAppData"),
    botToken
  );

  const calculatedHash = toHex(
    await hmacSha256(secretKey, dataCheckString)
  );

  if (!safeEqual(calculatedHash, receivedHash.toLowerCase())) {
    throw new Error("Telegram authentication failed");
  }

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);

  if (
    !Number.isFinite(authDate) ||
    authDate > now + 60 ||
    now - authDate > 86400
  ) {
    throw new Error("Telegram session expired");
  }

  let user;

  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("Invalid Telegram user");
  }

  if (!user || !user.id) {
    throw new Error("Telegram user not found");
  }

  return user;
}

async function getPlayerId(DB, user) {
  const telegramId = String(user.id);

  await DB.prepare(`
    INSERT INTO players
      (telegram_id, username, first_name, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username = excluded.username,
      first_name = excluded.first_name,
      updated_at = CURRENT_TIMESTAMP
  `)
    .bind(
      telegramId,
      user.username || null,
      user.first_name || null
    )
    .run();

  const player = await DB.prepare(
    "SELECT id FROM players WHERE telegram_id = ?"
  )
    .bind(telegramId)
    .first();

  if (!player) {
    throw new Error("Player database record not found");
  }

  return player.id;
}

async function initializePlayer(DB, playerId) {
  await DB.prepare(`
    INSERT INTO player_saves (player_id, game_data)
    VALUES (?, '{}')
    ON CONFLICT(player_id) DO NOTHING
  `)
    .bind(playerId)
    .run();

  const saved = await DB.prepare(
    "SELECT game_data, updated_at FROM player_saves WHERE player_id = ?"
  )
    .bind(playerId)
    .first();

  let gameData = {};

  try {
    gameData = JSON.parse(saved.game_data);
  } catch {
    throw new Error("Saved game data is corrupted");
  }

  return {
    gameData,
    updatedAt: saved.updated_at
  };
}

async function savePlayer(DB, playerId, gameData) {
  const serialized = JSON.stringify(gameData);
  const size = encoder.encode(serialized).length;

  if (size > MAX_SAVE_BYTES) {
    throw new Error("Game save is too large");
  }

  await DB.prepare(`
    INSERT INTO player_saves
      (player_id, game_data, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(player_id) DO UPDATE SET
      game_data = excluded.game_data,
      updated_at = CURRENT_TIMESTAMP
  `)
    .bind(playerId, serialized)
    .run();

  return true;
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
          "Access-Control-Allow-Headers":
            "Content-Type, X-Telegram-Init-Data",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1").first();

        return json({
          ok: true,
          database: true
        });
      } catch {
        return json({
          ok: false,
          error: "Database unavailable"
        }, 500);
      }
    }

    if (
      url.pathname !== "/api/init" &&
      url.pathname !== "/api/save"
    ) {
      return json({ error: "Not found" }, 404);
    }

    if (request.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    try {
      const initData = request.headers.get(
        "X-Telegram-Init-Data"
      );

      const user = await verifyTelegram(
        initData,
        env.BOT_TOKEN
      );

      const playerId = await getPlayerId(env.DB, user);

      if (url.pathname === "/api/init") {
        const result = await initializePlayer(
          env.DB,
          playerId
        );

        return json({
          ok: true,
          gameData: result.gameData,
          updatedAt: result.updatedAt
        });
      }

      const contentLength = Number(
        request.headers.get("Content-Length") || 0
      );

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
      } catch {
        return json({ error: "Invalid JSON" }, 400);
      }

      if (
        !body ||
        typeof body.gameData !== "object" ||
        body.gameData === null ||
        Array.isArray(body.gameData)
      ) {
        return json({ error: "Invalid game data" }, 400);
      }

      await savePlayer(
        env.DB,
        playerId,
        body.gameData
      );

      return json({ ok: true, saved: true });

    } catch (error) {
      const message = error.message || "";

      if (
        message.includes("Telegram") ||
        message.includes("Invalid Telegram") ||
        message.includes("session expired")
      ) {
        return json({ error: "Authentication failed" }, 401);
      }

      return json({
        error: "Server error"
      }, 500);
    }
  }
};

