/* AI 비서실 대시보드
 * - 세션 토큰은 sessionStorage 에만 둡니다(탭을 닫으면 사라짐).
 * - 프론트엔드에는 공용 키(RELAY_SHARED_KEY)를 절대 넣지 않습니다. config.js 의 두 값만 씁니다.
 */
(function () {
  "use strict";

  var cfg = window.AI_OFFICE_CONFIG || {};
  var RELAY_URL = String(cfg.RELAY_URL || "").trim().replace(/\/+$/, "");
  var CLIENT_ID = String(cfg.GOOGLE_CLIENT_ID || "").trim();

  var SESSION_KEY = "ai_office_session";
  var MODE_KEY = "ai_office_room_mode";
  var TURNS_KEY = "ai_office_room_turns";

  var POLL_ORDERS_MS = 25000;
  var POLL_ROOM_MS = 28000;

  var state = {
    session: null,
    tab: "orders",
    mode: "single",
    turns: 4,
    orders: new Map(),
    roomItems: [],
    acked: Object.create(null),
    hiddenUpToId: null,
    timer: null,
    lastErrorAt: 0,
    busy: false
  };

  // ------------------------------------------------------------------ 유틸
  function $(sel) {
    return document.querySelector(sel);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function show(node, visible) {
    if (!node) return;
    node.classList.toggle("hidden", !visible);
  }

  function toast(message) {
    var box = $("#toast");
    if (!box) return;
    box.textContent = message;
    show(box, true);
    window.clearTimeout(toast._t);
    toast._t = window.setTimeout(function () {
      show(box, false);
    }, 4500);
  }

  function reportError(message) {
    var now = Date.now();
    if (now - state.lastErrorAt < 8000) return;
    state.lastErrorAt = now;
    toast(message);
  }

  function timeLabel(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function sourceLabel(source) {
    return source === "pickle" ? "피클 AI" : "메타 뮤즈";
  }

  function sourceShort(source) {
    return source === "pickle" ? "피클AI" : "메타 뮤즈";
  }

  // `[자동 회의 n/N] 주제: ...` 머리말을 떼고 주제 원문만 남긴다.
  function parseTurn(text) {
    var raw = String(text || "");
    var cut = raw.indexOf("\n");
    var first = cut === -1 ? raw : raw.slice(0, cut);
    var rest = cut === -1 ? "" : raw.slice(cut + 1).trim();
    var m = first.match(/^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*(?:주제\s*:\s*)?([\s\S]*)$/);
    if (!m) return { isMeeting: false, body: raw.trim() };
    return {
      isMeeting: true,
      index: Number(m[1]),
      max: Number(m[2]),
      topic: (m[3] || "").trim(),
      rest: rest
    };
  }

  function questionText(item) {
    var parsed = parseTurn(item.message);
    if (!parsed.isMeeting) return parsed.body;
    // 1턴은 주제 원문(여러 줄이면 전문)을 보여 준다.
    return parsed.rest || parsed.topic;
  }

  // ------------------------------------------------------------------ 세션
  function readSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !data.token) return null;
      if (data.expiresAt && new Date(data.expiresAt).getTime() < Date.now()) return null;
      return data;
    } catch (err) {
      return null;
    }
  }

  function writeSession(data) {
    state.session = data;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(data));
    } catch (err) {
      /* 저장 실패해도 이번 탭에서는 계속 쓴다 */
    }
  }

  function clearSession() {
    state.session = null;
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (err) {
      /* noop */
    }
    state.orders = new Map();
    state.roomItems = [];
    state.acked = Object.create(null);
    state.hiddenUpToId = null;
  }

  // ------------------------------------------------------------------ API
  function ApiError(status, message) {
    this.status = status;
    this.message = message;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function api(path, options) {
    var opts = options || {};
    if (!RELAY_URL) {
      return Promise.reject(new ApiError(0, "config.js 의 RELAY_URL 이 비어 있습니다."));
    }
    var headers = { "Content-Type": "application/json" };
    if (state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }
    return fetch(RELAY_URL + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body
    })
      .catch(function () {
        throw new ApiError(0, "서버에 연결하지 못했습니다. 무료 플랜은 첫 요청에 30~60초 걸릴 수 있어요.");
      })
      .then(function (res) {
        if (res.status === 401) {
          signOut("세션이 만료됐습니다. 다시 로그인해 주세요.");
          throw new ApiError(401, "로그인이 필요합니다.");
        }
        return res.text().then(function (text) {
          var data = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch (err) {
              data = null;
            }
          }
          if (!res.ok) {
            var detail = data && (data.detail || data.message);
            if (Array.isArray(detail)) detail = detail.map(function (d) { return d.msg || ""; }).join(", ");
            if (res.status === 429) detail = "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.";
            throw new ApiError(res.status, detail || "HTTP " + res.status);
          }
          return data;
        });
      });
  }

  function ackItems(ids) {
    var fresh = (ids || []).filter(function (id) {
      return id && !state.acked[id];
    });
    if (!fresh.length) return Promise.resolve();
    fresh.forEach(function (id) {
      state.acked[id] = true;
    });
    return api("/api/muse-chat/ack", { method: "POST", body: JSON.stringify({ ids: fresh }) }).catch(function () {
      fresh.forEach(function (id) {
        delete state.acked[id];
      });
    });
  }

  // ------------------------------------------------------------------ 로그인
  var googleTries = 0;

  function initGoogle() {
    var note = $("#login-note");
    if (!CLIENT_ID) {
      if (note) {
        note.textContent =
          "config.js 의 GOOGLE_CLIENT_ID 를 채우면 로그인이 켜집니다. (Google Cloud Console > OAuth 2.0 웹 클라이언트 ID)";
        note.classList.remove("error");
      }
      return;
    }
    if (!(window.google && window.google.accounts && window.google.accounts.id)) {
      googleTries += 1;
      if (googleTries < 40) window.setTimeout(initGoogle, 400);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onCredential,
      auto_select: false,
      cancel_on_tap_outside: true
    });
    var target = $("#gsi-button");
    if (target && !target.childElementCount) {
      window.google.accounts.id.renderButton(target, {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        width: 280
      });
    }
  }

  function onCredential(response) {
    var note = $("#login-note");
    if (!response || !response.credential) {
      if (note) note.textContent = "Google 로그인 응답을 받지 못했습니다.";
      return;
    }
    if (note) {
      note.textContent = "로그인 확인 중…";
      note.classList.remove("error");
    }
    fetch(RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential })
    })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch (err) {
            data = null;
          }
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .then(function (out) {
        if (!out.ok || !out.data || !out.data.session_token) {
          var detail = (out.data && out.data.detail) || "로그인에 실패했습니다.";
          if (out.status === 403) detail = "이 Google 계정은 허용 목록에 없습니다(ALLOWED_EMAILS).";
          if (note) {
            note.textContent = detail;
            note.classList.add("error");
          }
          return;
        }
        writeSession({
          token: out.data.session_token,
          email: out.data.email,
          expiresAt: out.data.expires_at
        });
        enterApp();
      })
      .catch(function () {
        if (note) {
          note.textContent = "서버에 연결하지 못했습니다. RELAY_URL 을 확인해 주세요.";
          note.classList.add("error");
        }
      });
  }

  function showLogin(message) {
    stopPolling();
    show($("#app-screen"), false);
    show($("#login-screen"), true);
    var note = $("#login-note");
    if (note) {
      note.classList.remove("error");
      note.textContent = "";
    }
    if (message) {
      if (note) {
        note.textContent = message;
        note.classList.add("error");
      }
    } else if (!RELAY_URL) {
      if (note) {
        note.textContent = "config.js 의 RELAY_URL 을 채워 주세요. (Render 서비스 주소)";
      }
    }
    initGoogle();
  }

  function signOut(message) {
    clearSession();
    if (window.google && window.google.accounts) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (err) {
        /* noop */
      }
    }
    showLogin(message || "");
  }

  function enterApp() {
    show($("#login-screen"), false);
    show($("#app-screen"), true);
    var who = $("#who-email");
    if (who) who.textContent = (state.session && state.session.email) || "";
    switchTab(state.tab || "orders");
  }

  // ------------------------------------------------------------------ 탭
  function switchTab(tab) {
    state.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === tab);
    });
    show($("#tab-orders"), tab === "orders");
    show($("#tab-room"), tab === "room");
    stopPolling();
    if (tab === "orders") {
      loadOrdersHistory().then(pollOrders);
      state.timer = window.setInterval(function () {
        if (!document.hidden) pollOrders();
      }, POLL_ORDERS_MS);
    } else {
      pollRoom();
      state.timer = window.setInterval(function () {
        if (!document.hidden) pollRoom();
      }, POLL_ROOM_MS);
    }
  }

  function stopPolling() {
    if (state.timer) {
      window.clearInterval(state.timer);
      state.timer = null;
    }
  }

  // ------------------------------------------------------------------ 지시 탭
  function loadOrdersHistory() {
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        (data.items || []).forEach(function (item) {
          if (item.meeting_id) return; // 회의는 채팅방에서 본다
          state.orders.set(item.id, item);
        });
        renderOrders();
      })
      .catch(function (err) {
        reportError(err.message);
      });
  }

  function pollOrders() {
    if (!state.session) return Promise.resolve();
    return api("/api/muse-chat/replies?unacked=true&limit=100")
      .then(function (data) {
        var ids = [];
        (data.items || []).forEach(function (item) {
          if (item.meeting_id) return; // 회의 턴은 채팅방 몫
          var known = state.orders.get(item.id);
          state.orders.set(item.id, known ? Object.assign({}, known, item) : item);
          ids.push(item.id);
        });
        if (ids.length) {
          renderOrders();
          return ackItems(ids);
        }
      })
      .catch(function (err) {
        reportError(err.message);
      });
  }

  function renderOrders() {
    var feed = $("#order-feed");
    if (!feed) return;
    feed.textContent = "";

    var items = Array.from(state.orders.values());
    items.sort(function (a, b) {
      var ka = (a.created_at || "") + "|" + String(a.turn_index || 0);
      var kb = (b.created_at || "") + "|" + String(b.turn_index || 0);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

    if (!items.length) {
      feed.appendChild(el("p", "hint", "아직 지시가 없습니다. 위에 한 가지를 적어 보내 보세요."));
      return;
    }

    items
      .slice()
      .reverse()
      .forEach(function (item) {
        var card = el("article", "card");
        var head = el("div", "card-head");
        head.appendChild(el("span", "src " + (item.source || "pickle"), sourceLabel(item.source)));
        head.appendChild(el("span", "when", timeLabel(item.created_at)));
        card.appendChild(head);

        card.appendChild(el("p", "q", questionText(item)));

        var answer = el("div", "a" + (item.reply ? "" : " waiting"));
        answer.textContent = item.reply ? item.reply : "답변 대기 중…";
        card.appendChild(answer);
        feed.appendChild(card);
      });
  }

  function sendOrder(event) {
    event.preventDefault();
    var input = $("#order-input");
    if (!input || state.busy) return;
    var text = input.value.trim();
    if (!text) return;

    var target = document.querySelector('input[name="target"]:checked');
    var source = target ? target.value : "pickle";

    state.busy = true;
    var button = $("#order-form .send");
    if (button) button.disabled = true;

    api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message: text, meeting_turns: 1, source: source })
    })
      .then(function (data) {
        if (data && data.item) {
          state.orders.set(data.item.id, data.item);
          renderOrders();
        }
        input.value = "";
        toast(sourceLabel(source) + "에게 전달했습니다. 답변은 25초 안에 확인됩니다.");
      })
      .catch(function (err) {
        toast(err.message);
      })
      .then(function () {
        state.busy = false;
        if (button) button.disabled = false;
      });
  }

  // ------------------------------------------------------------------ 채팅방
  function sortRoom(items) {
    return items.slice().sort(function (a, b) {
      var ka = (a.created_at || "") + "|" + String(a.turn_index || 0).padStart(2, "0");
      var kb = (b.created_at || "") + "|" + String(b.turn_index || 0).padStart(2, "0");
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  }

  function pollRoom() {
    if (!state.session) return Promise.resolve();
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.roomItems = sortRoom(data.items || []);
        renderRoom();
        var ids = state.roomItems
          .filter(function (item) {
            return item.status === "done" && !item.acked;
          })
          .map(function (item) {
            return item.id;
          });
        if (ids.length) {
          state.roomItems.forEach(function (item) {
            if (ids.indexOf(item.id) !== -1) item.acked = true;
          });
          return ackItems(ids);
        }
      })
      .catch(function (err) {
        reportError(err.message);
      });
  }

  function appendMessage(feed, opts) {
    var row = el("div", "msg " + (opts.mine ? "mine" : opts.source === "pickle" ? "pickle" : "muse"));
    row.appendChild(el("div", "avatar", opts.mine ? "나" : opts.source === "pickle" ? "피" : "뮤"));
    var body = el("div", "msg-body");
    body.appendChild(el("div", "name", opts.name));
    var bubble = el("div", "bubble" + (opts.waiting ? " waiting" : ""));
    if (opts.text) bubble.appendChild(el("p", null, opts.text));
    if (opts.waiting) bubble.appendChild(el("span", "typing", "답변 대기 중…"));
    body.appendChild(bubble);
    row.appendChild(body);
    feed.appendChild(row);
  }

  function appendBadge(feed, text) {
    var row = el("div", "badge-row");
    row.appendChild(el("span", "badge", text));
    feed.appendChild(row);
  }

  function renderRoom() {
    var feed = $("#room-feed");
    if (!feed) return;
    var nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;

    var items = state.roomItems;
    var start = 0;
    if (state.hiddenUpToId) {
      for (var i = 0; i < items.length; i += 1) {
        if (items[i].id === state.hiddenUpToId) {
          start = i + 1;
          break;
        }
      }
    }
    var visible = items.slice(start);

    feed.textContent = "";
    if (!visible.length) {
      feed.appendChild(
        el(
          "p",
          "chat-empty",
          "아직 대화가 없습니다.\n아래에서 💬 1회 질문 또는 🤝 자동 회의를 골라 보내 보세요."
        )
      );
      return;
    }

    visible.forEach(function (item) {
      var parsed = parseTurn(item.message);
      var turnIndex = Number(item.turn_index || 1);
      var maxTurns = Number(item.max_turns || 1);

      if (item.meeting_id && turnIndex >= 2) {
        // 2턴 이후 중계문은 말풍선 대신 가운데 한 줄 배지로 접는다.
        var target = sourceShort(item.source);
        appendBadge(
          feed,
          "🤝 회의 " +
            turnIndex +
            "/" +
            maxTurns +
            " · " +
            target +
            (item.status === "done" ? " 답변" : "에게 전달 중")
        );
      } else {
        appendMessage(feed, {
          mine: true,
          name: "나" + (item.meeting_id ? " · 회의 " + turnIndex + "/" + maxTurns : ""),
          text: parsed.isMeeting ? parsed.rest || parsed.topic : parsed.body
        });
      }

      if (item.reply) {
        appendMessage(feed, {
          mine: false,
          source: item.source,
          name: sourceLabel(item.source) + (item.replied_at ? " · " + timeLabel(item.replied_at) : ""),
          text: item.reply
        });
      } else {
        appendMessage(feed, {
          mine: false,
          source: item.source,
          name: sourceLabel(item.source),
          text: "",
          waiting: true
        });
      }
    });

    if (nearBottom) feed.scrollTop = feed.scrollHeight;
  }

  function sendRoom(event) {
    event.preventDefault();
    var input = $("#room-input");
    if (!input || state.busy) return;
    var text = input.value.trim();
    if (!text) return;

    var meeting = state.mode === "meeting";
    var payload = {
      message: text,
      meeting_turns: meeting ? state.turns : 1
    };
    if (!meeting) payload.source = "pickle";

    state.busy = true;
    var button = $("#room-form .send");
    if (button) button.disabled = true;

    api("/api/muse-chat/send", { method: "POST", body: JSON.stringify(payload) })
      .then(function () {
        input.value = "";
        if (meeting) toast("자동 회의를 시작했습니다. " + state.turns + "턴 · 메타 뮤즈부터 시작합니다.");
        return pollRoom();
      })
      .catch(function (err) {
        toast(err.message);
      })
      .then(function () {
        state.busy = false;
        if (button) button.disabled = false;
      });
  }

  // ------------------------------------------------------------------ 모드·정리
  function applyModeUI() {
    Array.prototype.forEach.call(document.querySelectorAll(".mode"), function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-mode") === state.mode);
    });
    show($("#turn-pills"), state.mode === "meeting");
    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (btn) {
      btn.classList.toggle("active", Number(btn.getAttribute("data-turns")) === state.turns);
    });
    var input = $("#room-input");
    if (input) {
      input.placeholder =
        state.mode === "meeting" ? "회의 주제를 적어 주세요 (최대 " + state.turns + "턴)" : "피클 AI에게 한 번 물어보기";
    }
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    try {
      sessionStorage.setItem(MODE_KEY, state.mode);
    } catch (err) {
      /* noop */
    }
    applyModeUI();
  }

  function setTurns(turns) {
    state.turns = [4, 6, 8].indexOf(Number(turns)) !== -1 ? Number(turns) : 4;
    try {
      sessionStorage.setItem(TURNS_KEY, String(state.turns));
    } catch (err) {
      /* noop */
    }
    applyModeUI();
  }

  function toggleTidy() {
    var button = $("#toggle-tidy");
    if (state.hiddenUpToId) {
      state.hiddenUpToId = null;
      if (button) button.textContent = "🧹정리";
    } else {
      var visible = state.roomItems;
      if (visible.length) {
        state.hiddenUpToId = visible[visible.length - 1].id;
      }
      if (button) button.textContent = "↩️되돌리기";
    }
    renderRoom();
    var feed = $("#room-feed");
    if (feed) feed.scrollTop = feed.scrollHeight;
  }

  // ------------------------------------------------------------------ 이벤트
  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (btn) {
      btn.addEventListener("click", function () {
        switchTab(btn.getAttribute("data-tab"));
      });
    });

    var orderForm = $("#order-form");
    if (orderForm) orderForm.addEventListener("submit", sendOrder);

    var roomForm = $("#room-form");
    if (roomForm) roomForm.addEventListener("submit", sendRoom);

    Array.prototype.forEach.call(document.querySelectorAll(".mode"), function (btn) {
      btn.addEventListener("click", function () {
        setMode(btn.getAttribute("data-mode"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (btn) {
      btn.addEventListener("click", function () {
        setTurns(btn.getAttribute("data-turns"));
      });
    });

    var tidy = $("#toggle-tidy");
    if (tidy) tidy.addEventListener("click", toggleTidy);

    var logout = $("#logout");
    if (logout)
      logout.addEventListener("click", function () {
        signOut("");
      });

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) stopPolling();
      else if (state.session) switchTab(state.tab);
    });
  }

  // ------------------------------------------------------------------ 시작
  function start() {
    // 저장된 선택 복원 (sessionStorage)
    try {
      var savedMode = sessionStorage.getItem(MODE_KEY);
      if (savedMode === "meeting" || savedMode === "single") state.mode = savedMode;
      var savedTurns = Number(sessionStorage.getItem(TURNS_KEY));
      if ([4, 6, 8].indexOf(savedTurns) !== -1) state.turns = savedTurns;
    } catch (err) {
      /* noop */
    }

    bindEvents();
    applyModeUI();

    var saved = readSession();
    if (saved && RELAY_URL && CLIENT_ID) {
      state.session = saved;
      enterApp();
    } else {
      showLogin("");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
