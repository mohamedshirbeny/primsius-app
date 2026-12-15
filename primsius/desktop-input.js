"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const MAX_TEXT_LENGTH = 1000;
const MAX_COORDINATE = 16383;
const PROCESS_TIMEOUT_MS = 10_000;
const ALLOWED_KEYS = Object.freeze([
  "Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown",
  "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Space",
]);
const KEY_SET = new Set(ALLOWED_KEYS);

function findExecutable(names, env = process.env, platform = process.platform) {
  const pathValue = env.PATH || env.Path || "";
  const directories = pathValue.split(path.delimiter).filter(Boolean);
  const extensions = platform === "win32"
    ? String(env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)
    : [""];
  for (const directory of directories) {
    for (const name of names) {
      const candidates = path.extname(name) ? [name] : extensions.map((extension) => `${name}${extension}`);
      for (const candidate of candidates) {
        const fullPath = path.join(directory, candidate);
        try { if (fs.statSync(fullPath).isFile() && (platform === "win32" || (fs.statSync(fullPath).mode & 0o111))) return fullPath; } catch {}
      }
    }
  }
  return null;
}

function detectCommand(platform, env = {}, exists = findExecutable) {
  if (platform === "darwin") {
    const executable = exists(["osascript"], env, platform) || (fs.existsSync("/usr/bin/osascript") ? "/usr/bin/osascript" : null);
    return executable ? { kind: "osascript", executable } : null;
  }
  if (platform === "win32") {
    const executable = exists(["powershell.exe", "pwsh.exe"], env, platform);
    return executable ? { kind: "powershell", executable } : null;
  }
  if (platform === "linux" && env.DISPLAY) {
    const executable = exists(["xdotool"], env, platform);
    return executable ? { kind: "xdotool", executable } : null;
  }
  return null;
}

function invalid(message, code = "invalid_action") {
  return Object.assign(new TypeError(message), { code });
}

function normalizeAction(action) {
  if (!action || typeof action !== "object" || Array.isArray(action) || typeof action.type !== "string") {
    throw invalid("Action must be an object with a supported type.");
  }
  if (action.type === "click") {
    if (!Number.isInteger(action.x) || !Number.isInteger(action.y)
      || action.x < 0 || action.x > MAX_COORDINATE || action.y < 0 || action.y > MAX_COORDINATE) {
      throw invalid("Click coordinates must be integers from 0 through 16383.");
    }
    return { type: "click", x: action.x, y: action.y };
  }
  if (action.type === "type") {
    if (typeof action.text !== "string" || action.text.length === 0 || action.text.length > MAX_TEXT_LENGTH
      || /[\u0000-\u001f\u007f-\u009f]/u.test(action.text)) {
      throw invalid("Text must be nonempty, at most 1000 UTF-16 characters, and contain no control characters.");
    }
    return { type: "type", text: action.text };
  }
  if (action.type === "key") {
    if (typeof action.key !== "string" || !KEY_SET.has(action.key)) throw invalid("Unsupported key.");
    return { type: "key", key: action.key };
  }
  throw invalid("Unsupported desktop input action.");
}

const APPLESCRIPT = String.raw`on run argv
  set actionName to item 1 of argv
  tell application "System Events"
    if actionName is "click" then
      click at {(item 2 of argv) as integer, (item 3 of argv) as integer}
    else if actionName is "type" then
      keystroke item 2 of argv
    else if actionName is "key" then
      set k to item 2 of argv
      if k is "Enter" then key code 36
      else if k is "Tab" then key code 48
      else if k is "Escape" then key code 53
      else if k is "Backspace" then key code 51
      else if k is "Delete" then key code 117
      else if k is "ArrowUp" then key code 126
      else if k is "ArrowDown" then key code 125
      else if k is "ArrowLeft" then key code 123
      else if k is "ArrowRight" then key code 124
      else if k is "Home" then key code 115
      else if k is "End" then key code 119
      else if k is "PageUp" then key code 116
      else if k is "PageDown" then key code 121
      else if k is "Space" then keystroke " "
    end if
  end tell
end run`;

