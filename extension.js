// Diagnostic Sound Alert - VS Code Extension
// extension.js
//
// Plays audio (error.mp3 / warning.mp3) whenever VS Code diagnostics change.
// Uses VS Code's built-in Diagnostics API + PowerShell (Windows) for playback.

"use strict";

const vscode = require("vscode");
const path = require("path");
const os = require("os");
const fs = require("fs");
const { exec } = require("child_process");

// Sound file paths  (relative to extension root)
// Replace these files inside  assets/sounds/  to use your own audio.

const SOUND_FILES = {
  error: path.join(__dirname, "assets", "sounds", "error.mp3"),
  warning: path.join(__dirname, "assets", "sounds", "warning.mp3"),
};

// State

let lastPlayedAt = 0; // timestamp of last sound play (ms)
let statusBarItem = null; // VS Code status bar item
let diagnosticListener = null; // disposable for the diagnostic watcher

// Activate  (called by VS Code when the extension is first loaded)

function activate(context) {
  console.log("[DiagnosticSoundAlert] Extension activated.");

  // --- Status bar item -------------------------------------------------------
  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBarItem.command = "diagnosticSoundAlert.toggle";
  statusBarItem.tooltip = "Diagnostic Sound Alert – click to toggle";
  context.subscriptions.push(statusBarItem);
  updateStatusBar();

  // --- Register commands -----------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand("diagnosticSoundAlert.toggle", cmdToggle),
    vscode.commands.registerCommand("diagnosticSoundAlert.testError", () =>
      playSound("error"),
    ),
    vscode.commands.registerCommand("diagnosticSoundAlert.testWarning", () =>
      playSound("warning"),
    ),
  );

  // --- Watch diagnostics -----------------------------------------------------
  diagnosticListener =
    vscode.languages.onDidChangeDiagnostics(onDiagnosticsChanged);
  context.subscriptions.push(diagnosticListener);

  // --- React to settings changes --------------------------------------------
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("diagnosticSoundAlert")) {
        updateStatusBar();
      }
    }),
  );

  vscode.window.showInformationMessage("🔊 Diagnostic Sound Alert is active!");
}

// Deactivate  (called by VS Code when the extension is unloaded)

function deactivate() {
  console.log("[DiagnosticSoundAlert] Extension deactivated.");
}

// Core: handle diagnostic changes

/**
 * Called every time VS Code updates its diagnostics (errors/warnings list).
 * @param {vscode.DiagnosticChangeEvent} event
 */
function onDiagnosticsChanged(event) {
  const cfg = getConfig();

  // Extension disabled → do nothing
  if (!cfg.enabled) return;

  // Cooldown guard – avoid sound spam when the user is typing fast
  const now = Date.now();
  if (now - lastPlayedAt < cfg.cooldownMs) return;

  // Gather ALL diagnostics across ALL open files
  let totalErrors = 0;
  let totalWarnings = 0;

  // Use the URIs provided by the change event (only changed files)
  for (const uri of event.uris) {
    const fileDiags = vscode.languages.getDiagnostics(uri);

    for (const diag of fileDiags) {
      if (diag.severity === vscode.DiagnosticSeverity.Error) {
        totalErrors++;
      } else if (diag.severity === vscode.DiagnosticSeverity.Warning) {
        totalWarnings++;
      }
    }
  }

  // Decide which sound to play:
  //   errors take priority over warnings
  if (totalErrors > 0 && cfg.playErrorSound) {
    playSound("error");
    notifyUser("error", totalErrors);
  } else if (totalWarnings > 0 && cfg.playWarningSound) {
    playSound("warning");
    notifyUser("warning", totalWarnings);
  }
}

// Sound playback

/**
 * Play either "error" or "warning" sound.
 * Respects the volume setting. Uses platform-specific commands.
 *
 * @param {'error'|'warning'} type
 */
function playSound(type) {
  const cfg = getConfig();
  const filePath = SOUND_FILES[type];

  // Check sound file exists
  if (!fs.existsSync(filePath)) {
    console.warn(`[DiagnosticSoundAlert] Sound file not found: ${filePath}`);
    vscode.window.showWarningMessage(
      `🔊 Diagnostic Sound Alert: Sound file missing!\n${filePath}`,
    );
    return;
  }

  lastPlayedAt = Date.now();

  const platform = process.platform;
  const volume = cfg.volume; // 0.0 – 1.0

  console.log(
    `[DiagnosticSoundAlert] Playing ${type} sound at volume ${volume} on ${platform}`,
  );

  if (platform === "win32") {
    playWindows(filePath, volume);
  } else if (platform === "darwin") {
    playMac(filePath, volume);
  } else {
    playLinux(filePath, volume);
  }
}

