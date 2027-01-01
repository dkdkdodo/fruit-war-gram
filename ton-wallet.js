/* Fruit War Gram — TON deposit / withdraw */
(function () {
  "use strict";

  const API_BASE = "https://fruit-war-gram-api.kokcity48.workers.dev";
  const MANIFEST_URL = "https://dkdkdodo.github.io/fruit-war-gram/tonconnect-manifest.json";
  const HOT_WALLET = "UQCFveACEBeaSypp9SzAuwtYThN98IUHQN3KHVq_a6trT13g";
  const TWA_RETURN = "https://t.me/FruitWarBot/app";
  const MIN_TON = 0.2;
  const WITHDRAW_FEE = 0.05;

  let tonConnectUI = null;
  let connectedTonAddress = null;
  let busy = false;

  if (typeof gameSave === "undefined") window.gameSave = {};
  if (typeof gameSave.tonBalance !== "number") gameSave.tonBalance = 0;

  function toast(text) {
    if (typeof message === "function") message(text);
    else alert(text);
  }

  function shortAddress(addr) {
    if (!addr) return "-";
    return addr.slice(0, 6) + "..." + addr.slice(-4);
  }

  function getInitData() {
    return window.Telegram && window.Telegram.WebApp &&
      typeof window.Telegram.WebApp.initData === "string"
      ? window.Telegram.WebApp.initData
      : "";
  }

  async function api(path, body) {
    const initData = getInitData();
    if (!initData) throw new Error("Open the game inside Telegram.");
    const response = await fetch(API_BASE + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Init-Data": initData
      },
      body: JSON.stringify(body || {})
    });
    let result = {};
    try { result = await response.json(); } catch (_) {}
    if (!response.ok || result.ok === false) {
      throw new Error(result.error || ("Request failed (" + response.status + ")"));
    }
    return result;
  }

  function updateTonBalanceUI() {
    const balance = Number(gameSave.tonBalance || 0);
    const text = balance.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") || "0";
    const main = document.getElementById("tonBalance");
    const profile = document.getElementById("profileTonBalance");
    const large = document.getElementById("gameTonBalanceLarge");
    if (main) main.textContent = text;
    if (profile) profile.textContent = text;
    if (large) large.textContent = text;
  }

  function showConnectedUI(address) {
    connectedTonAddress = address;
    const off = document.getElementById("tonConnectSection");
    const on = document.getElementById("tonConnectedSection");
    const label = document.getElementById("connectedWalletAddress");
    if (off) off.style.display = "none";
    if (on) on.style.display = "block";
    if (label) label.textContent = shortAddress(address);
    updateTonBalanceUI();
  }

  function showDisconnectedUI() {
    connectedTonAddress = null;
    const off = document.getElementById("tonConnectSection");
    const on = document.getElementById("tonConnectedSection");
    if (off) off.style.display = "block";
    if (on) on.style.display = "none";
  }

  async function refreshTonState() {
    try {
      const state = await api("/api/ton/state", {});
      gameSave.tonBalance = Number(state.balanceTon) || 0;
      updateTonBalanceUI();
      if (state.walletAddress) showConnectedUI(state.walletAddress);
      return state;
    } catch (error) {
      console.warn("[TON] state", error);
      return null;
    }
  }

  function textCommentBoc(text) {
    if (!window.tonBeginCell) throw new Error("TON library is not loaded yet.");
    return window.tonBeginCell()
      .storeUint(0, 32)
      .storeStringTail(text)
      .endCell()
      .toBoc()
      .toString("base64");
  }

  function closeModal() {
    const node = document.getElementById("tonActionModal");
    if (node) node.remove();
  }

  function openModal(title, html, onReady) {
    closeModal();
    const overlay = document.createElement("div");
    overlay.id = "tonActionModal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.82);display:flex;align-items:flex-end;justify-content:center;padding:16px;";
    overlay.innerHTML =
      '<div style="width:100%;max-width:420px;background:#101820;border:1px solid #3b4a60;border-radius:18px;padding:18px;color:#fff;font-family:Arial,sans-serif;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">' +
      '<strong style="font-size:16px;">' + title + '</strong>' +
      '<button type="button" id="tonModalClose" style="border:0;background:#243040;color:#fff;border-radius:8px;padding:6px 10px;">Close</button>' +
      '</div>' + html + '</div>';
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeModal();
    });
    document.body.appendChild(overlay);
    document.getElementById("tonModalClose").onclick = closeModal;
    if (onReady) onReady();
  }

  async function initTonConnect() {
    if (!window.TON_CONNECT_UI) {
      console.error("TON Connect UI not loaded");
      return;
    }
    tonConnectUI = new TON_CONNECT_UI.TonConnectUI({
      manifestUrl: MANIFEST_URL,
      buttonRootId: "tonConnectButton",
      actionsConfiguration: { twaReturnUrl: TWA_RETURN }
    });

    tonConnectUI.onStatusChange(async (wallet) => {
      if (wallet && wallet.account) {
        showConnectedUI(wallet.account.address);
        try {
          await api("/api/ton/link", { walletAddress: wallet.account.address });
        } catch (error) {
          toast(error.message);
        }
        refreshTonState();
      } else {
        showDisconnectedUI();
      }
    });

    if (tonConnectUI.wallet && tonConnectUI.wallet.account) {
      showConnectedUI(tonConnectUI.wallet.account.address);
    }
    refreshTonState();
  }

  function disconnectTonWallet() {
    if (tonConnectUI) tonConnectUI.disconnect();
    showDisconnectedUI();
  }

  function openDeposit() {
    if (!connectedTonAddress) return toast("Connect your wallet first.");
    openModal("Deposit TON",
      '<p style="color:#cbd5e1;font-size:13px;line-height:1.7;">Minimum ' + MIN_TON + ' TON. No deposit fee. Balance is credited only after blockchain confirmation.</p>' +
      '<input id="depositAmount" type="number" min="0.2" step="0.01" value="0.2" style="width:100%;margin-top:10px;padding:12px;border-radius:10px;border:1px solid #3b4a60;background:#0b1118;color:#fff;">' +
      '<button id="depositGo" class="gold-button" style="margin-top:12px;">Pay with wallet</button>' +
      '<p id="depositStatus" style="margin-top:10px;font-size:13px;color:#9fd0ff;"></p>',
      () => {
        document.getElementById("depositGo").onclick = submitDeposit;
      }
    );
  }

  async function submitDeposit() {
    if (busy) return;
    const amount = Number(document.getElementById("depositAmount").value);
    const status = document.getElementById("depositStatus");
    if (!Number.isFinite(amount) || amount < MIN_TON) {
      status.textContent = "Minimum deposit is " + MIN_TON + " TON.";
      return;
    }
    busy = true;
    try {
      status.textContent = "Creating request...";
      const created = await api("/api/ton/deposit/create", { amountTon: amount });
      status.textContent = "Confirm in your wallet...";
      await tonConnectUI.sendTransaction({
        validUntil: Math.floor(Date.now() / 1000) + 300,
        messages: [{
          address: HOT_WALLET,
          amount: String(created.amountNano),
          payload: textCommentBoc(created.comment)
        }]
      });
      status.textContent = "Transaction sent. Checking blockchain...";
      await waitForDeposit(created.depositId, status);
    } catch (error) {
      status.textContent = error.message || "Deposit cancelled.";
    } finally {
      busy = false;
    }
  }

