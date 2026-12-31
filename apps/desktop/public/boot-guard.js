// Classic script, loaded before the app bundle: if the bundle fails to load or throws before
// React renders, show what happened instead of an empty window.
(function () {
  var seen = [];
  var note = function (msg) { seen.push(String(msg)); };
  window.addEventListener("error", function (e) {
    note(e.message || (e.target && (e.target.src || e.target.href) ? "could not load " + (e.target.src || e.target.href) : "unknown error"));
  }, true);
  window.addEventListener("unhandledrejection", function (e) { note(e.reason && e.reason.message || e.reason); });
  setTimeout(function () {
    var root = document.getElementById("root");
    if (!root || root.childElementCount) return;
    var main = document.createElement("main");
    main.className = "splash";
    var h = document.createElement("h1");
    h.textContent = "Matter didn't start";
    var p = document.createElement("pre");
    p.textContent = seen.length ? seen.join("\n") : "No error was reported. The app script never ran.";
    main.append(h, p);
    root.append(main);
  }, 4000);
})();
