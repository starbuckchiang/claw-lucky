(function () {
  "use strict";

  const Faq = window.SupportDemoFaq;
  const MODEL_SRC = "./assets/models/lucky-egg.glb";
  const PREVIEW_SRC = "./images/support/lucky-egg-preview.jpg?v=hat1";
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
  let speakingItem = null;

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

  function replyPlainText(payload) {
    const parts = [];
    if (payload.title) parts.push(String(payload.title));
    (payload.paragraphs || []).forEach(function (text) {
      parts.push(String(text));
    });
    if (payload.links && payload.links.length) {
      payload.links.forEach(function (link) {
        if (link.label) parts.push(String(link.label));
      });
    }
    return parts
      .map(function (part) {
        return String(part).replace(/[。．.]+$/g, "").trim();
      })
      .filter(Boolean)
      .join("。");
  }

  function pickZhTwVoice() {
    const synth = window.speechSynthesis;
    if (!synth || typeof synth.getVoices !== "function") return null;
    const voices = synth.getVoices() || [];
    const score = function (voice) {
      const lang = String(voice.lang || "").toLowerCase().replace(/_/g, "-");
      if (lang === "zh-tw") return 0;
      if (lang.indexOf("zh-hant") === 0) return 1;
      if (lang === "zh-hk") return 2;
      if (lang.indexOf("zh") === 0) return 3;
      return 9;
    };
    return voices
      .filter(function (voice) {
        return score(voice) < 9;
      })
      .sort(function (a, b) {
        return score(a) - score(b);
      })[0] || null;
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
    speakingItem = null;
    const synth = window.speechSynthesis;
    if (synth) {
      try {
        synth.cancel();
      } catch (err) {
        /* ignore */
      }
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

  function startUtterance(item, button, text, voice) {
    const synth = window.speechSynthesis;
    const Utterance = window.SpeechSynthesisUtterance;
    if (!synth || typeof Utterance !== "function") {
      showSpeakHint(item, "這個瀏覽器沒有語音合成，文字回覆仍可看。");
      return;
    }
    const utter = new Utterance(text);
    utter.lang = (voice && voice.lang) || "zh-TW";
    if (voice) utter.voice = voice;
    utter.onend = function () {
      if (speakingItem === item) stopSpeak();
    };
    utter.onerror = function () {
      if (speakingItem === item) stopSpeak();
    };
    speakingItem = item;
    button.classList.add("is-playing");
    button.textContent = "停止";
    button.setAttribute("aria-pressed", "true");
    button.setAttribute("aria-label", "停止朗讀");
    synth.speak(utter);
  }

  function speakReply(item, button, text) {
    const synth = window.speechSynthesis;
    if (!synth) {
      showSpeakHint(item, "這個瀏覽器沒有語音合成，文字回覆仍可看。");
      return;
    }
    if (button.classList.contains("is-playing")) {
      stopSpeak();
      return;
    }
    stopSpeak();

    const begin = function () {
      const voice = pickZhTwVoice();
      const voices = typeof synth.getVoices === "function" ? synth.getVoices() || [] : [];
      if (!voice) {
        showSpeakHint(
          item,
          voices.length
            ? "沒有可用的中文語音，文字回覆仍可看。"
            : "這個瀏覽器沒有語音合成，文字回覆仍可看。"
        );
        return;
      }
      startUtterance(item, button, text, voice);
    };

    if ((synth.getVoices() || []).length) {
      begin();
      return;
    }
    const onVoices = function () {
      synth.removeEventListener("voiceschanged", onVoices);
      begin();
    };
    synth.addEventListener("voiceschanged", onVoices);
    window.setTimeout(function () {
      synth.removeEventListener("voiceschanged", onVoices);
      if (!button.classList.contains("is-playing")) begin();
    }, 500);
  }

  function appendMessage(role, payload) {
    const item = document.createElement("article");
    item.className = "egg-msg egg-msg--" + role;

    const bar = document.createElement("div");
    bar.className = "egg-msg-bar";
    const who = document.createElement("p");
    who.className = "egg-msg-who";
    who.textContent = role === "user" ? "你" : "蛋頭先生";
    bar.appendChild(who);

    if (role === "agent") {
      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "egg-speak";
      speakBtn.textContent = "朗讀";
      speakBtn.setAttribute("aria-pressed", "false");
      speakBtn.setAttribute("aria-label", "朗讀這則回覆");
      speakBtn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        speakReply(item, speakBtn, replyPlainText(payload));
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

    logEl.appendChild(item);
    item.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" });
  }

  function greet() {
    appendMessage("agent", {
      title: "嗨，我是蛋頭先生",
      paragraphs: [
        "這是本機 FAQ 客服 Demo，沒有接 AI、語音或新的後端。點快捷問題，或自己打字。",
        "費用與政策只回答 repo 裡寫得到的正式文案。首購贈品運費和商城運費會分開說明。"
      ]
    });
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

  function replyFor(query, options) {
    if (options && options.forceId) {
      const topic = Faq.findTopic(options.forceId);
      if (topic) return { kind: "single", topics: [topic] };
    }
    return Faq.match(query);
  }

  function ask(query, options) {
    const text = String(query || "").trim();
    if (!text) return;
    appendMessage("user", { paragraphs: [text] });

    const result = replyFor(text, options);
    if (result.kind === "split-shipping") {
      appendMessage("agent", {
        title: "運費要分成兩種來看",
        paragraphs: ["repo 裡首購贈品運費和商城運費是兩筆不同規則，我分開回答，不互相套用。"]
      });
      result.topics.forEach(function (topic) {
        appendMessage("agent", topic.answer);
      });
      return;
    }
    if (result.kind === "single" && result.topics[0]) {
      appendMessage("agent", result.topics[0].answer);
      return;
    }
    appendMessage("agent", result.answer || Faq.UNKNOWN);
  }

  function showPreview(reason) {
    stage.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "egg-fallback";
    const img = document.createElement("img");
    img.src = PREVIEW_SRC;
    img.alt = "蛋頭先生預覽圖：黃色帽子、紫色領結、綠色四葉幸運草徽章，站在展示底座上";
    const note = document.createElement("p");
    note.className = "egg-fallback-note";
    note.textContent = reason || "3D 模型無法載入，改顯示角色預覽圖。文字客服仍可使用。";
    wrap.appendChild(img);
    wrap.appendChild(note);
    stage.appendChild(wrap);
    viewer = null;
  }

  function showLoading() {
    stage.replaceChildren();
    const status = document.createElement("p");
    status.className = "egg-stage-status";
    status.textContent = "正在載入蛋頭先生…";
    stage.appendChild(status);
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
    const src = fail3dRequested() ? "./assets/models/missing-lucky-egg.glb" : MODEL_SRC;
    viewer = document.createElement("model-viewer");
    viewer.setAttribute("src", src);
    viewer.setAttribute("alt", "可拖曳旋轉的蛋頭先生 3D 模型");
    viewer.setAttribute("touch-action", "none");
    viewer.setAttribute("interaction-prompt", "none");
    viewer.setAttribute("shadow-intensity", "0.85");
    viewer.setAttribute("exposure", "0.95");
    viewer.setAttribute("camera-orbit", "20deg 78deg 8.2m");
    viewer.setAttribute("camera-target", "0m 1.15m 0m");
    viewer.setAttribute("field-of-view", "36deg");
    viewer.setAttribute("min-field-of-view", "24deg");
    viewer.setAttribute("max-field-of-view", "48deg");
    viewer.setAttribute("min-camera-orbit", "auto 50deg auto");
    viewer.setAttribute("max-camera-orbit", "auto 100deg auto");
    viewer.setAttribute("disable-zoom", "");
    viewer.setAttribute("poster", PREVIEW_SRC);
    viewer.setAttribute("loading", "eager");
    viewer.setAttribute("reveal", "auto");
    viewer.className = "egg-model";
    viewer.style.width = "100%";
    viewer.style.height = "100%";
    viewer.style.pointerEvents = "none";
    viewer.addEventListener("error", function () {
      showPreview("3D 模型載入失敗，改顯示角色預覽圖。文字客服仍可使用。");
    });
    viewer.addEventListener("load", frameModel);
    stage.replaceChildren(viewer);
    bindStageOrbit();
  }

  function loadCharacter() {
    if (modelAttempted && viewer && !fail3dRequested()) return;
    modelAttempted = true;
    showLoading();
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

  launcher.addEventListener("click", togglePanel);
  closeBtn.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    closePanel();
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
})();
