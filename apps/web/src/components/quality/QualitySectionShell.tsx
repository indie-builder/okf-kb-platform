import {
  type QueryKey,
  type UseQueryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Loader2,
  Search,
  X,
} from "lucide-react";
import {
  type ComponentType,
  Fragment,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { ApiClientError } from "@/api";
import {
  PageLoading,
  PageState,
  PageToolbar,
} from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import * as D from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as S from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  isTerminalAccessError,
  purgeQueryData,
  purgeQueryFamily,
} from "@/lib/queries";
import type { ApiConfig, PaginationMeta } from "@/types";

export type NotifyFn = (m: string, t?: "info" | "success" | "error") => void;
type N = ReactNode;
type Rec = Record<string, string>;
type Ic = ComponentType<{
  size?: number;
  className?: string;
  "aria-hidden"?: boolean | "true";
}>;
type Ctx = {
  config: ApiConfig;
  kbId: string;
  refreshSignal?: number;
};
export type FieldSpec = readonly [string, string, string, string?];

export const CLS = {
  bar: "flex min-h-[48px] flex-wrap items-center justify-between gap-2.5 border-b border-border-subtle bg-surface px-6 py-2.5 text-[13px] transition-colors duration-[140ms] ease-[var(--ease-out)]",
  row: "flex flex-wrap items-start justify-between gap-3 px-6 py-3.5 transition-colors duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/70",
  box: "rounded-[10px] border border-border-subtle bg-surface-subtle/60",
  mono: "font-mono text-[12px] tabular-nums",
};

export const errMsg = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;

export function useBusy(notify: NotifyFn) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const run = async (id: string, fn: () => Promise<void>, fb: string) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await fn();
    } catch (e) {
      notify(errMsg(e, fb), "error");
    } finally {
      setBusyId(null);
    }
  };
  return [busyId, run, setBusyId] as const;
}

export function useQueue<
  T extends { pagination?: PaginationMeta },
  TQueryKey extends QueryKey = QueryKey,