// Windows playback via PowerShell + System.Windows.Media.MediaPlayer
// Supports MP3, WAV, WMA, and most common formats.

function playWindows(filePath, volume) {
  // Convert backslashes and build absolute URI for .NET
  const absPath = path.resolve(filePath).replace(/\\/g, "/");

  // Write a tiny PS1 script to a temp file to avoid shell-escaping issues
  const psScript = `
Add-Type -AssemblyName presentationCore
$player = New-Object System.Windows.Media.MediaPlayer
$player.Open([System.Uri]'${absPath}')
$player.Volume = ${volume.toFixed(2)}
$player.Play()
Start-Sleep -Milliseconds 4000
$player.Close()
`.trim();

  const tmpScript = path.join(os.tmpdir(), "diag-sound-alert.ps1");

  try {
    fs.writeFileSync(tmpScript, psScript, "utf8");
  } catch (err) {
    console.error("[DiagnosticSoundAlert] Failed to write temp script:", err);
    return;
  }

  // Run PowerShell non-interactively
  const cmd = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${tmpScript}"`;

  exec(cmd, (err, stdout, stderr) => {
    if (err) {
      console.error("[DiagnosticSoundAlert] PowerShell error:", err.message);
    }
  });
}

// macOS playback via afplay (built-in, supports MP3)
function playMac(filePath, volume) {
  // afplay volume is 0–255 (default 1 = normal), we scale from 0–1
  const afVol = (volume * 255).toFixed(0);
  const cmd = `afplay -v ${afVol} "${filePath}"`;

  exec(cmd, (err) => {
    if (err) console.error("[DiagnosticSoundAlert] afplay error:", err.message);
  });
}

// Linux playback via paplay (PulseAudio) or mpg123 fallback
function playLinux(filePath, volume) {
  // paplay doesn't support volume natively for mp3, try mpg123 first
  const volPct = Math.round(volume * 100);
  const cmd = `mpg123 -q -f ${volPct} "${filePath}" 2>/dev/null || paplay "${filePath}"`;

  exec(cmd, (err) => {
    if (err)
      console.error(
        "[DiagnosticSoundAlert] Linux playback error:",
        err.message,
      );
  });
}

// Notifications + Status Bar

/**
 * Show a VS Code information/warning message if notifications are enabled.
 *
 * @param {'error'|'warning'} type
 * @param {number} count
 */
function notifyUser(type, count) {
  const cfg = getConfig();
  if (!cfg.showNotifications) return;

  const label = type === "error" ? "🔴 Error" : "🟡 Warning";
  const noun = count === 1 ? "problem" : "problems";

  vscode.window.setStatusBarMessage(
    `${label}: ${count} ${noun} detected`,
    4000, // auto-clear after 4 s
  );
}

/** Update the persistent status bar icon to reflect enabled/disabled state. */
function updateStatusBar() {
  const cfg = getConfig();

  if (cfg.enabled) {
    statusBarItem.text = "$(bell) Sound";
    statusBarItem.color = undefined; // default colour
    statusBarItem.tooltip = "Diagnostic Sound Alert: ON – click to disable";
  } else {
    statusBarItem.text = "$(bell-slash) Sound";
    statusBarItem.color = new vscode.ThemeColor(
      "statusBarItem.warningForeground",
    );
    statusBarItem.tooltip = "Diagnostic Sound Alert: OFF – click to enable";
  }

  statusBarItem.show();
}

// Commands

/** Toggle the extension on/off via the status bar button or command palette. */
function cmdToggle() {
  const cfg = getConfig();
  const newValue = !cfg.enabled;

  vscode.workspace
    .getConfiguration("diagnosticSoundAlert")
    .update("enabled", newValue, vscode.ConfigurationTarget.Global)
    .then(() => {
      updateStatusBar();
      const state = newValue ? "enabled 🔊" : "disabled 🔇";
      vscode.window.showInformationMessage(`Diagnostic Sound Alert ${state}`);
    });
}

// Helpers

/**
 * Read all extension settings from VS Code configuration.
 * @returns {{ enabled: boolean, volume: number, showNotifications: boolean,
 *             cooldownMs: number, playErrorSound: boolean, playWarningSound: boolean }}
 */
function getConfig() {
  const cfg = vscode.workspace.getConfiguration("diagnosticSoundAlert");
  return {
    enabled: cfg.get("enabled", true),
    volume: cfg.get("volume", 0.8),
    showNotifications: cfg.get("showNotifications", true),
    cooldownMs: cfg.get("cooldownMs", 2000),
    playErrorSound: cfg.get("playErrorSound", true),
    playWarningSound: cfg.get("playWarningSound", true),
  };
}

// Exports  (required by VS Code)

module.exports = { activate, deactivate };
