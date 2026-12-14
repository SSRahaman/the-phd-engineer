import { test } from "node:test";
import assert from "node:assert/strict";

/*
  The Devices page offers Rename / Remove only to someone the server will let use them.

  >>> WHY: since round one a member gets 403 for another person's device (lib/devices.ts
  `deviceRefusal`), but the row still showed both buttons, so a member clicked and got an error
  toast. `canManageDevice` is the page's mirror of that rule; the cases below are the rule's.
*/

const { canManageDevice } = await import("../src/components/devices/canManage");
const { deviceRefusal } = await import("../src/lib/devices");

const hosted = (id: string | null, role: "owner" | "member") => ({ authRequired: true, user: { id, role } });

test("a member sees the buttons on their own device only; an owner on every device; the open local dashboard everywhere", () => {
  assert.equal(canManageDevice(hosted("u_sam", "member"), "u_sam"), true, "their own device");
  assert.equal(canManageDevice(hosted("u_sam", "member"), "u_owner"), false, "someone else's device");
  assert.equal(canManageDevice(hosted("u_sam", "member"), null), false, "a device with no person is an owner's to manage");
  assert.equal(canManageDevice(hosted("u_owner", "owner"), "u_sam"), true);
  assert.equal(canManageDevice(hosted("u_owner", "owner"), null), true);
  assert.equal(canManageDevice({ authRequired: false, user: null }, "u_sam"), true);
  assert.equal(canManageDevice({ authRequired: true, user: null }, "u_sam"), false, "nobody signed in");
  assert.equal(canManageDevice(hosted(null, "member"), null), false);
  assert.equal(canManageDevice(hosted("u_sam", "member"), undefined), true, "not told whose it is: shown, and the server decides");
});

test("the page and the server agree for people", () => {
  const device = (userId: string | null) => ({ id: "dev_x", userId } as Parameters<typeof deviceRefusal>[1]);
  const person = (userId: string, role: "owner" | "member") => ({
    kind: "user" as const, userId, name: userId, email: `${userId}@example.com`, role,
    scopes: role === "owner" ? ["read" as const, "write" as const, "admin" as const] : ["read" as const, "write" as const], tokenId: null, deviceId: null,
  });
  for (const [viewer, role] of [["u_sam", "member"], ["u_owner", "owner"]] as const) {
    for (const owner of ["u_sam", "u_owner", null]) {
      assert.equal(canManageDevice(hosted(viewer, role), owner), deviceRefusal(person(viewer, role), device(owner)) === null, `${viewer} (${role}) on a device of ${owner}`);
    }
  }
});