>(
  ctx: Ctx,
  name: string,
  filter: string,
  buildQuery: (opts: {
    page: number;
    pageSize: number;
    q?: string;
  }) => UseQueryOptions<T, Error, T, TQueryKey>,
  empty = `暂无${name}`,
  options?: {
    enabled?: boolean;
    familyKey?: readonly unknown[];
    onError?: (error: unknown) => void;
  },
) {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [loc, move] = useState({ filter, page: 1 });
  const page = loc.filter === filter ? loc.page : 1;
  const goto = (page: number) => move({ filter, page });
  useEffect(() => {
    if (query === "") {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(query), 220);
    return () => window.clearTimeout(timer);
  }, [query]);
  const queryOpts = buildQuery({
    page,
    pageSize: 20,
    q: debouncedQuery.trim() || undefined,
  });
  const enabled = (options?.enabled ?? true) && (queryOpts.enabled ?? true);
  const q = useQuery({ ...queryOpts, enabled });
  const terminalError = isTerminalAccessError(q.error);
  const permissionError =
    q.error instanceof ApiClientError &&
    (q.error.status === 401 || q.error.status === 403);
  const data = terminalError ? null : (q.data ?? null);
  const queryKeyRef = useRef(queryOpts.queryKey);
  queryKeyRef.current = queryOpts.queryKey;
  const queryKeyHash = JSON.stringify(queryOpts.queryKey);
  const familyKeyRef = useRef(options?.familyKey);
  familyKeyRef.current = options?.familyKey;
  const familyKeyHash = options?.familyKey
    ? JSON.stringify(options.familyKey)
    : "";
  useEffect(() => {
    if (!terminalError || q.isFetching) return;
    if (permissionError && familyKeyRef.current) {
      purgeQueryFamily(queryClient, familyKeyRef.current);
      return;
    }
    purgeQueryData(queryClient, queryKeyRef.current);
  }, [
    queryClient,
    queryKeyHash,
    familyKeyHash,
    terminalError,
    permissionError,
    q.isFetching,
  ]);
  const onErrorRef = useRef(options?.onError);
  onErrorRef.current = options?.onError;
  const lastErrorSigRef = useRef("");
  useEffect(() => {
    if (!enabled || q.isFetching || !q.error || q.errorUpdatedAt <= 0) return;
    const sig = `${queryKeyHash}:${q.errorUpdatedAt}`;
    if (lastErrorSigRef.current === sig) return;
    lastErrorSigRef.current = sig;
    onErrorRef.current?.(q.error);
  }, [enabled, q.isFetching, q.error, q.errorUpdatedAt, queryKeyHash]);
  const prevRefreshRef = useRef(ctx.refreshSignal);
  const refetchRef = useRef(q.refetch);
  refetchRef.current = q.refetch;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  useEffect(() => {
    if (prevRefreshRef.current === ctx.refreshSignal) return;
    prevRefreshRef.current = ctx.refreshSignal;
    if (enabledRef.current) void refetchRef.current();
  }, [ctx.refreshSignal]);
  const loading = enabled && (q.isPending || (!data && q.isFetching));
  const isFetching = q.isFetching;
  const canStepBackOnFailure = page > 1 && !permissionError;
  const failure =
    enabled && !q.isFetching && q.isError && (!data || terminalError) ? (
      <PageState
        className="border-b border-border-subtle py-6"
        title={"无法加载" + name}
        retry={() => void q.refetch()}
      >
        {canStepBackOnFailure && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => goto(page - 1)}
          >
            <ChevronLeft size={14} aria-hidden />
            上一页
          </Button>
        )}
      </PageState>
    ) : null;
  const refreshWarning =
    q.isError && Boolean(data) && !terminalError ? (
      <div
        role="alert"
        className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] text-warn"
      >
        <span
          className="min-w-0 truncate"
          title={errMsg(q.error, `无法加载${name}`)}
        >
          {`${name}刷新失败，当前保留上次内容`}
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="h-6 shrink-0 bg-surface px-2"
          onClick={() => void q.refetch()}
        >
          重试
        </Button>
      </div>
    ) : null;
  const pager = data?.pagination;
  useEffect(() => {
    if (
      !loading &&
      !q.isError &&
      pager &&
      pager.page === page &&
      page > 1 &&
      pager.totalPages < page
    )
      move({ filter, page: Math.max(1, pager.totalPages) });
  }, [filter, page, pager, loading, q.isError]);
  const change = (value: string) => {
    setQuery(value);
    if (value === "") setDebouncedQuery("");
    goto(1);
  };
  const showSearch = !pager || pager.total > 0 || Boolean(query);
  const search = showSearch ? (
    <InputGroup className="h-8 w-[240px] min-w-0 bg-surface">
      <Search size={14} className="text-muted-foreground" aria-hidden />
      <Input
        aria-label={`筛选${name}`}
        placeholder={`搜索${name}`}
        value={query}
        onValueChange={change}
      />
      <InputClear aria-label={`清空${name}筛选`}>
        <X size={14} />
      </InputClear>
    </InputGroup>
  ) : null;
  const count =
    pager && pager.total > 0 ? (
      <span className="text-[12px] whitespace-nowrap text-muted-foreground tabular-nums">
        共 {pager.total} 条
      </span>
    ) : null;
  const controls = pager && pager.totalPages > 1 && (
    <div className="flex items-center gap-2 text-[12px] text-text-secondary tabular-nums">
      <Button
        size="icon-sm"
        variant="outline"
        aria-label="上一页"
        disabled={loading || !pager.hasPrev}
        onClick={() => goto(page - 1)}
      >
        <ChevronLeft size={14} />
      </Button>
      {pager.page} / {pager.totalPages}
      <Button
        size="icon-sm"
        variant="outline"
        aria-label="下一页"
        disabled={loading || !pager.hasNext}
        onClick={() => goto(page + 1)}
      >
        <ChevronRight size={14} />
      </Button>
    </div>
  );
  const state =
    failure ||
    (loading ? (
      <PageLoading label={`正在加载${name}`} />
    ) : (
      pager?.total === 0 && (
        <PageState
          className="min-h-64"
          icon={<FileText size={18} />}
          title={query ? `没有匹配的${name}` : empty}
          description={query ? "可尝试更换关键词或清空搜索条件。" : undefined}
        >
          {query && (
            <Button variant="outline" size="sm" onClick={() => change("")}>
              清空搜索
            </Button>
          )}
        </PageState>
      )
    ));
  const toolbar = (filter?: N, action?: N) =>
    !filter && !search && !count && !controls && !action ? (
      refreshWarning
    ) : (
      <>
        <PageToolbar
          className="sticky top-0 z-10"
          left={
            <>
              {filter}
              {search}
            </>
          }
          right={
            <>
              {count}
              {controls}
              {action}
            </>
          }
        />
        {refreshWarning}
      </>
    );
  return {
    data,
    query,
    state,
    loading,
    isFetching,
    error: q.error,
    isError: q.isError,
    failure,
    refreshWarning,
    search,
    controls,
    toolbar,
    refresh: () => void q.refetch(),
    reset: () => {
      setQuery("");
      setDebouncedQuery("");
      move({ filter: "", page: 1 });
    },
  };
}

