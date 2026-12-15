"use strict";

// Shared by every page: registers the offline shell and says plainly when the
// computer that holds the data cannot be reached. The banner is created here so a
// page does not have to carry markup for a state it may never enter.

(function () {
  if (typeof window === "undefined") return;

  const BANNER_ID = "primsius-connection";
  const TEXT = "لا اتصال ببرنامج Primsius على حاسوبك. البيانات على الحاسوب، والهاتف يعرض آخر نسخة محفوظة من الواجهة.";

  function banner() {
    let node = document.getElementById(BANNER_ID);
    if (node) return node;
    node = document.createElement("div");
    node.id = BANNER_ID;
    node.className = "conn-banner";
    node.setAttribute("role", "status");
    node.setAttribute("aria-live", "polite");
    node.hidden = true;
    node.innerHTML = `<span class="conn-text"></span><button class="conn-retry" type="button">أعد المحاولة</button>`;
    node.querySelector(".conn-retry").addEventListener("click", () => {
      location.reload();
    });
    document.body.appendChild(node);
    return node;
  }

  function show(text) {
    const node = banner();
    node.querySelector(".conn-text").textContent = text || TEXT;
    node.hidden = false;
    document.documentElement.classList.add("is-offline");
  }

  function hide() {
    const node = banner();
    node.hidden = true;
    document.documentElement.classList.remove("is-offline");
  }

  async function check() {
    if (navigator.onLine === false) { show(); return false; }
    try {
      const response = await fetch("/api/ping", { cache: "no-store" });
      if (!response.ok) throw new Error("bad status");
      hide();
      return true;
    } catch {
      show();
      return false;
    }
  }

  window.PrimsiusConnection = { check, show, hide };

  window.addEventListener("online", () => { check(); });
  window.addEventListener("offline", () => { show(); });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // Registration needs a secure context; without it the app still works
        // online and the banner still reports an unreachable server.
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { check(); });
  } else {
    check();
  }
})();
