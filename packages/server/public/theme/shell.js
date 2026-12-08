/**
 * The frame's two controls on the static doc sites, behaving as the dashboard's do:
 *
 * - Appearance: Light, Dark or Same as this device. Same storage key and values as the dashboard
 *   (packages/web/src/components/theme-provider.tsx), so a choice made in one is kept in the
 *   other. Applied before first paint: this file is loaded in <head>, so a dark room never gets a
 *   white flash.
 * - The sidebar toggle: hides the sidebar on a wide screen; on a phone (under 768px, the
 *   dashboard's break) opens it as a sheet that Escape, the scrim or a link closes.
 *
 * No build step, no imports: loaded with a plain <script src> from every page.
 */
(function () {
  "use strict";

  var KEY = "ytc.theme";
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function stored() {
    try {
      var v = localStorage.getItem(KEY);
      return v === "light" || v === "dark" || v === "system" ? v : "system";
    } catch (e) {
      return "system"; // storage blocked: follow the device
    }
  }
  function apply(theme) {
    var dark = theme === "dark" || (theme === "system" && !!media && media.matches);
    root.classList.remove("light", "dark");
    root.classList.add(dark ? "dark" : "light");
    root.style.colorScheme = dark ? "dark" : "light";
  }
  apply(stored());
  if (media && media.addEventListener) {
    media.addEventListener("change", function () {
      if (stored() === "system") apply("system");
    });
  }

  function ready(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
  }

  ready(function () {
    wireAppearance();
    wireSidebar();
  });

  // --- Appearance menu ---------------------------------------------------------------------------
  function wireAppearance() {
    var button = document.querySelector("[data-theme-toggle]");
    if (!button) return;
    var anchor = button.parentNode;
    var menu = document.createElement("div");
    menu.className = "menu";
    menu.id = "appearance-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Appearance");
    menu.hidden = true;
    var label = document.createElement("div");
    label.className = "menu__label";
    label.setAttribute("aria-hidden", "true");
    label.textContent = "Appearance";
    var sep = document.createElement("div");
    sep.className = "menu__sep";
    sep.setAttribute("role", "separator");
    menu.appendChild(label);
    menu.appendChild(sep);
    var items = [
      ["light", "Light"],
      ["dark", "Dark"],
      ["system", "Same as this device"],
    ].map(function (o) {
      var item = document.createElement("button");
      item.type = "button";
      item.className = "menu__item";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("tabindex", "-1");
      item.dataset.theme = o[0];
      item.textContent = o[1];
      item.addEventListener("click", function () {
        try {
          localStorage.setItem(KEY, o[0]);
        } catch (e) {
          /* storage blocked: the choice lasts for this page */
        }
        apply(o[0]);
        close(true);
      });
      menu.appendChild(item);
      return item;
    });
    anchor.appendChild(menu);
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", menu.id);

    function open() {
      var current = stored();
      items.forEach(function (i) {
        i.setAttribute("aria-checked", String(i.dataset.theme === current));
      });
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      var checked = items.filter(function (i) {
        return i.dataset.theme === current;
      })[0];
      (checked || items[0]).focus();
    }
    function close(refocus) {
      if (menu.hidden) return;
      menu.hidden = true;
      button.setAttribute("aria-expanded", "false");
      if (refocus) button.focus();
    }
    button.addEventListener("click", function () {
      if (menu.hidden) open();
      else close(true);
    });
    button.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" && menu.hidden) {
        e.preventDefault();
        open();
      }
    });
    menu.addEventListener("keydown", function (e) {
      var at = items.indexOf(document.activeElement);
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        var step = e.key === "ArrowDown" ? 1 : -1;
        items[(at + step + items.length) % items.length].focus();
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        items[e.key === "Home" ? 0 : items.length - 1].focus();
      } else if (e.key === "Tab") {
        close(false);
      }
    });
    document.addEventListener("click", function (e) {
      // The anchor also holds the bar's other buttons (the console's Status): pressing one closes it.
      if (!menu.contains(e.target) && !button.contains(e.target)) close(false);
    });
  }

  // --- Sidebar ---------------------------------------------------------------------------------
  function wireSidebar() {
    var toggle = document.querySelector("[data-sidebar-toggle]");
    var sidebar = document.getElementById("sidebar");
    if (!toggle || !sidebar) return;
    var scrim = document.querySelector(".sidebar-scrim");
    var phone = window.matchMedia ? window.matchMedia("(max-width: 767.98px)") : { matches: false };

    function isOpen() {
      var s = root.dataset.sidebar;
      return phone.matches ? s === "open" : s !== "collapsed";
    }
    function sync() {
      toggle.setAttribute("aria-expanded", String(isOpen()));
    }
    function set(open, refocus) {
      if (phone.matches) {
        if (open) root.dataset.sidebar = "open";
        else delete root.dataset.sidebar;
      } else if (open) delete root.dataset.sidebar;
      else root.dataset.sidebar = "collapsed";
      sync();
      if (open && phone.matches) {
        var first = sidebar.querySelector("a, button");
        if (first) first.focus();
      } else if (refocus) toggle.focus();
    }

    toggle.addEventListener("click", function () {
      set(!isOpen(), false);
    });
    if (scrim)
      scrim.addEventListener("click", function () {
        set(false, true);
      });
    document.addEventListener("keydown", function (e) {
      if (!phone.matches || !isOpen()) return;
      if (e.key === "Escape") {
        set(false, true);
        return;
      }
      // The open sheet keeps the focus, as a dialog does: Tab wraps inside it.
      if (e.key !== "Tab") return;
      var stops = [].slice.call(sidebar.querySelectorAll("a[href], button:not([disabled])"));
      if (!stops.length) return;
      var first = stops[0];
      var last = stops[stops.length - 1];
      if (e.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    });
    // On a phone, following a link (a section on this page) closes the sheet.
    sidebar.addEventListener("click", function (e) {
      if (phone.matches && e.target.closest && e.target.closest("a")) set(false, false);
    });
    // Crossing the break starts each layout in its own default: shown wide, hidden on a phone.
    if (phone.addEventListener)
      phone.addEventListener("change", function () {
        delete root.dataset.sidebar;
        sync();
      });
    sync();
  }
})();
