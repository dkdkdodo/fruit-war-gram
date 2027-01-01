/* Fruit War Gram - Safe Cloud Save v2.1 */
(function () {
  "use strict";

  const API_BASE = "https://fruit-war-gram-api.kokcity48.workers.dev";
  const SNAPSHOT_KEY = "fwgCloudSnapshot";
  const LAST_SYNC_KEY = "fwgCloudLastSync";
  const META_KEYS = new Set([SNAPSHOT_KEY, LAST_SYNC_KEY]);

  const nativeGetItem = Storage.prototype.getItem;
  const nativeSetItem = Storage.prototype.setItem;
  const nativeRemoveItem = Storage.prototype.removeItem;
  const nativeClear = Storage.prototype.clear;

  let initialized = false;
  let gameStarted = false;
  let needsStartupReload = false;
  let pendingReloadAfterTx = false;
  let txInFlight = false;
  let revision = 0;
  let lastPayload = null;
  let saveTimer = null;
  let saveInFlight = null;
  let saveAgain = false;
  let initializing = false;

  function getInitData() {
    return window.Telegram && window.Telegram.WebApp &&
      typeof window.Telegram.WebApp.initData === "string"
      ? window.Telegram.WebApp.initData
      : "";
  }

  function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value) &&
      Object.prototype.toString.call(value) === "[object Object]";
  }

  function sortedObject(value) {
    const result = {};
    Object.keys(value || {}).sort().forEach((key) => {
      result[key] = value[key];
    });
    return result;
  }

  function normalizeSaveData(value) {
    if (!isPlainObject(value)) return {};
    const result = {};
    Object.keys(value).sort().forEach((key) => {
      if (key.startsWith("fwg") && !META_KEYS.has(key) &&
          typeof value[key] === "string") {
        result[key] = value[key];
      }
    });
    return result;
  }

  function collectLocalSave() {
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("fwg") && !META_KEYS.has(key)) {
        data[key] = nativeGetItem.call(localStorage, key);
      }
    }
    return sortedObject(data);
  }

  function snapshotString(data) {
    return JSON.stringify(sortedObject(data));
  }

  function readPreviousSnapshot() {
    const raw = nativeGetItem.call(localStorage, SNAPSHOT_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed)) return null;
      return normalizeSaveData(parsed);
    } catch (_) {
      return null;
    }
  }

  function setMeta(snapshot) {
    nativeSetItem.call(localStorage, SNAPSHOT_KEY, snapshot);
    nativeSetItem.call(localStorage, LAST_SYNC_KEY, new Date().toISOString());
  }

  function restoreLocalSave(data) {
    const wanted = normalizeSaveData(data);
    const oldKeys = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("fwg") && !META_KEYS.has(key)) {
        oldKeys.push(key);
      }
    }

    oldKeys.forEach((key) => {
      if (!Object.prototype.hasOwnProperty.call(wanted, key)) {
        nativeRemoveItem.call(localStorage, key);
      }
    });

    Object.keys(wanted).forEach((key) => {
      nativeSetItem.call(localStorage, key, wanted[key]);
    });
  }

  function publishFwgBalance(value, serverGameSave) {
    const balance = Number(value);
    if (!Number.isSafeInteger(balance) || balance < 0) return false;

    let game = {};
    try {
      const parsed = JSON.parse(nativeGetItem.call(localStorage, "fwgSave") || "{}");
      if (isPlainObject(parsed)) game = parsed;
    } catch (_) {}

    game.fwg = balance;
    ["fwgBalance", "fwgTokens"].forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(game, key)) game[key] = balance;
    });

    nativeSetItem.call(localStorage, "fwgSave", JSON.stringify(game));
    window.dispatchEvent(new CustomEvent("fwg:server-update", {
      detail: {
        fwgBalance: balance,
        gameSave: isPlainObject(serverGameSave) ? serverGameSave : game
      }
    }));
    return true;
  }

  function getSlot(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key)
      ? { exists: true, value: object[key] }
      : { exists: false, value: null };
  }

  function sameSlot(a, b) {
    return a.exists === b.exists && (!a.exists || a.value === b.value);
  }

  function putSlot(target, key, slot) {
    if (slot.exists) target[key] = slot.value;
    else delete target[key];
  }

  function mergeSaveData(base, local, cloud) {
    const merged = {};
    const conflicts = [];
    const keys = new Set([
      ...Object.keys(base || {}),
      ...Object.keys(local || {}),
      ...Object.keys(cloud || {})
    ]);

    keys.forEach((key) => {
      const b = getSlot(base || {}, key);
      const l = getSlot(local || {}, key);
      const c = getSlot(cloud || {}, key);

      if (sameSlot(l, c)) {
        putSlot(merged, key, l);
      } else if (sameSlot(l, b)) {
        putSlot(merged, key, c);
      } else if (sameSlot(c, b)) {
        putSlot(merged, key, l);
      } else {
        conflicts.push(key);
        putSlot(merged, key, c);
      }
    });

    return { data: sortedObject(merged), conflicts };
  }

  function showConflictDialog(conflictCount) {
    return new Promise((resolve) => {
      const overlay = document.createElement("div");

      Object.assign(overlay.style, {
        position: "fixed",
        inset: "0",
        zIndex: "2147483647",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px",
        background: "rgba(0,0,0,.90)",
        fontFamily: "Arial,sans-serif"
      });

      const panel = document.createElement("div");

      Object.assign(panel.style, {
        width: "100%",
        maxWidth: "420px",
        padding: "22px",
        borderRadius: "18px",
        background: "#151c27",
        border: "1px solid #ff4545",
        color: "#fff",
        boxShadow: "0 18px 60px rgba(0,0,0,.65)",
        textAlign: "center"
      });

      function makeButton(label, background) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;

        Object.assign(button.style, {
          width: "100%",
          border: "0",
          borderRadius: "12px",
          padding: "14px",
          marginTop: "10px",
          background,
          color: "#fff",
          fontSize: "15px",
          fontWeight: "800",
          cursor: "pointer"
        });

        return button;
      }

      function showChoices() {
        panel.replaceChildren();

        const title = document.createElement("div");
        title.textContent = "SAVE CONFLICT";

        Object.assign(title.style, {
          fontSize: "22px",
          fontWeight: "900",
          color: "#ff5555",
          marginBottom: "14px"
        });

        const description = document.createElement("p");
        description.textContent =
          "WARNING: The saved data on this device and in cloud storage are different. " +
          "No version will be overwritten automatically. " +
          conflictCount +
          " sections need your attention. Choose which account data version to keep.";

        Object.assign(description.style, {
          fontSize: "14px",
          lineHeight: "1.8",
          color: "#ff7777",
          marginBottom: "18px"
        });

        const localButton = makeButton("KEEP THIS DEVICE'S VERSION", "#2475d0");
        const cloudButton = makeButton("USE CLOUD VERSION", "#334155");

        localButton.addEventListener("click", () => showConfirmation("local"));
        cloudButton.addEventListener("click", () => showConfirmation("cloud"));

        panel.append(title, description, localButton, cloudButton);
      }

      function showConfirmation(choice) {
        panel.replaceChildren();

        const title = document.createElement("div");
        title.textContent = "ARE YOU SURE?";

        Object.assign(title.style, {
          fontSize: "22px",
          fontWeight: "900",
          color: "#ff4545",
          marginBottom: "15px"
        });

        const description = document.createElement("p");
        description.textContent =
          choice === "local"
            ? "You selected this device's saved data. Are you sure you want to keep this version?"
            : "You selected the cloud saved data. Are you sure you want to use this version?";

        Object.assign(description.style, {
          fontSize: "15px",
          lineHeight: "1.8",
          color: "#ff7777",
          marginBottom: "18px"
        });

        const warning = document.createElement("p");
        warning.textContent = "Please check your choice carefully before confirming.";

        Object.assign(warning.style, {
          fontSize: "12px",
          color: "#ff5555",
          marginBottom: "14px"
        });

        const yesButton = makeButton("YES, I'M SURE", "#b42323");
        const noButton = makeButton("NO, GO BACK", "#334155");

        yesButton.addEventListener("click", () => {
          overlay.remove();
          resolve(choice);
        }, { once: true });

        noButton.addEventListener("click", () => showChoices());

        panel.append(title, description, warning, yesButton, noButton);
      }

      overlay.appendChild(panel);
      (document.body || document.documentElement).appendChild(overlay);
      showChoices();
    });
  }

  async function apiRequest(path, body, keepalive, timeoutMs) {
    const initData = getInitData();
    if (!initData) throw new Error("Telegram WebApp authentication is not available.");

    const controller = timeoutMs ? new AbortController() : null;
    const timeout = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
      const response = await fetch(API_BASE + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Init-Data": initData
        },
        body: JSON.stringify(body || {}),
        keepalive: !!keepalive,
        signal: controller ? controller.signal : undefined
      });

      let result = {};
      try { result = await response.json(); } catch (_) {}

      if (!response.ok || result.ok === false) {
        const error = new Error(result.error || ("Cloud request failed (" + response.status + ")"));
        error.status = response.status;
        error.code = result.code || "";
        error.cloudData = normalizeSaveData(result.gameData && result.gameData.localStorage);
        error.revision = Number.isSafeInteger(Number(result.revision)) ? Number(result.revision) : 0;
        error.fwgBalance = result.fwgBalance !== null && result.fwgBalance !== undefined &&
          Number.isSafeInteger(Number(result.fwgBalance)) ? Number(result.fwgBalance) : null;
        throw error;
      }

      return result;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async function postSave(data, expectedRevision, keepalive) {
    return apiRequest("/api/save", {
      expectedRevision,
      gameData: { localStorage: normalizeSaveData(data) }
    }, keepalive, 0);
  }

  function triggerReloadIfNeeded() {
    if (txInFlight) {
      pendingReloadAfterTx = true;
      return;
    }
    if (gameStarted) {
      console.warn("[FWG Cloud] Reloading to apply reconciled cloud save.");
      setTimeout(() => window.location.reload(), 150);
    } else {
      needsStartupReload = true;
    }
  }

  async function reconcileCloud(initialCloudData, initialRevision, initialLocalData, initialBaseData) {
    let cloudData = normalizeSaveData(initialCloudData);
    let cloudRevision = Number(initialRevision) || 0;
    let localData = normalizeSaveData(initialLocalData);
    let baseData = normalizeSaveData(initialBaseData || {});

    for (let attempt = 0; attempt < 6; attempt++) {
      const result = mergeSaveData(baseData, localData, cloudData);
      const merged = result.data;

      if (result.conflicts.length) {
        console.warn("[FWG Cloud] Save conflicts on keys:", result.conflicts);
        const choice = await showConflictDialog(result.conflicts.length);
        result.conflicts.forEach((key) => {
          putSlot(merged, key, getSlot(choice === "local" ? localData : cloudData, key));
        });
      }

      const mergedSnapshot = snapshotString(merged);
      const cloudSnapshot = snapshotString(cloudData);
      const localBeforeApply = snapshotString(collectLocalSave());

      if (mergedSnapshot !== cloudSnapshot) {
        try {
          const saved = await postSave(merged, cloudRevision, false);
          cloudRevision = Number(saved.revision);
          if (!Number.isSafeInteger(cloudRevision)) {
            throw new Error("Cloud server did not return a valid save revision.");
          }
        } catch (error) {
          if (error.status !== 409) throw error;
          console.warn("[FWG Cloud] 409 during reconcile; retrying with server state.");
          cloudData = normalizeSaveData(error.cloudData);
          cloudRevision = error.revision;
          localData = collectLocalSave();
          continue;
        }
      }

      revision = cloudRevision;
      restoreLocalSave(merged);
      lastPayload = mergedSnapshot;
      setMeta(mergedSnapshot);

      if (localBeforeApply !== mergedSnapshot) {
        triggerReloadIfNeeded();
      }
      return true;
    }

    throw new Error("Cloud save changed repeatedly. Sync paused to protect both copies.");
  }

  async function initializeCloudSave() {
    if (initializing) return false;
    initializing = true;

    try {
      if (!getInitData()) {
        console.info("[FWG Cloud] Telegram session not detected; local saves remain active.");
        return false;
      }

      const result = await apiRequest("/api/init", {}, false, 10000);
      const cloudData = normalizeSaveData(result.gameData && result.gameData.localStorage);
      const serverRevision = Number.isSafeInteger(Number(result.revision))
        ? Number(result.revision)
        : Number(result.gameData && result.gameData._fwgCloud && result.gameData._fwgCloud.revision) || 0;

      await reconcileCloud(
        cloudData,
        serverRevision,
        collectLocalSave(),
        readPreviousSnapshot() || {}
      );

      if (Number.isSafeInteger(Number(result.fwgBalance)) && Number(result.fwgBalance) >= 0) {
        publishFwgBalance(result.fwgBalance, result.gameSave);
      }

      lastPayload = snapshotString(collectLocalSave());
      setMeta(lastPayload);

      initialized = true;
      console.info("[FWG Cloud] Safe cloud save is ready. Revision:", revision);
      return true;
    } finally {
      initializing = false;
    }
  }

  function saveNow(keepalive) {
    if (!initialized || !getInitData()) return Promise.resolve(false);

    saveAgain = true;
    if (saveInFlight) return saveInFlight;

    saveInFlight = (async () => {
      do {
        saveAgain = false;
        const localData = collectLocalSave();
        const localSnapshot = snapshotString(localData);
        if (localSnapshot === lastPayload) continue;

        const baseData = readPreviousSnapshot() || {};
        try {
          const saved = await postSave(localData, revision, !!keepalive);
          const nextRevision = Number(saved.revision);
          if (!Number.isSafeInteger(nextRevision)) {
            throw new Error("Cloud server did not return a valid save revision.");
          }
          revision = nextRevision;

          if (Number.isSafeInteger(Number(saved.fwgBalance)) && Number(saved.fwgBalance) >= 0) {
            publishFwgBalance(saved.fwgBalance, saved.gameSave);
          }

          lastPayload = snapshotString(collectLocalSave());
          setMeta(lastPayload);
        } catch (error) {
          if (error.status !== 409) throw error;
          console.warn("[FWG Cloud] 409 during saveNow; reconciling.");
          await reconcileCloud(error.cloudData, error.revision, collectLocalSave(), baseData);
          lastPayload = snapshotString(collectLocalSave());
          setMeta(lastPayload);
        }
      } while (saveAgain || snapshotString(collectLocalSave()) !== lastPayload);

      return true;
    })().finally(() => {
      saveInFlight = null;
    });

    return saveInFlight;
  }

  async function purchaseFwg(itemId, requestId) {
    if (!initialized || !getInitData()) {
      throw new Error("The secure game session is not ready. Reopen the game and try again.");
    }

    clearTimeout(saveTimer);
    await saveNow(false);
    clearTimeout(saveTimer);

    txInFlight = true;
    pendingReloadAfterTx = false;

    const purchaseBody = {
      itemId: String(itemId || ""),
      requestId: String(requestId || "")
    };

    try {
      let result;
      try {
        result = await apiRequest("/api/fwg/shop-purchase", purchaseBody, false, 15000);
      } catch (error) {
        if (error.status !== 409 || error.code !== "FWG_CONFLICT" || !error.cloudData) {
          throw error;
        }

        console.warn("[FWG Cloud] 409 FWG_CONFLICT during purchase; reconciling before retry.");
        await reconcileCloud(
          error.cloudData,
          error.revision,
          collectLocalSave(),
          readPreviousSnapshot() || {}
        );

        result = await apiRequest("/api/fwg/shop-purchase", purchaseBody, false, 15000);
      }

      if (result.localStorage) {
        restoreLocalSave(normalizeSaveData(result.localStorage));
      }

      const balance = Number(result.fwgBalance);
      if (Number.isSafeInteger(balance) && balance >= 0) {
        publishFwgBalance(balance, result.gameSave);
      }

      const nextRevision = Number(result.revision);
      if (Number.isSafeInteger(nextRevision)) revision = nextRevision;

      lastPayload = snapshotString(collectLocalSave());
      setMeta(lastPayload);
      return result;
    } finally {
      txInFlight = false;
      if (pendingReloadAfterTx) {
        pendingReloadAfterTx = false;
        triggerReloadIfNeeded();
      }
    }
  }

  function scheduleSave() {
    if (!initialized || txInFlight) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveNow(false).catch((error) => {
        console.warn("[FWG Cloud] Save not synced; local copy is preserved.", error);
      });
    }, 1200);
  }

  Storage.prototype.setItem = function (key, value) {
    nativeSetItem.call(this, key, value);
    const name = String(key);
    if (this === localStorage && name.startsWith("fwg") && !META_KEYS.has(name)) {
      scheduleSave();
    }
  };

  Storage.prototype.removeItem = function (key) {
    nativeRemoveItem.call(this, key);
    const name = String(key);
    if (this === localStorage && name.startsWith("fwg") && !META_KEYS.has(name)) {
      scheduleSave();
    }
  };

  Storage.prototype.clear = function () {
    if (this !== localStorage) {
      nativeClear.call(this);
      return;
    }

    const previousSnapshot = nativeGetItem.call(localStorage, SNAPSHOT_KEY);
    const previousSync = nativeGetItem.call(localStorage, LAST_SYNC_KEY);
    nativeClear.call(localStorage);
    if (previousSnapshot !== null) {
      nativeSetItem.call(localStorage, SNAPSHOT_KEY, previousSnapshot);
    }
    if (previousSync !== null) {
      nativeSetItem.call(localStorage, LAST_SYNC_KEY, previousSync);
    }
    console.warn("[FWG Cloud] localStorage.clear() was kept local; cloud data was not deleted.");
  };

  const ready = initializeCloudSave().catch((error) => {
    console.warn("[FWG Cloud] Cloud sync unavailable; local save remains active.", error);
    return false;
  });

  const originalStartGame = window.startGame;
  if (typeof originalStartGame === "function") {
    window.startGame = async function () {
      await ready;
      if (needsStartupReload) {
        window.location.reload();
        return;
      }
      const result = await originalStartGame.apply(this, arguments);
      gameStarted = true;
      return result;
    };
  } else {
    console.warn("[FWG Cloud] startGame was not found. Check the script placement.");
  }

  window.addEventListener("online", () => {
    if (txInFlight) return;
    if (initialized) {
      saveNow(false).catch((error) => {
        console.warn("[FWG Cloud] Reconnect sync failed; local copy is preserved.", error);
      });
      return;
    }
    initializeCloudSave().then((ok) => {
      if (ok) initialized = true;
    }).catch((error) => console.warn("[FWG Cloud] Reconnect failed.", error));
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && !txInFlight) {
      saveNow(true).catch((error) => console.warn("[FWG Cloud] Background save failed.", error));
    }
  });

  window.addEventListener("pagehide", () => {
    if (!txInFlight) {
      saveNow(true).catch((error) => console.warn("[FWG Cloud] Final save failed.", error));
    }
  });

  window.FWGCloudSave = {
    sync: () => saveNow(false),
    purchaseFwg,
    ready,
    getStatus: () => ({ initialized, revision, pending: !!saveInFlight, txInFlight })
  };
})();
