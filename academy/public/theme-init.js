// Applies the theme before first paint (external file: the CSP allows no inline scripts).
// Abder's spec: light and dark follow the device, unless the person chose one in Profile.
(function () {
  try {
    var t = localStorage.getItem("madeea-academy-theme");
    if (t !== "light" && t !== "dark") t = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", t);
  } catch (e) {
    document.documentElement.setAttribute("data-theme", "light");
  }
})();
