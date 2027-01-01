import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiClientError,
  getApiConnectionScope,
  getAuthMe,
  getAuthStatus,
  logout as logoutApi,
  onApiUnauthorized,
} from "@/api";
import { resetAppQueryState } from "@/lib/queries";
import type {
  ApiConfig,
  AuthMeResponse,
  AuthMeWorkspace,
  AuthPrincipalInfo,
  AuthStatus,
  Permission,
  RbacRole,
  User,
} from "@/types";

export interface AuthContextValue {
  status: AuthStatus | null;
  principal: AuthPrincipalInfo | null;
  user: User | null;
  workspaces: AuthMeWorkspace[];
  loading: boolean;
  authenticated: boolean;
  error: string | null;
  refreshAuth: () => Promise<AuthMeResponse | null>;
  clearSession: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function getIdentityKey(
  principal: AuthPrincipalInfo | null,
  user: User | null,
  workspaces: readonly AuthMeWorkspace[],
) {
  if (!principal) return "anon";
  const wsKey = workspaces
    .map((ws) => `${ws.id}:${ws.role}:${ws.permissions.join(",")}`)
    .sort()
    .join("|");
  const scopes = principal.scopes?.join(",") ?? "";
  const allowedKbs = principal.allowedKbIds?.join(",") ?? "";
  return `${principal.kind}:${user?.id ?? ""}:${principal.apiKeyId ?? ""}:${principal.systemRole ?? ""}:${scopes}:${allowedKbs}:${wsKey}`;
}

export function AuthProvider({
  config,
  onUnauthorized,
  children,
}: {
  config: ApiConfig;
  onUnauthorized?: () => void;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const scope = getApiConnectionScope(config);
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [principal, setPrincipal] = useState<AuthPrincipalInfo | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<AuthMeWorkspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const statusRef = useRef<AuthStatus | null>(null);
  statusRef.current = status;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const requestSeqRef = useRef(0);
  const prevScopeRef = useRef(scope);
  const prevIdentityRef = useRef<string | null>(null);
  const authenticatedScopeRef = useRef<string | null>(null);

  const clearIdentity = useCallback(() => {
    authenticatedScopeRef.current = null;
    setPrincipal(null);
    setUser(null);
    setWorkspaces([]);
  }, []);

  const clearSession = useCallback(async () => {
    requestSeqRef.current += 1;
    prevIdentityRef.current = "anon";
    clearIdentity();
    await resetAppQueryState(queryClient);
  }, [clearIdentity, queryClient]);

  const refreshAuth = useCallback(async (): Promise<AuthMeResponse | null> => {
    const seq = ++requestSeqRef.current;
    setError(null);
    try {
      const nextStatus = await getAuthStatus(config);
      if (seq !== requestSeqRef.current) return null;
      setStatus(nextStatus);
      if (nextStatus.setupRequired) {
        if (
          prevIdentityRef.current !== null &&
          prevIdentityRef.current !== "anon"
        ) {
          await resetAppQueryState(queryClient);
          if (seq !== requestSeqRef.current) return null;
        }
        prevIdentityRef.current = "anon";
        clearIdentity();
        setLoading(false);
        return null;
      }
      try {
        const me = await getAuthMe(config);
        if (seq !== requestSeqRef.current) return null;
        const nextWorkspaces = me.workspaces ?? [];
        const nextIdentity = getIdentityKey(
          me.principal,
          me.user,
          nextWorkspaces,
        );
        if (
          prevIdentityRef.current !== null &&
          prevIdentityRef.current !== nextIdentity
        ) {
          await resetAppQueryState(queryClient);
          if (seq !== requestSeqRef.current) return null;
        }
        prevIdentityRef.current = nextIdentity;
        authenticatedScopeRef.current = scope;
        setPrincipal(me.principal);
        setUser(me.user);
        setWorkspaces(nextWorkspaces);
        setLoading(false);
        return me;
      } catch (err) {
        if (seq !== requestSeqRef.current) return null;
        if (err instanceof ApiClientError && err.status === 401) {
          const wasAnon = prevIdentityRef.current === "anon";
          prevIdentityRef.current = "anon";
          clearIdentity();
          if (!wasAnon) void resetAppQueryState(queryClient);
        } else {
          if (authenticatedScopeRef.current !== scope) {
            prevIdentityRef.current = null;
            clearIdentity();
          }
          setError(err instanceof Error ? err.message : "加载登录状态失败");
        }
        setLoading(false);
        return null;
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return null;
      if (authenticatedScopeRef.current !== scope) {
        prevIdentityRef.current = null;
        clearIdentity();
      }
      setError(err instanceof Error ? err.message : "连接认证服务失败");
      setLoading(false);
      return null;
    }
  }, [config, scope, clearIdentity, queryClient]);

  useEffect(() => {
    if (prevScopeRef.current !== scope) {
      prevScopeRef.current = scope;
      requestSeqRef.current += 1;
      prevIdentityRef.current = null;
      setStatus(null);
      clearIdentity();
      setLoading(true);
      void resetAppQueryState(queryClient);
    } else {
      setLoading(true);
    }
    void refreshAuth();
  }, [scope, refreshAuth, clearIdentity, queryClient]);

  useEffect(
    () =>
      onApiUnauthorized(() => {
        if (!statusRef.current?.authRequired) return;
        requestSeqRef.current += 1;
        prevIdentityRef.current = "anon";
        clearIdentity();
        void resetAppQueryState(queryClient);
        onUnauthorizedRef.current?.();
      }),
    [clearIdentity, queryClient],
  );

  const logout = useCallback(async () => {
    await logoutApi(config).catch(() => undefined);
    await clearSession();
    await refreshAuth();
  }, [config, clearSession, refreshAuth]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      principal,
      user,
      workspaces,
      loading,
      authenticated: principal !== null,
      error,
      refreshAuth,
      clearSession,
      logout,
    }),
    [
      status,
      principal,
      user,
      workspaces,
      loading,
      error,
      refreshAuth,
      clearSession,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export function usePermissions(wsId?: string | null) {
  const { status, principal, workspaces } = useAuth();
  return useMemo(() => {
    const matched = wsId ? workspaces.find((ws) => ws.id === wsId) : undefined;
    const role: RbacRole | null = matched?.role ?? null;
    const permissions: readonly Permission[] = matched?.permissions ?? [];
    const permissionSet = new Set<Permission>(permissions);
    return {
      role,
      permissions,
      hasPermission: (perm: Permission) => permissionSet.has(perm),
      hasAnyPermission: (perms: readonly Permission[]) =>
        perms.some((p) => permissionSet.has(p)),
      canCreateWorkspace: Boolean(
        principal &&
        (principal.kind === "dev_fallback" ||
          principal.systemRole === "platform_admin" ||
          (principal.kind === "session" &&
            (status?.allowWorkspaceCreate ?? true))),
      ),
    };
  }, [status, principal, workspaces, wsId]);
}
