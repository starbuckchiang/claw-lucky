(function () {
  "use strict";

  const Faq = window.SupportDemoFaq;
  const MODEL_SRC = "./assets/models/lucky-egg.glb";
  const PREVIEW_SRC = "./images/support/lucky-egg-preview.jpg?v=eggposter3";
  const MODEL_VIEWER_SRC =
    "https://cdn.jsdelivr.net/npm/@google/model-viewer@4.1.0/dist/model-viewer.min.js";

  const launcher = document.getElementById("eggLauncher");
  const panel = document.getElementById("eggPanel");
  const closeBtn = document.getElementById("eggClose");
  const stage = document.getElementById("eggStage");
  const logEl = document.getElementById("eggLog");
  const chipsEl = document.getElementById("eggChips");
  const form = document.getElementById("eggForm");
  const input = document.getElementById("eggInput");
  const failToggle = document.getElementById("eggFail3dToggle");

  let panelOpen = false;
  let modelAttempted = false;
  let modelViewerLoaded = null;
  let viewer = null;
  let orbitBound = false;
  let viewportBound = false;
  let speech = null;
  let modelLoadTimer = null;

  function assetUrl(relativePath) {
    try {
      return new URL(relativePath, window.location.href).href;
    } catch (err) {
      return relativePath;
    }
  }

  function clearModelLoadTimer() {
    if (modelLoadTimer) {
      clearTimeout(modelLoadTimer);
      modelLoadTimer = null;
    }
  }

  function appendStagePoster() {
    let img = stage.querySelector(":scope > .egg-stage-poster");
    if (!img) {
      img = document.createElement("img");
      img.className = "egg-stage-poster";
      img.alt = "蛋頭先生預覽圖：黃色帽子、紫色領結、綠色四葉幸運草徽章，站在展示底座上";
      img.decoding = "async";
      stage.insertBefore(img, stage.firstChild);
    }
    if (img.getAttribute("src") !== PREVIEW_SRC) img.src = PREVIEW_SRC;
    return img;
  }

  function fail3dRequested() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("fail3d") === "1") return true;
    return Boolean(failToggle && failToggle.checked);
  }

  function setLauncherExpanded(open) {
    launcher.setAttribute("aria-expanded", open ? "true" : "false");
    panel.hidden = !open;
    panel.classList.toggle("is-open", open);
    document.body.classList.toggle("egg-support-open", open);
  }

  function sandboxHeaders() {
    const headers = { "Content-Type": "application/json" };
    const cfg = window.SupportDemoTts || {};
    if (cfg.anonKey) {
      headers.Authorization = "Bearer " + cfg.anonKey;
      headers.apikey = cfg.anonKey;
    }
    return headers;
  }

  function useLocalApi(kind) {
    const params = new URLSearchParams(window.location.search);
    return params.get(kind) === "local" || params.get("api") === "local";
  }

  function ttsRequest(speechId, signal) {
    const cfg = window.SupportDemoTts || {};
    const url = !useLocalApi("tts") && cfg.url ? cfg.url : "./api/support-tts";
    return fetch(url, {
      method: "POST",
      headers: sandboxHeaders(),
      body: JSON.stringify({ id: speechId }),
      signal: signal
    });
  }

  function ragRequest(query, signal) {
    const cfg = window.SupportDemoTts || {};
    const url = !useLocalApi("rag") && cfg.ragUrl ? cfg.ragUrl : "./api/support-rag";
    return fetch(url, {
      method: "POST",
      headers: sandboxHeaders(),
      body: JSON.stringify({ query: query }),
      signal: signal
    });
  }

  function resetSpeakButtons() {
    logEl.querySelectorAll(".egg-speak").forEach(function (btn) {
      btn.classList.remove("is-playing");
      btn.textContent = "朗讀";
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", "朗讀這則回覆");
    });
  }

  function stopSpeak() {
    const active = speech;
    speech = null;
    if (active) {
      active.controller.abort();
      active.audio.pause();
      if (active.url) URL.revokeObjectURL(active.url);
    }
    resetSpeakButtons();
  }

  function showSpeakHint(item, message) {
    let hint = item.querySelector(".egg-speak-hint");
    if (!hint) {
      hint = document.createElement("p");
      hint.className = "egg-speak-hint";
      item.appendChild(hint);
    }
    hint.textContent = message;
  }

  async function speakReply(item, button, speechId) {
    if (speech && speech.item === item) {
      stopSpeak();
      return;
    }
    stopSpeak();
    const active = { item, controller: new AbortController(), audio: new Audio(), url: null };
    speech = active;
    button.classList.add("is-playing");
    button.textContent = "取消朗讀";
    button.setAttribute("aria-label", "取消朗讀");
    button.setAttribute("aria-pressed", "true");
    showSpeakHint(item, "正在產生 AI 語音…");
    try {
      const response = await ttsRequest(speechId, active.controller.signal);
      if (!response.ok) throw new Error("Speech request failed");
      const blob = await response.blob();
      if (speech !== active) return;
      active.url = URL.createObjectURL(blob);
      active.audio.src = active.url;
      active.audio.onended = () => {
        if (speech === active) stopSpeak();
      };
      active.audio.onerror = () => {
        if (speech !== active) return;
        stopSpeak();
        showSpeakHint(item, "語音播放失敗，請重試。");
      };
      showSpeakHint(item, "AI 合成語音");
      button.textContent = "停止";
      button.setAttribute("aria-label", "停止朗讀");
      try {
        await active.audio.play();
      } catch (error) {
        if (error.name !== "NotAllowedError") throw error;
        if (speech !== active) return;
        button.textContent = "播放 AI 語音";
        button.setAttribute("aria-label", "播放 AI 語音");
        button.setAttribute("aria-pressed", "false");
        showSpeakHint(item, "語音已備妥，請點播放。");
        button.addEventListener("click", async function playReady(event) {
          if (speech !== active) return;
          event.stopImmediatePropagation();
          try {
            await active.audio.play();
            if (speech !== active) return;
            button.textContent = "停止";
            button.setAttribute("aria-label", "停止朗讀");
            button.setAttribute("aria-pressed", "true");
            showSpeakHint(item, "AI 合成語音");
          } catch {
            if (speech !== active) return;
            stopSpeak();
            showSpeakHint(item, "語音播放失敗，請重試。");
          }
        }, { capture: true, once: true, signal: active.controller.signal });
      }
    } catch {
      if (speech !== active) return;
      stopSpeak();
      showSpeakHint(item, "語音暫時無法使用，請稍後重試。");
    }
  }

  function appendMessage(role, payload, speechId) {
    const item = document.createElement("article");
    item.className = "egg-msg egg-msg--" + role;

    const bar = document.createElement("div");
    bar.className = "egg-msg-bar";
    const who = document.createElement("p");
    who.className = "egg-msg-who";
    who.textContent = role === "user" ? "你" : "蛋頭先生";
    bar.appendChild(who);

    if (role === "agent" && speechId) {
      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "egg-speak";
      speakBtn.textContent = "朗讀";
      speakBtn.setAttribute("aria-pressed", "false");
      speakBtn.setAttribute("aria-label", "朗讀這則回覆");
      speakBtn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        speakReply(item, speakBtn, speechId);
      });
      bar.appendChild(speakBtn);
    }

    item.appendChild(bar);

    const title = payload.title ? String(payload.title) : "";
    if (title) {
      const heading = document.createElement("h3");
      heading.className = "egg-msg-title";
      heading.textContent = title;
      item.appendChild(heading);
    }

    (payload.paragraphs || []).forEach(function (text) {
      const p = document.createElement("p");
      p.textContent = text;
      item.appendChild(p);
    });

    if (payload.links && payload.links.length) {
      const list = document.createElement("p");
      list.className = "egg-msg-links";
      payload.links.forEach(function (link, index) {
        if (index) list.appendChild(document.createTextNode(" · "));
        const a = document.createElement("a");
        a.href = link.href;
        a.textContent = link.label;
        list.appendChild(a);
      });
      item.appendChild(list);
    }

    if (payload.cite) {
      const cite = document.createElement("p");
      cite.className = "egg-msg-cite";
      cite.textContent = "來源：" + payload.cite;
      item.appendChild(cite);
    }

    logEl.appendChild(item);
    item.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" });
  }

  function greet() {
    appendMessage("agent", Faq.GREET, "greet");
  }

  function renderChips() {
    chipsEl.replaceChildren();
    Faq.TOPICS.forEach(function (topic) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "egg-chip";
      btn.textContent = topic.label;
      btn.addEventListener("click", function () {
        ask(topic.label, { forceId: topic.id });
      });
      chipsEl.appendChild(btn);
    });
  }

  function approvedSpeechId(payload, suggested) {
    const approved = suggested ? Faq.getApprovedSpeech(suggested) : null;
    if (approved && Faq.speechText(approved) === Faq.speechText(payload)) return suggested;
    const map = Faq.approvedSpeechMap();
    const ids = Object.keys(map);
    for (let i = 0; i < ids.length; i += 1) {
      if (Faq.speechText(map[ids[i]]) === Faq.speechText(payload)) return ids[i];
    }
    return null;
  }

  function replyLocal(query, options) {
    if (options && options.forceId) {
      const topic = Faq.findTopic(options.forceId);
      if (topic) return { kind: "single", topics: [topic] };
    }
    return Faq.match(query);
  }

  function renderLocalResult(result) {
    if (result.kind === "split-shipping") {
      appendMessage("agent", Faq.SPLIT_SHIPPING_INTRO, "split-shipping-intro");
      result.topics.forEach(function (topic) {
        appendMessage("agent", topic.answer, topic.id);
      });
      return;
    }
    if (result.kind === "single" && result.topics[0]) {
      appendMessage("agent", result.topics[0].answer, result.topics[0].id);
      return;
    }
    appendMessage("agent", result.answer || Faq.UNKNOWN);
  }

  function ragFallback() {
    return {
      title: "知識庫暫時無法使用",
      paragraphs: [
        "這題的知識庫暫時連不上。請改點上方快捷問題，文字 FAQ 與朗讀仍可使用。",
        "也可以寫信到 " + Faq.CONTACT_EMAIL + "，或致電 " + Faq.CONTACT_PHONE + "。"
      ],
      links: [
        { href: "./subscription.html", label: "訂閱方案" },
        { href: "./orders.html", label: "查看我的訂單" }
      ]
    };
  }

  async function askRag(text) {
    try {
      const response = await ragRequest(text);
      if (!response.ok) throw new Error("rag");
      const body = await response.json();
      if (!body || !body.ok || !body.answer) throw new Error("rag");
      const speechId = approvedSpeechId(body.answer, body.speechId);
      appendMessage("agent", body.answer, speechId);
    } catch (_err) {
      const local = replyLocal(text);
      if (local.kind === "split-shipping" || local.kind === "single") {
        renderLocalResult(local);
        return;
      }
      appendMessage("agent", ragFallback());
    }
  }

  function ask(query, options) {
    const text = String(query || "").trim();
    if (!text) return;
    appendMessage("user", { paragraphs: [text] });
    if (options && options.forceId) {
      renderLocalResult(replyLocal(text, options));
      return;
    }
    askRag(text);
  }

  function showPreview(reason) {
    clearModelLoadTimer();
    stage.classList.remove("is-model-ready");
    if (viewer && viewer.parentNode) viewer.remove();
    viewer = null;
    appendStagePoster();
    let note = stage.querySelector(":scope > .egg-stage-status");
    if (!note) {
      note = document.createElement("p");
      note.className = "egg-stage-status";
      stage.appendChild(note);
    }
    note.textContent = reason || "3D 模型無法載入，改顯示角色預覽圖。文字客服仍可使用。";
  }

  function showLoading() {
    clearModelLoadTimer();
    stage.classList.remove("is-model-ready");
    appendStagePoster();
    let status = stage.querySelector(":scope > .egg-stage-status");
    if (!status) {
      status = document.createElement("p");
      status.className = "egg-stage-status";
      stage.appendChild(status);
    }
    status.textContent = "正在載入蛋頭先生…";
  }

  function loadModelViewerScript() {
    if (customElements.get("model-viewer")) {
      return Promise.resolve();
    }
    if (modelViewerLoaded) return modelViewerLoaded;
    modelViewerLoaded = import(MODEL_VIEWER_SRC).then(function () {
      return customElements.whenDefined("model-viewer");
    });
    return modelViewerLoaded;
  }

  function siteHeaderHeight() {
    const header = document.querySelector(".site-header");
    return header ? Math.ceil(header.getBoundingClientRect().height) : 64;
  }

  function applyViewportBox() {
    if (!panel) return;
    const vv = window.visualViewport;
    const keyboardOpen = Boolean(
      panelOpen && vv && window.innerHeight - vv.height > 80
    );
    document.body.classList.toggle("egg-keyboard-open", keyboardOpen);
    if (!panelOpen) {
      panel.style.top = "";
      panel.style.height = "";
      panel.style.bottom = "";
      panel.style.maxHeight = "";
      return;
    }
    if (keyboardOpen) {
      const top = Math.max(8, Math.round(vv.offsetTop + 8));
      const height = Math.max(240, Math.round(vv.height - 16));
      panel.style.top = top + "px";
      panel.style.height = height + "px";
      panel.style.bottom = "auto";
      panel.style.maxHeight = height + "px";
    } else {
      const top = Math.max(12, siteHeaderHeight() + 8);
      panel.style.top = top + "px";
      panel.style.height = "";
      panel.style.bottom = "";
      panel.style.maxHeight = "";
    }
  }

  function bindViewport() {
    if (viewportBound) return;
    viewportBound = true;
    window.addEventListener("resize", applyViewportBox);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", applyViewportBox);
      window.visualViewport.addEventListener("scroll", applyViewportBox);
    }
  }

  function frameModel() {
    if (!viewer) return;
    try {
      viewer.cameraTarget = "0m 1.15m 0m";
      viewer.fieldOfView = "36deg";
      viewer.cameraOrbit = "20deg 78deg 8.2m";
      if (typeof viewer.jumpCameraToGoal === "function") viewer.jumpCameraToGoal();
    } catch (err) {
      /* framing is best-effort */
    }
  }

  function bindStageOrbit() {
    if (orbitBound) return;
    orbitBound = true;
    let dragging = false;
    let lastX = 0;
    stage.addEventListener("pointerdown", function (event) {
      if (!viewer || event.button) return;
      dragging = true;
      lastX = event.clientX;
      try {
        stage.setPointerCapture(event.pointerId);
      } catch (err) {
        /* ignore */
      }
    });
    stage.addEventListener("pointermove", function (event) {
      if (!dragging || !viewer || typeof viewer.getCameraOrbit !== "function") return;
      const dx = event.clientX - lastX;
      lastX = event.clientX;
      const orbit = viewer.getCameraOrbit();
      const theta = (orbit.theta * 180) / Math.PI + dx * 0.45;
      const phi = (orbit.phi * 180) / Math.PI;
      viewer.cameraOrbit = theta + "deg " + phi + "deg " + orbit.radius + "m";
      if (typeof viewer.jumpCameraToGoal === "function") viewer.jumpCameraToGoal();
    });
    function stopDrag() {
      dragging = false;
    }
    stage.addEventListener("pointerup", stopDrag);
    stage.addEventListener("pointercancel", stopDrag);
  }

  function mountViewer() {
    const src = fail3dRequested()
      ? assetUrl("./assets/models/missing-lucky-egg.glb")
      : assetUrl(MODEL_SRC);
    stage.classList.remove("is-model-ready");
    appendStagePoster();
    stage.querySelectorAll("model-viewer, .egg-model").forEach(function (node) {
      node.remove();
    });
    const mounted = document.createElement("model-viewer");
    mounted.setAttribute("src", src);
    mounted.setAttribute("alt", "可拖曳旋轉的蛋頭先生 3D 模型");
    mounted.setAttribute("touch-action", "none");
    mounted.setAttribute("interaction-prompt", "none");
    mounted.setAttribute("shadow-intensity", "0.85");
    mounted.setAttribute("exposure", "0.95");
    mounted.setAttribute("camera-orbit", "20deg 78deg 8.2m");
    mounted.setAttribute("camera-target", "0m 1.15m 0m");
    mounted.setAttribute("field-of-view", "36deg");
    mounted.setAttribute("min-field-of-view", "24deg");
    mounted.setAttribute("max-field-of-view", "48deg");
    mounted.setAttribute("min-camera-orbit", "auto 50deg auto");
    mounted.setAttribute("max-camera-orbit", "auto 100deg auto");
    mounted.setAttribute("disable-zoom", "");
    mounted.setAttribute("loading", "eager");
    mounted.className = "egg-model is-pending";
    mounted.style.width = "100%";
    mounted.style.height = "100%";
    mounted.style.pointerEvents = "none";
    mounted.addEventListener("error", function () {
      if (viewer !== mounted) return;
      showPreview("3D 模型載入失敗，改顯示角色預覽圖。文字客服仍可使用。");
    });
    mounted.addEventListener("load", function () {
      if (viewer !== mounted) return;
      clearModelLoadTimer();
      frameModel();
      mounted.classList.remove("is-pending");
      stage.classList.add("is-model-ready");
      const status = stage.querySelector(":scope > .egg-stage-status");
      if (status) status.remove();
    });
    viewer = mounted;
    stage.appendChild(mounted);
    bindStageOrbit();
    clearModelLoadTimer();
    modelLoadTimer = setTimeout(function () {
      if (viewer !== mounted || stage.classList.contains("is-model-ready")) return;
      showPreview("3D 模型載入較慢，先顯示角色預覽圖。文字客服仍可使用。");
    }, 20000);
  }

  function loadCharacter() {
    if (modelAttempted && viewer && !fail3dRequested()) return;
    modelAttempted = true;
    showLoading();
    clearModelLoadTimer();
    modelLoadTimer = setTimeout(function () {
      if (stage.classList.contains("is-model-ready")) return;
      showPreview("3D 模型載入較慢，先顯示角色預覽圖。文字客服仍可使用。");
    }, 20000);
    loadModelViewerScript()
      .then(mountViewer)
      .catch(function () {
        showPreview("3D 檢視元件無法載入，改顯示角色預覽圖。文字客服仍可使用。");
      });
  }

  function openPanel() {
    if (panelOpen) return;
    panelOpen = true;
    setLauncherExpanded(true);
    appendStagePoster();
    if (!logEl.childElementCount) greet();
    loadCharacter();
    bindViewport();
    applyViewportBox();
    window.requestAnimationFrame(function () {
      if (input && window.matchMedia("(min-width: 700px)").matches) input.focus();
    });
  }

  function closePanel() {
    if (!panelOpen) return;
    panelOpen = false;
    stopSpeak();
    setLauncherExpanded(false);
    applyViewportBox();
    launcher.focus();
  }

  function togglePanel() {
    if (panelOpen) closePanel();
    else openPanel();
  }

  if (!launcher || !panel || !closeBtn || !stage || !logEl || !chipsEl || !form || !input) {
    return;
  }

  launcher.addEventListener("click", togglePanel);
  closeBtn.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    closePanel();
  });

  document.querySelectorAll("[data-open-egg-support]").forEach(function (el) {
    if (el === launcher) return;
    el.addEventListener("click", function (event) {
      event.preventDefault();
      openPanel();
    });
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && panelOpen) closePanel();
  });

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    const value = input.value;
    input.value = "";
    ask(value);
  });

  if (failToggle) {
    failToggle.addEventListener("change", function () {
      modelAttempted = false;
      if (panelOpen) loadCharacter();
    });
  }

  renderChips();
  setLauncherExpanded(false);

  window.SupportEgg = {
    open: openPanel,
    close: closePanel,
    toggle: togglePanel
  };
})();
