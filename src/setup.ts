import { execFileSync } from "node:child_process";
import { lstat, mkdir, open, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { checkDirectory } from "./artifact-store.ts";
import { absent, home } from "./install-sources.ts";

// 在同一进程中读取和修改用户路径。工作目录和本机路径都作为数据传入。
// 保留注册表中的 %变量% 原文；只撤销本工具添加、且仍然匹配的那一项。
const windowsPath = String.raw`
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$binPath = $env:JR_SETUP_BIN
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
$raw = if ($key) { $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames') } else { '' }
$hadPath = $key -and $null -ne $key.GetValue('Path')
$kind = if ($hadPath) { $key.GetValueKind('Path') } else { 'ExpandString' }
function Set-UserPath([string] $value) {
  $envKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  try {
    if (!$hadPath -and !$value) { $envKey.DeleteValue('Path', $false) }
    else { $envKey.SetValue('Path', $value, $kind) }
  } finally { $envKey.Dispose() }
}
function Set-ManagedPath([string] $value, $newOwner) {
  Set-UserPath $value
  # .NET 写用户变量时会通知桌面进程。发出通知前，注册表里的 PATH 必须已经就绪。
  try { [Environment]::SetEnvironmentVariable('JR_MANAGED_BIN', $newOwner, 'User') }
  catch { Set-UserPath $raw; throw }
}
$owner = [Environment]::GetEnvironmentVariable('JR_MANAGED_BIN', 'User')
if ($key) { $key.Dispose() }
$items = @($raw -split ';')
$matchesBin = @($items | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -eq $binPath })
if ($env:JR_SETUP_MODE -eq 'remove') {
  if ($owner -ne $binPath) { 'unmanaged'; return }
  if ($matchesBin.Count -gt 1 -or ($matchesBin.Count -eq 1 -and $matchesBin[0] -ne $binPath)) { 'conflict'; return }
  if ($matchesBin.Count) {
    $next = ($items | Where-Object { $_ -ne $binPath }) -join ';'
    Set-ManagedPath $next $null
  } else { [Environment]::SetEnvironmentVariable('JR_MANAGED_BIN', $null, 'User') }
  'removed'; return
}
if ($owner -and $owner -ne $binPath) { 'conflict'; return }
if ($matchesBin.Count) { 'present'; return }
if ($env:JR_SETUP_MODE -eq 'preview') { 'available'; return }
$next = if ($raw) { $raw + ';' + $binPath } else { $binPath }
Set-ManagedPath $next $binPath
'added'
`;

type Mode = "preview" | "apply" | "remove";

function updateWindows(bin: string, mode: Mode) {
  if (/[;%]/.test(bin)) throw new Error("JR_HOME 路径不能含分号或百分号");
  let result: string;
  try {
    result = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsPath], {
      encoding: "utf8", env: { ...process.env, JR_SETUP_BIN: bin, JR_SETUP_MODE: mode },
      stdio: "pipe", windowsHide: true,
    }).trim();
  } catch (cause) {
    throw new Error("无法读取或更新用户 PATH，请检查当前用户的 Windows PowerShell 权限", { cause });
  }
  if (result === "conflict") throw new Error("用户 PATH 与 JR_MANAGED_BIN 记录冲突，请先核对旧的命令目录");
  switch (result) {
    case "available": case "present": case "added": case "removed": case "unmanaged":
      return result;
    default: throw new Error("调整用户 PATH 时未收到有效状态，请核对用户 PATH 和 JR_MANAGED_BIN");
  }
}

async function ensureBin(bin: string) {
  await checkDirectory(bin);
  await mkdir(bin, { recursive: true });
}

