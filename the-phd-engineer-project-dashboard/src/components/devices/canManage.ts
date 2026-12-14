/*
  May the person looking at the Devices page rename or remove a device? The page's mirror of
  `deviceRefusal` in lib/devices.ts — the server decides; this only keeps a member from being
  offered buttons that can only fail. Plain TypeScript (no React), so it is unit-tested.
*/

export interface DeviceViewer {
  authRequired: boolean;
  user: { id: string | null; role: "owner" | "member" | null } | null;
}

/**
 * >>> RULE: an open local dashboard (no sign-in) and a workspace owner manage every device; a
 * member only the devices registered to them. A device with no person (`null`, made on an open
 * local dashboard) is an owner's. `undefined` = the page did not say whose it is: the buttons are
 * shown and the server's answer stands, as before.
 */
export function canManageDevice(viewer: DeviceViewer, deviceUserId: string | null | undefined): boolean {
  if (!viewer.authRequired) return true;
  if (viewer.user?.role === "owner") return true;
  if (deviceUserId === undefined) return true;
  return deviceUserId !== null && viewer.user?.id != null && deviceUserId === viewer.user.id;
}
