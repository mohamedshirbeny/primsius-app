"use strict";

// The offline page has one job: try the app again.
document.getElementById("offline-retry").addEventListener("click", () => {
      location.replace("/app.html");
    });
