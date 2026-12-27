/**
 * The client for every request that carries this computer's sign-in.
 *
 * >>> RULE: a copy of a project stays on this computer no longer than the sign-in that brought it (#card1410).
 * `phd logout` deletes the copies, a new sign-in does, and a sign-in the dashboard refuses does it here, on
 * whichever request learns of it first. The person may not be allowed to see the projects any more.
 */
import { createApi } from "./api.mjs";
import { forgetContexts } from "./documentation.mjs";

export const clientFor = (cfg, env, opts = {}) => createApi({ url: cfg.url, token: cfg.token, device: cfg.deviceId, refused: () => forgetContexts(env), ...opts });
