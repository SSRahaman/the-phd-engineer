/**
 * This machine, as the dashboard knows it: `POST /api/devices { id, name, hostname, platform,
 * agentVersion, backgroundSync }`. The id is minted once by the agent (lib/config.mjs) and survives sign-outs, so
 * the Devices page keeps showing ONE laptop.
 *
 * >>> The server binds a device to the person who registered it: another account's token gets
 * 403 for the same id. That happens legitimately when a second person signs in on the same OS
 * account — so on 403 the agent mints a fresh id and registers that instead of failing the login.
 * A paused device is refused too (`isPaused`): it keeps its id, or the pause would leave a second computer in Devices.
 * Transcript offsets are re-learned from the server, so nothing local depends on the old id.
 *
 * >>> RULE (#card1797): the name goes along when a person gives one here (`phd login`), and to a dashboard that does not know this computer
 * yet. After an update `phd` registers by itself, and the name that somebody had given it in Devices was replaced each time.
 */
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { agentVersion, ApiError, isPaused } from "./api.mjs";
import { ensureDeviceIdentity, saveConfig } from "./config.mjs";
import { printable } from "./log.mjs";
import { backgroundSync } from "./receiver.mjs";
import { readState, updateState } from "./state.mjs";

export async function registerDevice(api, env = process.env, { name, timeoutMs } = {}) {
  let { deviceId, deviceName } = ensureDeviceIdentity(env, name);
  const last = readState(env).registered, known = !name?.trim() && last?.url === api.url && last.deviceId === deviceId;
  const says = { agentVersion: agentVersion(), backgroundSync: backgroundSync(env) };
  const body = () => ({ id: deviceId, ...((!known || reminted) && { name: deviceName }), hostname: hostname().slice(0, 120), platform: process.platform, ...says });
  let device, reminted = false;
  try {
    device = await api.post("/api/devices", body(), { timeoutMs });
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 403 || isPaused(e)) throw e;
    deviceId = "dev_" + randomBytes(12).toString("hex");
    saveConfig({ deviceId }, env);
    reminted = true;
    device = await api.post("/api/devices", body(), { timeoutMs });
  }
  if (typeof device?.name === "string" && device.name) deviceName = device.name;
  updateState((s) => { s.registered = { url: api.url, deviceId, name: deviceName, ...says, at: new Date().toISOString() }; }, env);
  return { deviceId, deviceName, device, reminted };
}

/** The name of this computer, as Devices had it when `phd` registered last. */
export function computerName(env, cfg) {
  const last = readState(env).registered;
  return printable(last?.url === cfg.url && last.deviceId === cfg.deviceId && last.name || cfg.deviceName);
}

/** Does THIS dashboard know this device as it is now: this version of the agent, background sync on or off? (cheap, local) */
export function isRegistered(state, cfg, env = process.env) {
  const r = state.registered;
  return !!r && r.url === cfg.url && r.deviceId === cfg.deviceId && r.agentVersion === agentVersion() && r.backgroundSync === backgroundSync(env);
}
