import type { ApiKeyScope, Permission, RbacRole } from "./tenant.js";

export const ROLE_WEIGHT: Record<RbacRole, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const P = (
  "workspace:read kb:read sync:read kb:create kb:update page:write " +
  "source:write compile:run sync:manage workspace:update member:manage " +
  "apikey:manage audit:read kb:delete workspace:delete workspace:transfer"
).split(" ") as Permission[];

const ATTESTATION_PERMISSIONS: readonly Permission[] = [
  "attestation:record",
  "attestation:approve",
];

export const ROLE_PERMISSIONS: Record<RbacRole, ReadonlySet<Permission>> = {
  viewer: new Set(P.slice(0, 3)),
  editor: new Set(P.slice(0, 9)),
  admin: new Set([...P.slice(0, 14), ...ATTESTATION_PERMISSIONS]),
  owner: new Set([...P, ...ATTESTATION_PERMISSIONS]),
};

export const SCOPE_TO_PERMISSIONS: Record<ApiKeyScope, readonly Permission[]> =
  {
    "kb:read": P.slice(0, 3),
    "kb:write": P.slice(3, 7),
    "kb:compile": [P[7]!],
    "kb:admin": [P[13]!],
    "sync:manage": [P[2]!, P[8]!],
    "audit:read": [P[12]!],
    "workspace:admin": P.slice(9, 13),
    "workspace:owner": P.slice(14),
    "attestation:record": ["attestation:record"],
    "attestation:approve": ["attestation:approve"],
  };

export const hasMinimumRole = (r: RbacRole, min: RbacRole) =>
  ROLE_WEIGHT[r] >= ROLE_WEIGHT[min];
export const isRoleAtMost = (r: RbacRole, max: RbacRole) =>
  ROLE_WEIGHT[r] <= ROLE_WEIGHT[max];
export const canManageRole = (c: RbacRole, cur: RbacRole, next?: RbacRole) =>
  isRoleAtMost(cur, c) && (!next || isRoleAtMost(next, c));
export const expandScopesToPermissions = (scopes: readonly ApiKeyScope[]) =>
  new Set(scopes.flatMap((s) => SCOPE_TO_PERMISSIONS[s]));
export function computeEffectivePermissions(
  role: RbacRole,
  scopes?: readonly ApiKeyScope[] | null,
): Set<Permission> {
  const base = ROLE_PERMISSIONS[role];
  if (scopes == null) return new Set(base);
  const allowed = expandScopesToPermissions(scopes);
  return new Set([...base].filter((p) => allowed.has(p)));
}
export const canGrantPermissions = (
  caller: ReadonlySet<Permission>,
  target: ReadonlySet<Permission>,
) => [...target].every((p) => caller.has(p));
