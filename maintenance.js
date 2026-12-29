
/* Fruit War Gram - Maintenance Mode */
(function () {
  "use strict";

  const CONFIG = {
    enabled: false,

    channelUsername: "FruitWarGram",

    supportUsername: "YOUR_SUPPORT_ID",

    title: "FRUIT WAR GRAM",
    heading: "GAME IS UPDATING",
    message: "We are improving your game experience.",
    warning: "Please do not enter the game until the update is complete."
  };

  function showMaintenance() {
    if (document.getElementById("fwg-maintenance-screen")) return;

    const support = CONFIG.supportUsername.replace(/^@/, "");
    const supportReady = support && support !== "YOUR_SUPPORT_ID";

    const style = document.createElement("style");

    style.textContent = `
      #fwg-maintenance-screen {
        position: fixed;
        inset: 0;
        z-index: 999999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 22px;
        overflow: auto;
        background:
          linear-gradient(
            rgba(3, 8, 20, .76),
            rgba(3, 8, 20, .91)
          ),
          url("./loading.jpg") center / cover no-repeat;
        font-family: Arial, sans-serif;
        color: white;
        text-align: center;
      }

      #fwg-maintenance-screen .maintenance-card {
        width: 100%;
        max-width: 390px;
        padding: 30px 22px;
        border: 1px solid #ffffff35;
        border-radius: 22px;
        background: rgba(8, 16, 32, .78);
        box-shadow: 0 15px 50px #0009;
        backdrop-filter: blur(9px);
      }

      #fwg-maintenance-screen .maintenance-tag {
        display: inline-block;
        padding: 8px 13px;
        border-radius: 30px;
        background: #d9770630;
        border: 1px solid #f59e0b;
        color: #ffc46b;
        font-size: 11px;
        font-weight: bold;
        letter-spacing: 1.5px;
      }

      #fwg-maintenance-screen h1 {
        margin: 22px 0 12px;
        font-size: 25px;
        font-weight: 900;
        color: #ffffff;
      }

      #fwg-maintenance-screen h2 {
        margin-bottom: 15px;
        font-size: 19px;
        color: #ffc46b;
      }

      #fwg-maintenance-screen p {
        margin: 12px 0;
        color: #e0e8f5;
        font-size: 14px;
        line-height: 1.7;
      }

      #fwg-maintenance-screen .maintenance-warning {
        margin-top: 20px;
        padding: 13px;
        border-radius: 12px;
        background: #f59e0b18;
        border: 1px solid #f59e0b55;
        color: #ffe0aa;
        font-size: 13px;
        line-height: 1.7;
      }

      #fwg-maintenance-screen .maintenance-link {
        display: block;
        margin-top: 13px;
        padding: 13px;
        border-radius: 12px;
        background: #172b49;
        border: 1px solid #4774a8;
        color: #9ed5ff;
        text-decoration: none;
        font-size: 14px;
        font-weight: bold;
      }
    `;

    const screen = document.createElement("div");
    screen.id = "fwg-maintenance-screen";

    screen.innerHTML = `
      <div class="maintenance-card">
        <div class="maintenance-tag">MAINTENANCE MODE</div>

        <h1>${CONFIG.title}</h1>

        <h2>${CONFIG.heading}</h2>

        <p>${CONFIG.message}</p>

        <div class="maintenance-warning">
          ${CONFIG.warning}
        </div>

        <a
          class="maintenance-link"
          href="https://t.me/${CONFIG.channelUsername}"
          target="_blank"
          rel="noopener"
        >
          OFFICIAL CHANNEL<br>
          @${CONFIG.channelUsername}
        </a>

        ${supportReady ? `
          <a
            class="maintenance-link"
            href="https://t.me/${support}"
            target="_blank"
            rel="noopener"
          >
            SUPPORT<br>@${support}
          </a>
        ` : ""}
      </div>
    `;

    document.head.appendChild(style);
    document.body.appendChild(screen);
  }

  window.FWG_MAINTENANCE = {
    enabled: CONFIG.enabled,
    show: showMaintenance
  };
})();
