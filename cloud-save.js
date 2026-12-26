/* Fruit War Gram - Cloud Save */
(function () {
  "use strict";

  const API_BASE =
    "https://fruit-war-gram-api.kokcity48.workers.dev";

  const SNAPSHOT_KEY = "fwgCloudSnapshot";
  const LAST_SYNC_KEY = "fwgCloudLastSync";

  const META_KEYS = new Set([
    SNAPSHOT_KEY,
    LAST_SYNC_KEY
  ]);

  const nativeSetItem = Storage.prototype.setItem;
  const nativeRemoveItem = Storage.prototype.removeItem;
  const nativeClear = Storage.prototype.clear;

  let suppressChanges = false;
  let saveTimer = null;
  let lastPayload = "";
  let initialized = false;

  function getInitData() {
    return window.Telegram &&
      window.Telegram.WebApp &&
      typeof window.Telegram.WebApp.initData === "string"
      ? window.Telegram.WebApp.initData
      : "";
  }

  function sortedObject(value) {
    const result = {};

    Object.keys(value || {})
      .sort()
      .forEach((key) => {
        result[key] = value[key];
      });

    return result;
  }

  function collectLocalSave() {
    const data = {};

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);

      if (
        key &&
        key.startsWith("fwg") &&
        !META_KEYS.has(key)
      ) {
        data[key] = localStorage.getItem(key);
      }
    }

    return sortedObject(data);
  }

  function snapshotString(data) {
    return JSON.stringify(sortedObject(data));
  }

  async function request(path, body, keepalive) {
    const initData = getInitData();

    if (!initData) {
      throw new Error(
        "Telegram WebApp authentication is not available."
      );
    }

    const response = await fetch(API_BASE + path, {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Init-Data": initData
      },

      body: JSON.stringify(body || {}),
      keepalive: !!keepalive
    });

    let result = {};

    try {
      result = await response.json();
    } catch (_) {}

    if (!response.ok || result.ok === false) {
      throw new Error(
        result.error ||
        ("Cloud request failed (" + response.status + ")")
      );
    }

    return result;
  }

  function setMeta(snapshot) {
    suppressChanges = true;

    try {
      nativeSetItem.call(
        localStorage,
        SNAPSHOT_KEY,
        snapshot
      );

      nativeSetItem.call(
        localStorage,
        LAST_SYNC_KEY,
        new Date().toISOString()
      );
    } finally {
      suppressChanges = false;
    }
  }

  function restoreCloudSave(cloudData) {
    const wanted = sortedObject(cloudData);

    suppressChanges = true;

    try {
      const oldKeys = [];

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);

        if (
          key &&
          key.startsWith("fwg") &&
          !META_KEYS.has(key)
        ) {
          oldKeys.push(key);
        }
      }

      oldKeys.forEach((key) => {
        if (
          !Object.prototype.hasOwnProperty.call(
            wanted,
            key
          )
        ) {
          nativeRemoveItem.call(localStorage, key);
        }
      });

      Object.keys(wanted).forEach((key) => {
        nativeSetItem.call(
          localStorage,
          key,
          String(wanted[key])
        );
      });

    } finally {
      suppressChanges = false;
    }

    setMeta(snapshotString(wanted));
  }
    async function saveNow(keepalive) {
    if (!initialized || !getInitData()) return;

    const localData = collectLocalSave();
    const currentSnapshot = snapshotString(localData);

    if (currentSnapshot === lastPayload) return;

    await request(
      "/api/save",
      {
        gameData: {
          localStorage: localData
        }
      },
      keepalive
    );

    lastPayload = currentSnapshot;

    setMeta(currentSnapshot);

    console.info("[FWG Cloud] Save synced.");
  }

  function scheduleSave() {
    if (suppressChanges || !initialized) return;

    clearTimeout(saveTimer);

    saveTimer = setTimeout(() => {
      saveNow(false).catch((error) => {
        console.warn(
          "[FWG Cloud] Save will retry after the next game change.",
          error
        );
      });
    }, 1200);
  }

  async function initializeCloudSave() {
    const initData = getInitData();

    if (!initData) {
      console.info(
        "[FWG Cloud] Telegram session not detected; local saves remain active."
      );

      return;
    }

    const controller = new AbortController();

    const timeout = setTimeout(() => {
      controller.abort();
    }, 8000);

    try {
      const response = await fetch(
        API_BASE + "/api/init",
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
            "X-Telegram-Init-Data": initData
          },

          body: "{}",
          signal: controller.signal
        }
      );

      let result = {};

      try {
        result = await response.json();
      } catch (_) {}

      if (!response.ok || !result.ok) {
        throw new Error(
          result.error ||
          ("Cloud init failed (" + response.status + ")")
        );
      }

      const cloudData =
        result.gameData &&
        result.gameData.localStorage &&
        typeof result.gameData.localStorage === "object" &&
        !Array.isArray(result.gameData.localStorage)
          ? sortedObject(result.gameData.localStorage)
          : {};

      const localData = collectLocalSave();

      const hasCloud =
        Object.keys(cloudData).length > 0;

      const hasLocal =
        Object.keys(localData).length > 0;

      const previousSnapshot =
        localStorage.getItem(SNAPSHOT_KEY);

      const localChangedSinceLastSync =
        !!previousSnapshot &&
        snapshotString(localData) !== previousSnapshot;

      if (
        hasCloud &&
        (
          !hasLocal ||
          (
            previousSnapshot &&
            !localChangedSinceLastSync
          )
        )
      ) {
        restoreCloudSave(cloudData);

        lastPayload = snapshotString(cloudData);

        console.info(
          "[FWG Cloud] Cloud save restored."
        );

      } else if (hasLocal) {
        initialized = true;

        await saveNow(false);

      } else if (hasCloud) {
        restoreCloudSave(cloudData);

        lastPayload = snapshotString(cloudData);

      } else {
        setMeta(snapshotString({}));

        lastPayload = snapshotString({});
      }

      initialized = true;

      if (!localStorage.getItem(SNAPSHOT_KEY)) {
        setMeta(
          snapshotString(collectLocalSave())
        );
      }

      console.info(
        "[FWG Cloud] Cloud save is ready."
      );

    } finally {
      clearTimeout(timeout);
    }
  }
    Storage.prototype.setItem = function (key, value) {
    nativeSetItem.call(this, key, value);

    if (
      this === localStorage &&
      String(key).startsWith("fwg") &&
      !META_KEYS.has(String(key))
    ) {
      scheduleSave();
    }
  };

  Storage.prototype.removeItem = function (key) {
    nativeRemoveItem.call(this, key);

    if (
      this === localStorage &&
      String(key).startsWith("fwg") &&
      !META_KEYS.has(String(key))
    ) {
      scheduleSave();
    }
  };

  Storage.prototype.clear = function () {
    const isLocal = this === localStorage;

    nativeClear.call(this);

    if (isLocal) {
      scheduleSave();
    }
  };

  const ready = initializeCloudSave().catch((error) => {
    console.warn(
      "[FWG Cloud] Cloud sync unavailable; continuing with local save.",
      error
    );
  });

  const originalStartGame = window.startGame;

  if (typeof originalStartGame === "function") {
    window.startGame = async function () {
      await ready;

      return originalStartGame.apply(
        this,
        arguments
      );
    };

  } else {
    console.warn(
      "[FWG Cloud] startGame was not found. Check the script placement."
    );
  }

  window.addEventListener("pagehide", () => {
    saveNow(true).catch((error) => {
      console.warn(
        "[FWG Cloud] Final save did not complete.",
        error
      );
    });
  });

  window.FWGCloudSave = {
    sync: () => saveNow(false),
    ready
  };

})();
