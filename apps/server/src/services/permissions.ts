import type { ApiKeyScope, Permission, RbacRole } from "@okf-kb/shared";

export const ROLE_WEIGHT: Record<RbacRole, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const VIEWER_PERMISSIONS: readonly Permission[] = [
  "workspace:read",
  "kb:read",
  "sync:read",
];

const EDITOR_PERMISSIONS: readonly Permission[] = [
  ...VIEWER_PERMISSIONS,
  "kb:create",
  "kb:update",
  "page:write",
  "source:write",
  "compile:run",
  "sync:manage",
];

const ADMIN_PERMISSIONS: readonly Permission[] = [
  ...EDITOR_PERMISSIONS,
  "workspace:update",
  "member:manage",
  "apikey:manage",
  "audit:read",
  "kb:delete",
];

const OWNER_PERMISSIONS: readonly Permission[] = [
  ...ADMIN_PERMISSIONS,
  "workspace:delete",
  "workspace:transfer",
];

export const ROLE_PERMISSIONS: Record<RbacRole, ReadonlySet<Permission>> = {
  viewer: new Set(VIEWER_PERMISSIONS),
  editor: new Set(EDITOR_PERMISSIONS),
  admin: new Set(ADMIN_PERMISSIONS),
  owner: new Set(OWNER_PERMISSIONS),
};

export const SCOPE_TO_PERMISSIONS: Record<ApiKeyScope, readonly Permission[]> =
  {
    "kb:read": ["workspace:read", "kb:read", "sync:read"],
    "kb:write": ["kb:create", "kb:update", "page:write", "source:write"],
    "kb:compile": ["compile:run"],
    "kb:admin": ["kb:delete"],
    "sync:manage": ["sync:read", "sync:manage"],
    "audit:read": ["audit:read"],
    "workspace:admin": [
      "workspace:update",
      "member:manage",
      "apikey:manage",
      "audit:read",
    ],
    "workspace:owner": ["workspace:delete", "workspace:transfer"],
  };

export function hasMinimumRole(role: RbacRole, minimum: RbacRole): boolean {
  return ROLE_WEIGHT[role] >= ROLE_WEIGHT[minimum];
}

export function isRoleAtMost(role: RbacRole, ceiling: RbacRole): boolean {
  return ROLE_WEIGHT[role] <= ROLE_WEIGHT[ceiling];
}

export function canManageRole(
  callerRole: RbacRole,
  targetCurrentRole: RbacRole,
  targetNewRole?: RbacRole,
): boolean {
  if (!isRoleAtMost(targetCurrentRole, callerRole)) {
    return false;
  }
  if (targetNewRole && !isRoleAtMost(targetNewRole, callerRole)) {
    return false;
  }
  return true;
}

export function expandScopesToPermissions(
  scopes: readonly ApiKeyScope[],
): Set<Permission> {
  return new Set(scopes.flatMap((scope) => SCOPE_TO_PERMISSIONS[scope]));
}

export function computeEffectivePermissions(
  role: RbacRole,
  scopes?: readonly ApiKeyScope[] | null,
): Set<Permission> {
  const rolePerms = ROLE_PERMISSIONS[role];
  if (scopes == null) {
    return new Set(rolePerms);
  }
  const scopePerms = expandScopesToPermissions(scopes);
  return new Set([...rolePerms].filter((perm) => scopePerms.has(perm)));
}

export function canGrantPermissions(
  callerPermissions: ReadonlySet<Permission>,
  targetPermissions: ReadonlySet<Permission>,
): boolean {
  for (const perm of targetPermissions) {
    if (!callerPermissions.has(perm)) {
      return false;
    }
  }
  return true;
}