async function updateProfile(profile: string, bin: string, mode: Mode) {
  // Windows 上显式指定 profile 时写入 Git Bash 使用的盘符路径。
  const path = process.platform === "win32" ? bin.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive: string) => "/" + drive.toLowerCase()) : bin;
  if (path.includes(":")) throw new Error("shell 的命令目录不能含冒号");
  const file = await lstat(profile).catch(absent);
  if (file && !file.isFile()) throw new Error(profile + "：请选择普通的 shell 配置文件");
  if (file && file.nlink !== 1) throw new Error(profile + "：不能修改有多个硬链接的 shell 配置文件");
  if (!file && mode !== "remove" && !(await stat(dirname(profile)).catch(absent))?.isDirectory()) {
    throw new Error(profile + "：配置文件的父目录必须已存在");
  }
  const original = file ? await readFile(profile) : Buffer.alloc(0);
  let before: string;
  try {
    before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(original);
  } catch (cause) {
    throw new Error(profile + "：shell 配置文件需要 UTF-8 编码", { cause });
  }
  const marker = "# Just Run: managed bin";
  const quoted = "'" + path.replaceAll("'", "'\"'\"'") + "'";
  const block = "\n" + marker + "\nexport PATH=\"$PATH\":" + quoted + "\n";
  const present = before.includes(block);
  if (before.includes(marker) && (!present || before.indexOf(marker) !== before.lastIndexOf(marker))) {
    throw new Error(profile + "：已有不同的 Just Run 路径设置，请核对后再操作");
  }
  if (mode === "preview") return present ? "present" : "available";
  if (mode === "remove" && !present) return "unmanaged";
  if (mode === "apply") {
    await ensureBin(bin);
    if (present) return "present";
  }
  const handle = await open(profile, file ? "r+" : "wx", 0o600);
  try {
    const current = await handle.stat();
    if (current.nlink !== 1 || file && (file.ino !== current.ino || file.dev !== current.dev || !(await handle.readFile()).equals(original))) {
      throw new Error(profile + "：文件已变化，请重新预览");
    }
    if (present) {
      const start = before.indexOf(block);
      const tail = Buffer.from(before.slice(start + block.length));
      // 后续又有内容时，原文件最后一行仍要与新增行分隔。
      const separator = tail.length && start > 0 && before[start - 1] !== "\n" ? 1 : 0;
      const offset = Buffer.byteLength(before.slice(0, start)) + separator;
      if (tail.length) {
        const { bytesWritten } = await handle.write(tail, 0, tail.length, offset);
        if (bytesWritten !== tail.length) throw new Error(profile + "：写入不完整，原文件末尾尚未截断");
      }
      await handle.truncate(offset + tail.length);
    } else {
      await handle.writeFile(block);
    }
  } finally {
    await handle.close();
  }
  return present ? "removed" : "added";
}

// 持久配置不会改变已经启动的终端。
export function inCurrentPath(bin: string) {
  return process.env.PATH?.split(delimiter).some(item => item && relative(item, bin) === "") ?? false;
}

export async function setup(input: { apply?: unknown; remove?: unknown; profile?: unknown }) {
  for (const key of ["apply", "remove"] as const) {
    if (input[key] !== undefined && typeof input[key] !== "boolean") throw new Error("--" + key + " 需要布尔值");
  }
  if (input.apply && input.remove) throw new Error("--apply 和 --remove 互斥");
  const mode = input.apply ? "apply" : input.remove ? "remove" : "preview";
  const bin = join(home(), "bin");
  if (/[\r\n\0]/.test(bin)) throw new Error("JR_HOME 路径无效");
  if (input.profile !== undefined && (typeof input.profile !== "string" || !input.profile.trim())) {
    throw new Error("--profile 需要指定 shell 配置文件");
  }
  const profile = input.profile !== undefined ? resolve(input.profile)
    : process.platform === "win32" ? undefined : join(homedir(), ".profile");
  if (profile !== undefined && relative(profile, bin) === "") throw new Error(profile + "：配置文件与命令目录相同");
  if (mode !== "remove") await checkDirectory(bin);
  if (profile === undefined && mode === "apply") {
    updateWindows(bin, "preview");
    await ensureBin(bin);
  }
  const status = profile === undefined ? updateWindows(bin, mode) : await updateProfile(profile, bin, mode);
  return { bin, ...(profile === undefined ? {} : { profile }), status, mode, inPath: inCurrentPath(bin) };
}