const POWERSHELL = String.raw`$payload = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__ACTION_PAYLOAD__')) | ConvertFrom-Json
$action = $payload.type
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PrimsiusInput {
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
"@
function Escape-SendKeys([string]$s) {
  return ($s -replace '([+^%~(){}\[\]])', '{$1}')
}
if ($action -eq 'click') {
  [PrimsiusInput]::SetCursorPos([int]$payload.x, [int]$payload.y) | Out-Null
  [PrimsiusInput]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  [PrimsiusInput]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
} elseif ($action -eq 'type') {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.SendKeys]::SendWait((Escape-SendKeys [string]$payload.text))
} elseif ($action -eq 'key') {
  Add-Type -AssemblyName System.Windows.Forms
  $keys = @{ Enter='{ENTER}'; Tab='{TAB}'; Escape='{ESC}'; Backspace='{BACKSPACE}'; Delete='{DELETE}'; ArrowUp='{UP}'; ArrowDown='{DOWN}'; ArrowLeft='{LEFT}'; ArrowRight='{RIGHT}'; Home='{HOME}'; End='{END}'; PageUp='{PGUP}'; PageDown='{PGDN}'; Space=' ' }
  [System.Windows.Forms.SendKeys]::SendWait($keys[[string]$payload.key])
}`;
function windowsInputScript(action = {}) {
  const payload = Buffer.from(JSON.stringify(action), "utf8").toString("base64");
  return Buffer.from(POWERSHELL.replace("__ACTION_PAYLOAD__", payload), "utf16le").toString("base64");
}

function runProcess(executable, args, options = {}) {
  const spawnProcess = options.spawn || spawn;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(Object.assign(new Error("Desktop input action cancelled."), { code: "input_cancelled" }));
      return;
    }
    let child;
    try { child = spawnProcess(executable, args, { shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] }); }
    catch (error) { reject(error); return; }
    let stderr = "";
    let settled = false;
    let timer;
    const cleanup = () => options.signal?.removeEventListener("abort", abort);
    const finish = (error) => { if (settled) return; settled = true; clearTimeout(timer); cleanup(); error ? reject(error) : resolve(); };
    const abort = () => {
      finish(Object.assign(new Error("Desktop input action cancelled."), { code: "input_cancelled" }));
      child.kill?.();
    };
    timer = setTimeout(() => { child.kill?.(); finish(Object.assign(new Error("Desktop input process timed out."), { code: "input_timeout" })); }, options.timeoutMs || PROCESS_TIMEOUT_MS);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) { abort(); return; }
    child.stderr?.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-4096); });
    child.once("error", (error) => finish(Object.assign(error, { code: error.code || "input_failed" })));
    child.once("close", (code) => code === 0 ? finish() : finish(Object.assign(new Error(stderr.trim() || "Desktop input command failed."), { code: "input_failed", exitCode: code })));
  });
}

function commandArgs(command, action) {
  if (command.kind === "xdotool") {
    if (action.type === "click") return ["mousemove", String(action.x), String(action.y), "click", "1"];
    if (action.type === "type") return ["type", "--delay", "0", "--", action.text];
    const keyNames = { Enter: "Return", Tab: "Tab", Escape: "Escape", Backspace: "BackSpace", Delete: "Delete", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Home: "Home", End: "End", PageUp: "Page_Up", PageDown: "Page_Down", Space: "space" };
    return ["key", keyNames[action.key]];
  }
  if (command.kind === "osascript") {
    const values = action.type === "click" ? [action.type, String(action.x), String(action.y)] : [action.type, action.type === "type" ? action.text : action.key];
    return ["-e", APPLESCRIPT, ...values];
  }
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", windowsInputScript(action)];
}

function createDesktopInput(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const exists = options.findExecutable || findExecutable;
  const spawnProcess = options.spawn || spawn;
  const command = () => detectCommand(platform, env, exists);
  return {
    isAvailable: () => Boolean(command()),
    async execute(rawAction, executionOptions = {}) {
      const action = normalizeAction(rawAction);
      const selected = command();
      if (!selected) throw Object.assign(new Error("Desktop input is unavailable."), { code: "input_unavailable" });
      await runProcess(selected.executable, commandArgs(selected, action), { spawn: spawnProcess, timeoutMs: options.timeoutMs, signal: executionOptions?.signal });
      return { ok: true, action };
    },
  };
}

module.exports = {
  createDesktopInput, normalizeAction, detectCommand, findExecutable, ALLOWED_KEYS, windowsInputScript,
  constants: { MAX_TEXT_LENGTH, MAX_COORDINATE, PROCESS_TIMEOUT_MS },
};
