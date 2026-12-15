// @ts-check
// Electron main process for the YT Companion desktop build.
//
// It runs the exact same middleware server the CLI/Docker build runs — just in-process — and
// wraps the dashboard in a native window with a tray icon, so operators can launch the whole
// thing with a double-click instead of a Docker command. There is no second Node runtime and
// no bundled browser tab: the server listens on localhost and the window points at it.

import { app, BrowserWindow, Tray, Menu, shell, nativeImage, dialog } from "electron";
import electronUpdater from "electron-updater";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createUpdateController, isUpdateSupported } from "./updater.mjs";
import {
  INSTALL_CONFIRMED,
  installPromptOptions,
  pickBundledClient,
  resolveDataDir,
  resolvePort,
  windowOpenAction,
  trayTemplate,
  createStartupGate,
  onFirstLoadSettled,
  closeWithin,
  QUIT_CLOSE_TIMEOUT_MS,
} from "./host.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = resolvePort(process.env);
const APP_URL = `http://localhost:${PORT}`;

// startServer() parses PORT itself, so write the resolved value back: an unparseable or 0 PORT
// would otherwise leave the server on an ephemeral port while the window loads APP_URL.
process.env.PORT = String(PORT);
// loadConfig() reads DATA_DIR.
process.env.DATA_DIR = resolveDataDir(process.env, app.getPath("userData"));

// Only one instance may own the server port — focus the existing window on a second launch.
//
// app.quit() does not stop this module: it asks the app to quit and returns, and the rest of the
// file keeps running. The result is kept so the startup below can be skipped in a second
// instance, the way Electron's own example nests it in the `else` branch. Without that, a second
// launch could reach whenReady() first and try to start a second server on the same port — an
// "address in use" error dialog in front of an operator who only double-clicked the icon twice.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) {
  app.quit();
}

/**
 * The running middleware server, exposed by packages/server/dist/server.js#startServer.
 * @typedef {{ close(): Promise<void> }} ServerHandle
 */

/** @type {import("electron").BrowserWindow | null} */
let mainWindow = null;
/** @type {import("electron").Tray | null} */
let tray = null;
/** @type {ServerHandle | null} */
let serverHandle = null;
/** @type {ReturnType<typeof createUpdateController> | null} */
let updates = null;
let quitting = false;

const trayIconPath = path.join(here, "assets", "tray.png");
const windowIconPath = path.join(here, "assets", "icon.png");

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: "#0e1013", // matches the dashboard rack background — no white flash on load
    title: "YT Companion",
    icon: fileExists(windowIconPath) ? windowIconPath : undefined,
    autoHideMenuBar: true,
    // backgroundThrottling stays on (Electron's default): with it off, a window hidden to the tray
    // still reports `visible` through the Page Visibility API, and the server would count it as a
    // dashboard showing fill pop-ups (third review of #124, item 3). win.hide() reports `hidden`.
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;

  void win.loadURL(APP_URL);

  // Open external links (e.g. the "where do I get these" guide, if pointed offsite) in the
  // system browser rather than a stray Electron window; anything that is not a web link at all
  // goes nowhere.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const action = windowOpenAction(url, APP_URL);
    if (action === "external") {
      void shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: action === "allow" ? "allow" : "deny" };
  });

  // Closing the window hides to tray so the server keeps running (Companion stays connected).
  // Real quit goes through the tray menu or Cmd/Ctrl-Q.
  win.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  const image = fileExists(trayIconPath)
    ? nativeImage.createFromPath(trayIconPath)
    : nativeImage.createEmpty();
  tray = new Tray(image);
  tray.setToolTip("YT Companion");
  refreshTrayMenu();
  tray.on("click", requestWindow);
  tray.on("double-click", requestWindow);
}

// The tray is the update surface for now: a downloaded update shows up as a menu entry the
// operator clicks when they are between streams. Nothing here ever restarts the app on its own.
// (The in-app banner with release notes lands with issue 040.)
function refreshTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate(
      trayTemplate(updates?.getState(), {
        onInstall: () => void installUpdate(),
        onCheck: () => void updates?.check(),
        onShow: requestWindow,
        onOpenInBrowser: () => void shell.openExternal(APP_URL),
        onQuit: () => {
          quitting = true;
          app.quit();
        },
      }),
    ),
  );
}

// Explicit operator action only — confirm, because installing restarts the app and a restart
// during a live stream is the one thing this updater exists to avoid.
async function installUpdate() {
  const { response } = await dialog.showMessageBox(
    installPromptOptions(updates?.getState().version),
  );
  if (response === INSTALL_CONFIRMED) updates?.installAndRestart();
}

function startUpdates() {
  const { autoUpdater } = electronUpdater;
  autoUpdater.logger = null; // we log through logUpdate() below, no electron-log dependency
  updates = createUpdateController({
    updater: autoUpdater,
    supported: isUpdateSupported({
      isPackaged: app.isPackaged,
      platform: process.platform,
      env: process.env,
    }),
    currentVersion: app.getVersion(),
    log: (level, message) => logUpdate(level, message),
    onState: refreshTrayMenu,
    // quitAndInstall() quits the app, which runs the will-quit handler that closes the server.
    // Flag the quit as intentional so the window's hide-to-tray guard doesn't swallow it.
    beforeInstall: () => {
      quitting = true;
    },
  });
  void updates.start();
}

