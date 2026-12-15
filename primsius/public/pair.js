"use strict";

const form = document.getElementById("pair-form");
const message = document.getElementById("pair-message");
const submit = form.querySelector("button[type='submit']");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";
  message.className = "message";
  submit.disabled = true;
  submit.textContent = "جارٍ التحقق…";
  const payload = Object.fromEntries(new FormData(form));
  try {
    const response = await fetch("/api/pairing/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "تعذر الاقتران. تحقق من الرمز وحاول مجددًا.");
    document.getElementById("pair-code").value = "";
    message.textContent = "تم الاقتران. جارٍ فتح Primsius…";
    message.className = "message success";
    window.location.replace("/");
  } catch (error) {
    message.textContent = error.message || "تعذر الاتصال بالخادم.";
    document.getElementById("pair-code").value = "";
    document.getElementById("pair-code").focus();
  } finally {
    submit.disabled = false;
    submit.textContent = "اقتران هذا الجهاز";
  }
});
