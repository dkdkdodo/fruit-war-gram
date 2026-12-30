
(function () {
  "use strict";

  const CONFIG = {
    enabled: false,
    devKey: "FWG-DEV-9X4M-72QK",
    channelUsername: "FruitWarGram",
    supportUsername: "FWG_gam"
  };

  function hasDeveloperAccess() {
    const params = new URLSearchParams(window.location.search);
    return params.get("dev") === CONFIG.devKey;
  }

  function showMaintenance() {
    if (document.getElementById("fwg-maintenance-screen")) return;

    const style = document.createElement("style");
    style.textContent = `
      #fwg-maintenance-screen {
        position: fixed;
        inset: 0;
        z-index: 9999999;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: #000;
      }

      #fwg-maintenance-screen .fwg-art {
        position: relative;
        width: min(100vw, 56.25vh);
        height: min(100vh, 177.7778vw);
        flex: 0 0 auto;
      }

      #fwg-maintenance-screen img {
        width: 100%;
        height: 100%;
        display: block;
      }

      #fwg-maintenance-screen a {
        position: absolute;
        left: 8.5%;
        width: 83%;
        height: 7.5%;
        display: block;
        border-radius: 999px;
        background: transparent;
      }

      #fwg-maintenance-screen .community { top: 82.2%; }
      #fwg-maintenance-screen .support { top: 90.4%; }
    `;

    const screen = document.createElement("div");
    screen.id = "fwg-maintenance-screen";

    const art = document.createElement("div");
    art.className = "fwg-art";

    const img = document.createElement("img");
    img.src = "./maintenance-screen.png";
    img.alt = "Fruit War Gram is being updated";

    const community = document.createElement("a");
    community.className = "community";
    community.href = "https://t.me/" + CONFIG.channelUsername;
    community.target = "_blank";
    community.rel = "noopener noreferrer";
    community.setAttribute("aria-label", "Community");

    const support = document.createElement("a");
    support.className = "support";
    support.href = "https://t.me/" + CONFIG.supportUsername;
    support.target = "_blank";
    support.rel = "noopener noreferrer";
    support.setAttribute("aria-label", "Support");

    art.append(img, community, support);
    screen.appendChild(art);
    document.head.appendChild(style);
    document.body.appendChild(screen);
  }

  window.FWG_MAINTENANCE = {
    enabled: CONFIG.enabled,
    hasDeveloperAccess: hasDeveloperAccess,
    show: showMaintenance
  };
})();