/**
 * @param {"info" | "error"} level
 * @param {string} message
 */
function logUpdate(level, message) {
  // Update failures are never fatal — the app keeps running on the current version (PRD-09 §A.1).
  if (level === "error") console.error(`[update] ${message}`);
  else console.log(`[update] ${message}`);
}

async function startEmbeddedServer() {
  // Import the compiled server lazily so a build error surfaces as a dialog, not a silent crash.
  const serverUrl = new URL("../server/dist/server.js", import.meta.url);
  /**
   * @typedef {{ status: string, version?: string, error?: string, notes?: string }} UpdateState
   * @typedef {{
   *   openBrowser?: (url: string) => void,
   *   bundledClient?: { clientId: string, clientSecret: string },
   *   appVersion?: string,
   *   changelogPath?: string,
   *   updates?: {
   *     getState: () => UpdateState,
   *     installAndRestart: () => boolean,
   *     check: () => Promise<{ state: UpdateState, checked: boolean }>,
   *   },
   * }} StartServerOptions
   * @type {{ startServer: (options?: StartServerOptions) => Promise<ServerHandle> }}
   */
  const mod = await import(serverUrl.href);
  // Give the server the two host capabilities it can't have on its own: opening the real
  // system browser for consent (Google blocks embedded webviews) and the build-time bundled
  // OAuth client. Both power the one-click "Connect YouTube" flow (PRD-03 §2).
  const bundledClient = await loadBundledClient();
  serverHandle = await mod.startServer({
    openBrowser: (url) => void shell.openExternal(url),
    bundledClient,
    // What's New + the update banner are served by the dashboard, so the server needs the two
    // things only the host knows: which version this binary is, and what the updater is doing
    // (PRD-09 §B.2). The updater is read through a getter because it is created after the server.
    appVersion: app.getVersion(),
    changelogPath: path.resolve(here, "..", "..", "CHANGELOG.md"),
    updates: {
      getState: () => updates?.getState() ?? { status: "unsupported" },
      installAndRestart: () => updates?.installAndRestart() ?? false,
      check: async () =>
        updates ? await updates.check() : { state: { status: "unsupported" }, checked: false },
    },
  });
}

/**
 * Loads the build-time bundled OAuth client written by scripts/gen-oauth-config.mjs. Returns
 * undefined when the generated file is absent or empty (local dev / override-only builds), so the
 * app simply offers no one-click flow rather than crashing.
 * @returns {Promise<{ clientId: string, clientSecret: string } | undefined>}
 */
async function loadBundledClient() {
  try {
    return pickBundledClient(await import(new URL("./generated/oauth.mjs", import.meta.url).href));
  } catch {
    /* no generated file — override-only build */
    return undefined;
  }
}

// Everything that asks for the window — a second launch, a tray click, the tray's "Open
// dashboard" — goes through this gate rather than straight to showWindow(). Until the first page
// load has settled the request is only remembered (see createStartupGate): before the window
// exists, showing it would create a second one; and between the window being created and its
// page loading, show()/focus() is what crashed the packed app.
const startup = createStartupGate();
function requestWindow() {
  startup.request(showWindow);
}
app.on("second-instance", requestWindow);

app.whenReady().then(async () => {
  // A second launch is already on its way out (see isPrimaryInstance): start nothing.
  if (!isPrimaryInstance) return;
  try {
    await startEmbeddedServer();
  } catch (err) {
    dialog.showErrorBox(
      "YT Companion failed to start",
      `The background server could not start.\n\n${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    );
    app.quit();
    return;
  }
  createTray();
  createWindow();
  // The one window now exists, but startup is not over until its first page load settles —
  // finished or failed. Only then is the gate opened, and a launch or tray click that arrived in
  // the meantime answered by bringing this window forward.
  if (mainWindow) {
    onFirstLoadSettled(mainWindow.webContents, () => {
      if (startup.finish()) showWindow();
    });
  }
  startUpdates();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else requestWindow();
  });
});

app.on("before-quit", () => {
  quitting = true;
});

// Keep running when all windows are closed — the tray owns the lifecycle here.
app.on("window-all-closed", () => {
  // Intentionally do not quit: the server should keep serving Companion in the background.
});

app.on("will-quit", async (event) => {
  if (serverHandle) {
    event.preventDefault();
    const handle = serverHandle;
    serverHandle = null;
    // Bounded: a close that never finished used to keep this process alive after quitting, still
    // holding the port and Companion's socket (tester report 4). Exit whatever the close did.
    const outcome = await closeWithin(() => handle.close(), QUIT_CLOSE_TIMEOUT_MS);
    if (outcome !== "closed") console.warn(`[desktop] server close ${outcome}; exiting anyway`);
    app.exit(0);
  }
});

/**
 * @param {string} p
 * @returns {boolean}
 */
function fileExists(p) {
  // Synchronous check is fine at startup — assets ship with the app.
  return fs.existsSync(p);
}