function openDeposit() {
  if (!connectedTonAddress) return toast("Connect your wallet first.");
  openModal("Deposit TON",
    '<p style="color:#cbd5e1;font-size:13px;line-height:1.7;">Minimum ' + MIN_TON + ' TON. No deposit fee. Balance is credited only after blockchain confirmation.</p>' +
    '<p style="font-size:12px;color:#9fd0ff;margin-top:8px;">Your connected wallet:<br><strong style="font-size:13px;color:#fff;">' + shortAddress(connectedTonAddress) + '</strong></p>' +
    '<input id="depositAmount" type="number" min="0.2" step="0.01" value="0.2" style="width:100%;margin-top:10px;padding:12px;border-radius:10px;border:1px solid #3b4a60;background:#0b1118;color:#fff;">' +
    '<button id="depositGo" class="gold-button" style="margin-top:12px;">Pay with wallet</button>' +
    '<p id="depositStatus" style="margin-top:10px;font-size:13px;color:#9fd0ff;"></p>',
    () => {
      document.getElementById("depositGo").onclick = submitDeposit;
    }
  );
}

function openWithdraw() {
  if (!connectedTonAddress) return toast("Connect your wallet first.");
  openModal("Withdraw TON",
    '<p style="color:#cbd5e1;font-size:13px;line-height:1.7;">Minimum ' + MIN_TON + ' TON. Each withdrawal has a ' + WITHDRAW_FEE + ' TON fee deducted from the amount. Payout within 24 hours.</p>' +
    '<p style="font-size:12px;color:#9fd0ff;margin-top:8px;">Payout will be sent to your connected wallet:<br><strong style="font-size:13px;color:#fff;">' + shortAddress(connectedTonAddress) + '</strong></p>' +
    '<p style="font-size:12px;">Balance: ' + (Number(gameSave.tonBalance) || 0) + ' TON</p>' +
    '<input id="withdrawAmount" type="number" min="0.2" step="0.01" value="0.2" style="width:100%;margin-top:10px;padding:12px;border-radius:10px;border:1px solid #3b4a60;background:#0b1118;color:#fff;">' +
    '<button id="withdrawGo" class="gold-button" style="margin-top:12px;">Request withdraw</button>' +
    '<p id="withdrawStatus" style="margin-top:10px;font-size:13px;color:#9fd0ff;"></p>',
    () => {
      document.getElementById("withdrawGo").onclick = submitWithdraw;
    }
  );
}

  async function submitWithdraw() {
    if (busy) return;
    const amount = Number(document.getElementById("withdrawAmount").value);
    const status = document.getElementById("withdrawStatus");
    if (!Number.isFinite(amount) || amount < MIN_TON) {
      status.textContent = "Minimum withdrawal is " + MIN_TON + " TON.";
      return;
    }
    if (amount - WITHDRAW_FEE <= 0) {
      status.textContent = "Amount after fee must be greater than zero.";
      return;
    }
    busy = true;
    try {
      status.textContent = "Submitting...";
      const result = await api("/api/ton/withdraw", { amountTon: amount });
      gameSave.tonBalance = Number(result.balanceTon) || 0;
      updateTonBalanceUI();
      status.textContent = "Submitted. Net payout: " + result.netTon + " TON. Confirmation will be sent in Telegram.";
      toast("Withdrawal submitted.");
    } catch (error) {
      status.textContent = error.message || "Withdrawal failed.";
    } finally {
      busy = false;
    }
  }

  window.openDeposit = openDeposit;
  window.openWithdraw = openWithdraw;
  window.disconnectTonWallet = disconnectTonWallet;
  window.updateTonBalanceUI = updateTonBalanceUI;

  function boot() {
    updateTonBalanceUI();
    initTonConnect();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    setTimeout(boot, 400);
  }
})();
