/* Runs inside the hidden test frame, before the site's own code (site-check.ts). Uses the site like a visitor: opens
   it, fills its forms, presses its buttons, and reports each step. Nothing it does leaves the frame: anything the
   site tries to send, open, play or save is answered here instead. */
(function (cfg) {
  var issues = [], did = { pressed: 0, forms: 0 }, at = "", mute = false, index = 0, effects = 0;
  var send = parent.postMessage.bind(parent), later = window.setTimeout.bind(window);
  function tell(done) {
    send({ ogCheck: cfg.token, issues: issues.slice(0, 12), did: did, index: index, done: !!done }, "*");
  }
  function add(text) {
    if (mute || /ResizeObserver loop/.test(text)) return;
    text = (at + text).slice(0, 300);
    if (issues.indexOf(text) < 0) issues.push(text);
  }

  // What goes wrong.
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (t && t !== window && t.tagName) {
      var src = t.getAttribute("src") || t.getAttribute("href") || "";
      if (src && !/^(https?:|\/\/|data:|blob:)/i.test(src)) add("The " + (t.tagName === "IMG" ? "picture" : "file") + ' "' + src + "\" doesn't exist, so it can't load.");
      return;
    }
    add(e.message + (e.lineno && !at ? " (line " + e.lineno + ")" : ""));
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    add("Unhandled promise: " + ((e.reason && e.reason.message) || e.reason));
  });
  var err = console.error;
  console.error = function () {
    add(Array.prototype.map.call(arguments, function (a) { return (a && a.message) || String(a); }).join(" "));
    err.apply(console, arguments);
  };

  // Nothing leaves the frame. A made-up answer can confuse the site, so that press isn't judged.
  function faked() { effects++; mute = true; }
  function say(name, value) {
    try { window[name] = function () { effects++; return value; }; } catch (e) { /* locked */ }
  }
  say("alert"); say("confirm", true); say("prompt", "Test"); say("print"); say("open", null);
  var fetch0 = window.fetch;
  if (fetch0) window.fetch = function (u, o) {
    effects++;
    var m = String((o && o.method) || (u && u.method) || "GET").toUpperCase();
    if (m === "GET" || m === "HEAD") return fetch0.apply(window, arguments);
    faked();
    return Promise.resolve(new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }));
  };
  var X = window.XMLHttpRequest && XMLHttpRequest.prototype;
  if (X) {
    var open0 = X.open, send0 = X.send;
    X.open = function (m) { this.__og = String(m).toUpperCase(); return open0.apply(this, arguments); };
    X.send = function () { effects++; if (this.__og === "GET" || this.__og === "HEAD") return send0.apply(this, arguments); faked(); };
  }
  try { navigator.sendBeacon = function () { return true; }; } catch (e) { /* locked */ }
  window.WebSocket = function () { faked(); this.send = this.close = this.addEventListener = function () {}; };
  if (window.HTMLMediaElement) HTMLMediaElement.prototype.play = function () { effects++; return Promise.resolve(); };
  if (window.speechSynthesis) try { speechSynthesis.speak = function () { effects++; }; } catch (e) { /* locked */ }
  ["scrollIntoView", "scrollTo", "scrollBy", "focus", "animate", "requestFullscreen"].forEach(function (n) {
    [window.Element && Element.prototype, window.HTMLElement && HTMLElement.prototype, n.indexOf("scroll") === 0 ? window : null].forEach(function (o) {
      if (!o || !Object.prototype.hasOwnProperty.call(o, n) || typeof o[n] !== "function") return;
      var f = o[n];
      o[n] = function () { effects++; return f.apply(this, arguments); };
    });
  });

  var click0 = HTMLElement.prototype.click;
  HTMLElement.prototype.click = function () { effects++; return click0.apply(this, arguments); };
  HTMLFormElement.prototype.submit = function () { faked(); };

  // Which elements the site listens to.
  var heard = new WeakMap(), add0 = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type) {
    if (this && typeof this === "object") {
      var s = heard.get(this) || {};
      s[type] = 1;
      heard.set(this, s);
    }
    return add0.apply(this || window, arguments);
  };
  function listens(el, types) {
    // A listener on the whole page may be meant for this button, so then it gets the benefit of the doubt.
    for (var n = el; n; n = n === document ? window : n === window ? null : n.parentNode)
      for (var i = 0; i < types.length; i++) if (n["on" + types[i]] || (heard.get(n) || {})[types[i]]) return true;
    return false;
  }

  function name(el) {
    var t = (el.getAttribute("aria-label") || el.innerText || el.value || el.title || el.id || el.className || el.tagName) + "";
    return '"' + t.trim().replace(/\s+/g, " ").slice(0, 40) + '"';
  }
  function visible(el) {
    var r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.pointerEvents !== "none";
  }

  function fill(form) {
    Array.prototype.forEach.call(form.elements, function (f) {
      if (f.disabled || f.readOnly) return;
      var t = (f.type || "").toLowerCase();
      if (t === "checkbox" || t === "radio") { if (f.required) f.checked = true; }
      else if (f.tagName === "SELECT") { if (!f.value && f.options.length > 1) f.selectedIndex = 1; }
      else if (f.tagName === "TEXTAREA" || /^(text|search|email|tel|url|password|number|date|time)$/.test(t)) {
        if (!f.value) f.value = { email: "test@example.com", tel: "07000000000", url: "https://example.com", number: f.min || "1", date: "2030-01-15", time: "12:00", password: "Test-1234" }[t] || "Test";
      } else return;
      f.dispatchEvent(new Event("input", { bubbles: true }));
      f.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  function look() {
    var b = document.body, words = b ? b.innerText.replace(/Powered by\s*OG.?BOT/i, "").replace(/\W/g, "") : "";
    if (!words && !(b && b.querySelector("img,svg,canvas,video,input"))) add("The page is blank when it opens.");
    // Words hidden behind a picture.
    Array.prototype.forEach.call(document.querySelectorAll("h1,h2"), function (h) {
      var r = h.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (!r.width || !r.height || y < 0 || y > innerHeight) return;
      var top = document.elementFromPoint(x, y);
      if (top && /^(IMG|VIDEO)$/.test(top.tagName) && !h.contains(top)) add("The heading " + name(h) + " is hidden behind a picture. Put the text on top (position: relative or absolute, with z-index: 2).");
    });
    // A pop-up that covers the page before anyone asked for it.
    var mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    for (var m = mid; m && m !== b; m = m.parentElement) {
      var box = m.getBoundingClientRect();
      if (getComputedStyle(m).position !== "fixed" || box.width < innerWidth * 0.9 || box.height < innerHeight * 0.9) continue;
      if (/modal|dialog|pop-?up|lightbox/i.test(m.id + " " + m.className + " " + (m.getAttribute("role") || ""))) add("A pop-up" + (m.id ? ' (id="' + m.id + '")' : "") + " covers the whole page as soon as it opens. It must stay closed until its button is pressed.");
      break;
    }
    var w = document.documentElement.clientWidth, over = document.documentElement.scrollWidth - w;
    if (cfg.phone && over > 4) {
      var worst = null, most = w + 4;
      Array.prototype.forEach.call(document.querySelectorAll("body *"), function (e) {
        var r = e.getBoundingClientRect();
        if (!r.width || r.right <= most) return;
        for (var n = e.parentElement; n && n !== b; n = n.parentElement) if (getComputedStyle(n).overflowX !== "visible") return; // scrolls by itself
        most = r.right;
        worst = e;
      });
      add("On a phone (" + w + "px wide) the page slides sideways by " + Math.round(over) + "px" + (worst ? ": <" + worst.tagName.toLowerCase() + (worst.id ? ' id="' + worst.id + '"' : worst.getAttribute("class") ? ' class="' + worst.getAttribute("class").slice(0, 60) + '"' : "") + "> is too wide" : "") + ". Make it fit.");
    }
    Array.prototype.forEach.call(document.querySelectorAll("a[href^='#']"), function (a) {
      var id = a.getAttribute("href").slice(1);
      if (!/^[\w-]+$/.test(id) || document.getElementById(id) || document.getElementsByName(id).length) return;
      if (!listens(a, ["click"]) && !(heard.get(window) || {}).hashchange && !window.onhashchange) add("The link " + name(a) + " goes to #" + id + ", but nothing on the page has that id.");
    });
  }

  var tried = new WeakSet(), times = {};
  function next() {
    var all = document.querySelectorAll("button,[role=button],summary,input[type=button],input[type=submit],a[href='#'],a:not([href])");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (tried.has(el) || el.disabled || !visible(el)) continue;
      tried.add(el);
      var n = name(el);
      if ((times[n] = (times[n] || 0) + 1) > 3) continue; // rows of the same button
      if (el.tagName === "A" && !el.hasAttribute("href") && !listens(el, ["click"])) continue; // just text
      return el;
    }
    return null;
  }

  function press() {
    var el = index < 40 && next();
    if (!el) return tell(true);
    index++;
    if (index <= cfg.skip) return press(); // the last one opened another page: carry on after it
    var n = name(el), form = el.form || (el.closest && el.closest("form"));
    var submits = form && /^(submit|image)$/i.test(el.type || "");
    var ear = listens(el, ["click", "pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend"]) ||
      el.tagName === "SUMMARY" || el.tagName === "A" /* "#" goes to the top */ || el.closest("label") || el.hasAttribute("popovertarget") || el.hasAttribute("commandfor") || /reset/i.test(el.type || "");
    if (submits && (listens(form, ["submit"]) || form.getAttribute("action") || form.method === "dialog")) ear = true;
    effects = 0; mute = false; at = "Pressing " + n + ": ";
    tell(); // said first, in case this press leaves the page
    var seen = new MutationObserver(function (l) { effects += l.length; });
    seen.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    try {
      if (submits) { fill(form); did.forms++; }
      seen.takeRecords();
      effects = 0;
      click0.call(el);
    } catch (e) { add(e.message); }
    did.pressed++;
    later(function () {
      effects += seen.takeRecords().length;
      seen.disconnect();
      if (!ear && !effects) { mute = false; add(submits ? "nothing happens. The form has no code to handle it." : "nothing happens. It isn't connected to anything."); }
      tell();
      press();
    }, 70);
  }

  add0.call(window, "submit", function (e) { e.preventDefault(); }, true); // forms are never really sent
  add0.call(window, "click", function (e) {
    var a = e.target && e.target.closest && e.target.closest("a[href]");
    if (a && a.getAttribute("href").charAt(0) !== "#") e.preventDefault(); // never leave for another site
  });
  add0.call(window, "load", function () {
    var waited = 0;
    later(function begin() {
      // The browser can be slow to give a hidden frame its size. Until then nothing is visible, so nothing would be tested.
      if (!(window.innerWidth > 0 && document.documentElement.getBoundingClientRect().width > 0) && waited++ < 50) return later(begin, 100);
      try { if (!cfg.skip) look(); } catch (e) { /* a page without a body */ }
      tell();
      press();
    }, 400);
  });
})(__OG_CFG__);
