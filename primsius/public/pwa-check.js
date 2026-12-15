"use strict";

// Says plainly what this browser still needs before Primsius can be installed.
(async function () {
      const list = document.getElementById("checks");
      const rows = [];
      const draw = () => { list.innerHTML = rows.join(""); };
      const add = (ok, text) => { rows.push(`<li>${ok ? "✓" : "✗"} ${text}</li>`); draw(); };

      add(window.isSecureContext, `سياق آمن (https أو localhost): ${location.origin}`);

      const link = document.querySelector('link[rel="manifest"]');
      add(Boolean(link), link ? `وسم manifest موجود: ${link.href}` : "لا يوجد وسم manifest");
      let manifest = null;
      if (link) {
        try {
          const response = await fetch(link.href, { cache: "no-store" });
          manifest = await response.json();
          add(true, `manifest يُقرأ: ${manifest.name} · display=${manifest.display} · dir=${manifest.dir} · start_url=${manifest.start_url}`);
        } catch (error) {
          add(false, `manifest لا يُقرأ: ${error.message}`);
        }
      }
      if (manifest) {
        const needed = ["192x192", "512x512"];
        const sizes = (manifest.icons || []).map((icon) => icon.sizes);
        for (const size of needed) add(sizes.includes(size), `أيقونة ${size}`);
        add(Boolean((manifest.icons || []).find((icon) => icon.purpose === "maskable")), "أيقونة maskable");
        add(manifest.display === "standalone", `display=${manifest.display}`);
      }

      let installed = false;
      window.addEventListener("beforeinstallprompt", () => { installed = true; });
      if ("serviceWorker" in navigator) {
        try {
          const registration = await navigator.serviceWorker.ready;
          add(Boolean(registration.active), `service worker: ${registration.active ? registration.active.state : "غير مفعّل"} · النطاق ${registration.scope}`);
          add(Boolean(navigator.serviceWorker.controller), navigator.serviceWorker.controller ? "الصفحة تحت سيطرة الـ worker" : "الصفحة ليست تحت سيطرة الـ worker بعد (تظهر بعد إعادة التحميل)");
        } catch (error) {
          add(false, `service worker لم يسجَّل: ${error.message}`);
        }
      } else {
        add(false, "المتصفح لا يدعم service worker");
      }

      await new Promise((resolve) => setTimeout(resolve, 1500));
      add(installed, installed ? "المتصفح أعلن أنه قابل للتثبيت (beforeinstallprompt)" : "المتصفح لم يعلن قابلية التثبيت بعد (قد يحتاج زيارة ثانية أو https موثوقًا)");
      draw();
    })();
