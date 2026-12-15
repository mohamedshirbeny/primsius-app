"use strict";

// Shows the exact address the phone is on, so the steps and the URL match.
(function () {
  const node = document.getElementById("host");
  if (node) node.textContent = `${location.protocol}//${location.host}/app.html`;
})();
