/**
 * This machine, as the dashboard knows it: `POST /api/devices { id, name, hostname, platform,
 * agentVersion }`. The id is minted once by the agent (lib/config.mjs) and survives sign-outs, so
 * the Devices page keeps showing ONE laptop.
 *
 * >>> The server binds a device to the person who registered it: another account's token gets
 * 403 for the same id. That happens legitimately when a second person signs in on the same OS
 * account — so on 403 the agent mints a fresh id and registers that instead of failing the login.
 * Transcript offsets are re-learned from the server, so nothing local depends on the old id.
 */
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { agentVersion, ApiError } from "./api.mjs";
import { ensureDeviceIdentity, saveConfig } from "./config.mjs";
import { updateState } from "./state.mjs";

export async function registerDevice(api, env = process.env, { name, timeoutMs } = {}) {
  let { deviceId, deviceName } = ensureDeviceIdentity(env, name);
  const body = () => ({ id: deviceId, name: deviceName, hostname: hostname().slice(0, 120), platform: process.platform, agentVersion: agentVersion() });
  let device, reminted = false;
  try {
    device = await api.post("/api/devices", body(), { timeoutMs });
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 403) throw e;
    deviceId = "dev_" + randomBytes(12).toString("hex");
    saveConfig({ deviceId }, env);
    reminted = true;
    device = await api.post("/api/devices", body(), { timeoutMs });
  }
  updateState((s) => { s.registered = { url: api.url, deviceId, agentVersion: agentVersion(), at: new Date().toISOString() }; }, env);
  return { deviceId, deviceName: device?.name ?? deviceName, device, reminted };
}

/** Has this device been registered with THIS dashboard by THIS version of the agent? (cheap, local) */
export function isRegistered(state, cfg) {
  const r = state.registered;
  return !!r && r.url === cfg.url && r.deviceId === cfg.deviceId && r.agentVersion === agentVersion();
}
