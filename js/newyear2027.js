(function () {
  "use strict";

  var STORAGE_KEY = "newyear2027_redpacket_opened";
  var PRODUCTION_URL = "https://magic-snail.tw/newyear2027";
  var SHARE_TEXT = "2027 羊羊得意！神奇蝸牛發紅包啦，快來領取你的新年好運！";
  var CLAW_LUCKY_HOME =
    "https://starbuckchiang.github.io/claw-lucky/claw-lucky-home.html";

  var packet = document.getElementById("nyPacket");
  var prize = document.getElementById("nyPrize");
  var sparks = document.getElementById("nySparks");
  var openBtn = document.getElementById("nyOpenBtn");
  var sendBtn = document.getElementById("nySendBtn");
  var downloadBtn = document.getElementById("nyDownloadBtn");
  var shareNative = document.getElementById("nyShareNative");
  var shareLine = document.getElementById("nyShareLine");
  var shareCopy = document.getElementById("nyShareCopy");
  var copyStatus = document.getElementById("nyCopyStatus");
  var robots = document.querySelector('meta[name="robots"]');

  function isProduction() {
    var host = location.hostname;
    return host === "magic-snail.tw" || host === "www.magic-snail.tw";
  }

  function campaignUrl() {
    if (isProduction()) return PRODUCTION_URL;
    return location.href.split("#")[0].split("?")[0];
  }

  function track(name, extra) {
    var payload = extra ? Object.assign({ event: name }, extra) : { event: name };
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push(payload);
    if (typeof window.gtag === "function") {
      window.gtag("event", name, extra || {});
    }
  }

  function setMeta(attr, key, value) {
    var node = document.querySelector("meta[" + attr + '="' + key + '"]');
    if (node) node.setAttribute("content", value);
  }

  function applySeo() {
    var url = campaignUrl();
    var image = new URL("./images/newyear2027/og-image.png", location.href).href;
    setMeta("property", "og:url", url);
    setMeta("property", "og:image", image);
    if (isProduction()) {
      if (robots) robots.setAttribute("content", "index,follow");
      var canonical = document.querySelector('link[rel="canonical"]');
      if (!canonical) {
        canonical = document.createElement("link");
        canonical.rel = "canonical";
        document.head.appendChild(canonical);
      }
      canonical.href = PRODUCTION_URL;
    } else if (robots) {
      robots.setAttribute("content", "noindex,nofollow");
    }
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function burstSparks() {
    if (!sparks || prefersReducedMotion()) return;
    sparks.innerHTML = "";
    var i;
    for (i = 0; i < 24; i += 1) {
      var spark = document.createElement("span");
      spark.className = "ny-spark";
      spark.style.setProperty("--x", Math.round(Math.random() * 180 - 90) + "px");
      spark.style.setProperty("--d", Math.round(480 + Math.random() * 520) + "ms");
      spark.style.setProperty("--c", Math.random() > 0.45 ? "#e8c547" : "#fff3b0");
      sparks.appendChild(spark);
    }
    window.setTimeout(function () {
      sparks.innerHTML = "";
    }, 1100);
  }

  function showPrize(animate) {
    if (packet) {
      packet.classList.add("is-open");
      packet.setAttribute("aria-expanded", "true");
    }
    if (prize) prize.hidden = false;
    if (openBtn) openBtn.hidden = true;
    if (animate) burstSparks();
  }

  function openPacket() {
    if (packet && packet.classList.contains("is-open")) return;
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch (err) {
      /* ignore quota / private mode */
    }
    track("newyear_open_redpacket");
    showPrize(true);
  }

  function restorePrize() {
    try {
      if (localStorage.getItem(STORAGE_KEY) === "1") showPrize(false);
    } catch (err) {
      /* ignore */
    }
  }

  function bindShare() {
    var url = campaignUrl();
    if (shareLine) {
      shareLine.href =
        "https://line.me/R/msg/text/?" + encodeURIComponent(SHARE_TEXT + "\n" + url);
    }

    if (shareNative) {
      if (navigator.share) {
        shareNative.hidden = false;
        shareNative.addEventListener("click", function () {
          track("newyear_share_click", { method: "native" });
          navigator.share({ title: document.title, text: SHARE_TEXT, url: url }).catch(function () {
            /* user cancel */
          });
        });
      } else {
        shareNative.hidden = true;
      }
    }

    if (shareCopy) {
      shareCopy.addEventListener("click", function () {
        track("newyear_share_click", { method: "copy" });
        var done = function () {
          if (copyStatus) copyStatus.textContent = "已複製活動連結";
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(done).catch(fallbackCopy);
        } else {
          fallbackCopy();
        }
        function fallbackCopy() {
          var input = document.createElement("textarea");
          input.value = url;
          document.body.appendChild(input);
          input.select();
          try {
            document.execCommand("copy");
            done();
          } catch (err) {
            if (copyStatus) copyStatus.textContent = url;
          }
          document.body.removeChild(input);
        }
      });
    }

    if (shareLine) {
      shareLine.addEventListener("click", function () {
        track("newyear_share_click", { method: "line" });
      });
    }
  }

  applySeo();
  track("newyear_page_view");
  restorePrize();
  bindShare();

  if (sendBtn) {
    sendBtn.href = CLAW_LUCKY_HOME;
    sendBtn.addEventListener("click", function () {
      track("newyear_send_redpacket_click");
    });
  }

  if (packet) packet.addEventListener("click", openPacket);
  if (openBtn) openBtn.addEventListener("click", openPacket);
  if (downloadBtn) {
    downloadBtn.addEventListener("click", function () {
      track("newyear_wallpaper_download");
    });
  }
})();