export const dot = (c: string, l?: N, cls = "") => (
  <span className={`inline-flex items-center gap-1.5 text-[12px] ${cls}`}>
    <span
      className={`size-1.5 shrink-0 rounded-full ${c}`}
      aria-hidden="true"
    />
    {l}
  </span>
);

export const pageLink = (t: string, onClick: () => void, cls = "") => (
  <button
    type="button"
    onClick={onClick}
    className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 font-medium text-foreground decoration-border-strong underline-offset-[3px] transition-colors duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:underline ${cls}`}
  >
    <FileText
      size={13}
      className="shrink-0 text-muted-foreground"
      aria-hidden="true"
    />
    <span className="truncate">{t}</span>
  </button>
);

export const meta = (items: Array<N | false | null>) => (
  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted-foreground">
    {items.filter(Boolean).map((it, i) => (
      <Fragment key={i}>
        {i > 0 && (
          <span className="text-border-strong" aria-hidden="true">
            ·
          </span>
        )}
        {it}
      </Fragment>
    ))}
  </div>
);

type Tone = "out" | "muted" | "danger" | "ghost" | "gDanger" | "primary";
const TONE: Record<Tone, ["outline" | "ghost" | "default", string]> = {
  out: ["outline", "bg-surface"],
  muted: [
    "outline",
    "bg-surface text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
  ],
  danger: [
    "outline",
    "bg-surface text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:border-err-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg [@media(hover:hover)_and_(pointer:fine)]:hover:text-err",
  ],
  ghost: ["ghost", ""],
  gDanger: [
    "ghost",
    "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg [@media(hover:hover)_and_(pointer:fine)]:hover:text-err",
  ],
  primary: ["default", ""],
};

export const btn = (
  l: string,
  onClick: () => void,
  Ic?: Ic | null,
  dis?: boolean,
  tone: Tone = "out",
  icCls = "",
  exp?: boolean,
) => {
  const [v, cls] = TONE[tone];
  return (
    <Button
      variant={v}
      size="xs"
      className={cls}
      disabled={dis}
      aria-expanded={exp}
      onClick={onClick}
    >
      {Ic && (
        <Ic
          size={12}
          className={Ic === Loader2 ? "animate-spin" : icCls}
          aria-hidden="true"
        />
      )}
      {l}
    </Button>
  );
};

export function filterSelect<T extends string>(
  val: T,
  onCh: (v: T) => void,
  items: Array<readonly [T, string]>,
  aria: string,
  cls = "h-8 w-[136px] min-w-[128px] bg-surface",
  dis?: boolean,
) {
  const opts = items.map(([value, label]) => ({ value, label }));
  return (
    <S.Select<T>
      items={opts}
      value={val}
      disabled={dis}
      onValueChange={(v) => v !== null && onCh(v)}
    >
      <S.SelectTrigger aria-label={aria} className={cls || undefined}>
        <S.SelectValue />
      </S.SelectTrigger>
      <S.SelectContent>
        {opts.map((o) => (
          <S.SelectItem key={o.value} value={o.value}>
            {o.label}
          </S.SelectItem>
        ))}
      </S.SelectContent>
    </S.Select>
  );
}

export function QualitySectionShell(p: {
  title: string;
  loading?: boolean;
  collapsed?: boolean;
  leadDot?: string;
  empty?: N;
  summary?: N;
  children?: N;
  toggle: readonly [boolean, () => void, string, N];
}) {
  if (p.loading || p.collapsed)
    return (
      <section className={CLS.bar}>
        {p.loading ? (
          <>
            <div className="flex items-center gap-2.5">
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-3.5 w-28" />
            </div>
          </>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
              {p.leadDot && (
                <span
                  className={`size-1.5 shrink-0 rounded-full ${p.leadDot}`}
                  aria-hidden="true"
                />
              )}
              <span className="shrink-0 font-medium text-foreground">
                {p.title}
              </span>
              <span className="text-border-strong" aria-hidden="true">
                ·
              </span>
              <span className="truncate text-muted-foreground">{p.empty}</span>
            </div>
          </>
        )}
      </section>
    );
  const hdr = (
    <>
      <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
        {p.title}
      </h2>
      {p.summary && (
        <span className={`${CLS.mono} text-muted-foreground`}>{p.summary}</span>
      )}
    </>
  );
  const t = p.toggle;
  const bar =
    "flex min-h-[44px] w-full items-center justify-between gap-3 bg-surface-subtle/60 px-6 py-2.5 transition-colors duration-[140ms] ease-[var(--ease-out)]";
  return (
    <section className="flex flex-col border-b border-border-subtle bg-surface">
      <button
        type="button"
        aria-expanded={t[0]}
        onClick={t[1]}
        className={`${bar} cursor-pointer text-left [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/70`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {t[3]}
          <span
            className={`size-1.5 shrink-0 rounded-full ${t[2]}`}
            aria-hidden="true"
          />
          {hdr}
        </div>
        <span className="shrink-0 text-[12px] text-muted-foreground">
          {t[0] ? "收起" : "展开详情"}
        </span>
      </button>
      {p.children}
    </section>
  );
}

export const fields = (
  specs: ReadonlyArray<FieldSpec>,
  vals: Rec,
  onCh: (k: string, v: string) => void,
  dis?: boolean,
  autoFocusFirst = false,
) => {
  const focusIdx = autoFocusFirst
    ? Math.max(
        0,
        specs.findIndex(
          ([k, , , o = ""]) => o.includes("req") && !(vals[k] ?? "").trim(),
        ),
      )
    : -1;
  return specs.map(([k, l, ph, o = ""], idx) => {
    const r = Number(/r(\d+)/.exec(o)?.[1] ?? 0);
    const El = r ? Textarea : Input;
    const isFocus = idx === focusIdx;
    const cls = [r ? "resize-none" : "", o.includes("mono") ? "font-mono" : ""]
      .filter(Boolean)
      .join(" ");
    return (
      <Field key={k} name={k}>
        <FieldLabel>{l}</FieldLabel>
        <El
          rows={r || undefined}
          className={cls || undefined}
          autoFocus={isFocus || undefined}
          data-autofocus={isFocus ? "" : undefined}
          value={vals[k] ?? ""}
          disabled={dis}
          onValueChange={(v) => onCh(k, v)}
          placeholder={ph}
          required={o.includes("req")}
        />
      </Field>
    );
  });
};

export function Modal(p: {
  open: boolean;
  onClose: () => void;
  title: N;
  desc?: N;
  closeLabel: string;
  cls?: string;
  busy?: boolean;
  children?: N;
  specs?: ReadonlyArray<FieldSpec>;
  initial?: Rec;
  onSubmit?: (v: Rec) => void;
  submitLabel?: string;
  variant?: "default" | "destructive";
}) {
  const [vals, setVals] = useState<Rec>(p.initial ?? {});
  const initRef = useRef(p.initial);
  initRef.current = p.initial;
  useEffect(() => {
    if (p.open) setVals(initRef.current ?? {});
  }, [p.open]);
  const miss = p.specs?.some(
    ([k, , , o]) => o?.includes("req") && !(vals[k] ?? "").trim(),
  );
  return (
    <D.Dialog open={p.open} onOpenChange={(o) => !o && !p.busy && p.onClose()}>
      <D.DialogBackdrop />
      <D.DialogContent className={p.cls ?? "max-w-lg"}>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <D.DialogTitle>{p.title}</D.DialogTitle>
            {p.desc && <D.DialogDescription>{p.desc}</D.DialogDescription>}
          </div>
          <D.DialogClose
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={p.closeLabel}
              />
            }
          >
            <X size={15} aria-hidden="true" />
          </D.DialogClose>
        </div>
        {p.children}
        {p.specs && p.onSubmit && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!p.busy && !miss) p.onSubmit?.(vals);
            }}
          >
            {fields(
              p.specs,
              vals,
              (k, v) => setVals((s) => ({ ...s, [k]: v })),
              undefined,
              true,
            )}
            <div className="mt-1 flex justify-end gap-2 border-t border-border-subtle pt-4">
              <D.DialogClose
                render={<Button variant="ghost" size="sm" disabled={p.busy} />}
              >
                取消
              </D.DialogClose>
              <Button
                type="submit"
                variant={p.variant}
                size="sm"
                disabled={p.busy || miss}
              >
                {p.busy && (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                )}
                {p.submitLabel}
              </Button>
            </div>
          </form>
        )}
      </D.DialogContent>
    </D.Dialog>
  );
}

export const Confirm = (p: {
  open: boolean;
  onClose: () => void;
  title: string;
  desc: N;
  confirmLabel: string;
  disabled?: boolean;
  onConfirm: () => void;
}) => (
  <AD.AlertDialog
    open={p.open}
    onOpenChange={(o) => !o && !p.disabled && p.onClose()}
  >
    <AD.AlertDialogBackdrop />
    <AD.AlertDialogContent>
      <AD.AlertDialogTitle>{p.title}</AD.AlertDialogTitle>
      <AD.AlertDialogDescription>{p.desc}</AD.AlertDialogDescription>
      <div className="flex justify-end gap-2">
        <AD.AlertDialogClose disabled={p.disabled}>取消</AD.AlertDialogClose>
        <AD.AlertDialogClose value="confirm" destructive onClick={p.onConfirm}>
          {p.confirmLabel}
        </AD.AlertDialogClose>
      </div>
    </AD.AlertDialogContent>
  </AD.AlertDialog>
);

const DCLS = {
  m: "bg-surface-subtle/80 font-medium text-muted-foreground",
  h: "bg-surface-muted/80 font-medium text-foreground",
  a: "bg-ok-bg text-ok",
  d: "bg-err-bg text-err",
  c: "text-foreground",
} as const;
export type DiffLine = readonly [keyof typeof DCLS, string, string, string];

export function parseDiff(txt: string): readonly [DiffLine[], number, number] {
  let o = 0,
    n = 0,
    add = 0,
    del = 0,
    num = false;
  const lines: DiffLine[] = txt.trim()
    ? txt.split("\n").map((t) => {
        if (/^(?:\+\+\+|---|diff |index )/.test(t)) return ["m", "", "", t];
        if (t.startsWith("@@")) {
          const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(t);
          num = !!m;
          o = m ? +m[1] : 0;
          n = m ? +m[2] : 0;
          return ["h", "", "", t];
        }
        if (t.startsWith("+"))
          return ["a", "", (add++, num ? String(n++) : ""), t];
        if (t.startsWith("-"))
          return ["d", (del++, num ? String(o++) : ""), "", t];
        return ["c", num ? String(o++) : "", num ? String(n++) : "", t];
      })
    : [];
  return [lines, add, del];
}

export const DiffView = (p: {
  lines: DiffLine[];
  keyPrefix: string;
  lineNums?: boolean;
  cls?: string;
  empty?: string;
}) =>
  !p.lines.length ? (
    p.empty ? (
      <div className="px-6 py-4 text-[12px] text-muted-foreground">
        {p.empty}
      </div>
    ) : null
  ) : (
    <div className={`overflow-auto font-mono ${p.cls ?? ""}`}>
      {p.lines.map(([k, o, n, text], i) => (
        <div
          key={`${p.keyPrefix}:${i}`}
          className={`${p.lineNums ? "flex min-w-max" : "whitespace-pre px-3"} ${DCLS[k]}`}
        >
          {p.lineNums ? (
            <>
              <span
                aria-hidden="true"
                className="w-20 shrink-0 select-none border-r border-border-subtle bg-surface-subtle/50 px-2 py-[1px] text-right text-[12px] leading-[1.65] tabular-nums text-muted-foreground"
              >{`${o.padStart(3)} ${n.padStart(3)}`}</span>
              <span className="flex-1 whitespace-pre px-3 py-[1px] leading-[1.65]">
                {text || " "}
              </span>
            </>
          ) : (
            text || " "
          )}
        </div>
      ))}
    </div>
  );
