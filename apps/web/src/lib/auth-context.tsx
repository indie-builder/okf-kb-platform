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
  clearApiCaches,
  getAuthMe,
  getAuthStatus,
  logout as logoutApi,
  onApiUnauthorized,
} from "@/api";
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
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  config,
  onUnauthorized,
  children,
}: {
  config: ApiConfig;
  onUnauthorized?: () => void;
  children: ReactNode;
}) {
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

  const clearIdentity = useCallback(() => {
    setPrincipal(null);
    setUser(null);
    setWorkspaces([]);
  }, []);

  const refreshAuth = useCallback(async (): Promise<AuthMeResponse | null> => {
    const seq = ++requestSeqRef.current;
    setError(null);
    try {
      const nextStatus = await getAuthStatus(config);
      if (seq !== requestSeqRef.current) return null;
      setStatus(nextStatus);
      if (nextStatus.setupRequired) {
        clearIdentity();
        setLoading(false);
        return null;
      }
      try {
        const me = await getAuthMe(config);
        if (seq !== requestSeqRef.current) return null;
        setPrincipal(me.principal);
        setUser(me.user);
        setWorkspaces(me.workspaces ?? []);
        setLoading(false);
        return me;
      } catch (err) {
        if (seq !== requestSeqRef.current) return null;
        if (err instanceof ApiClientError && err.status === 401)
          clearIdentity();
        else setError(err instanceof Error ? err.message : "加载登录状态失败");
        setLoading(false);
        return null;
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return null;
      setError(err instanceof Error ? err.message : "连接认证服务失败");
      setLoading(false);
      return null;
    }
  }, [config, clearIdentity]);

  useEffect(() => {
    setLoading(true);
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(
    () =>
      onApiUnauthorized(() => {
        if (!statusRef.current?.authRequired) return;
        clearApiCaches();
        clearIdentity();
        onUnauthorizedRef.current?.();
      }),
    [clearIdentity],
  );

  const logout = useCallback(async () => {
    try {
      await logoutApi(config);
    } catch {
      clearApiCaches();
    }
    clearIdentity();
    await refreshAuth();
  }, [config, clearIdentity, refreshAuth]);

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
      logout,
    }),
    [status, principal, user, workspaces, loading, error, refreshAuth, logout],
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
