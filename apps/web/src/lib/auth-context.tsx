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

interface AuthProviderProps {
  config: ApiConfig;
  onUnauthorized?: () => void;
  children: ReactNode;
}

export function AuthProvider({
  config,
  onUnauthorized,
  children,
}: AuthProviderProps) {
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

  const refreshAuth = useCallback(async (): Promise<AuthMeResponse | null> => {
    const seq = ++requestSeqRef.current;
    setError(null);
    try {
      const nextStatus = await getAuthStatus(config);
      if (seq !== requestSeqRef.current) return null;
      setStatus(nextStatus);

      if (nextStatus.setupRequired) {
        setPrincipal(null);
        setUser(null);
        setWorkspaces([]);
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
        if (err instanceof ApiClientError && err.status === 401) {
          setPrincipal(null);
          setUser(null);
          setWorkspaces([]);
          setLoading(false);
          return null;
        }
        setError(err instanceof Error ? err.message : "加载登录状态失败");
        setLoading(false);
        return null;
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return null;
      setError(err instanceof Error ? err.message : "连接认证服务失败");
      setLoading(false);
      return null;
    }
  }, [config]);

  useEffect(() => {
    setLoading(true);
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    return onApiUnauthorized(() => {
      if (!statusRef.current?.authRequired) return;
      clearApiCaches();
      setPrincipal(null);
      setUser(null);
      setWorkspaces([]);
      onUnauthorizedRef.current?.();
    });
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutApi(config);
    } catch {
      clearApiCaches();
    }
    setPrincipal(null);
    setUser(null);
    setWorkspaces([]);
    await refreshAuth();
  }, [config, refreshAuth]);

  const authenticated = principal !== null;

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      principal,
      user,
      workspaces,
      loading,
      authenticated,
      error,
      refreshAuth,
      logout,
    }),
    [
      status,
      principal,
      user,
      workspaces,
      loading,
      authenticated,
      error,
      refreshAuth,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}

export function usePermissions(wsId?: string | null) {
  const { status, principal, workspaces } = useAuth();

  return useMemo(() => {
    const matched = wsId ? workspaces.find((ws) => ws.id === wsId) : undefined;
    const role: RbacRole | null = matched?.role ?? null;
    const permissions: readonly Permission[] = matched?.permissions ?? [];
    const permissionSet = new Set<Permission>(permissions);

    const hasPermission = (perm: Permission): boolean =>
      permissionSet.has(perm);
    const hasAnyPermission = (perms: readonly Permission[]): boolean =>
      perms.some((perm) => permissionSet.has(perm));

    const canCreateWorkspace = Boolean(
      principal &&
      (principal.kind === "dev_fallback" ||
        principal.systemRole === "platform_admin" ||
        (principal.kind === "session" &&
          (status?.allowWorkspaceCreate ?? true))),
    );

    return {
      role,
      permissions,
      hasPermission,
      hasAnyPermission,
      canCreateWorkspace,
    };
  }, [status, principal, workspaces, wsId]);
}
