import { FileText, Loader2, X } from "lucide-react";
import {
  type ComponentType,
  Fragment,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import * as AD from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import * as D from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import * as S from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { ApiConfig } from "@/types";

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
  refreshSignal: number;
  onNotify: NotifyFn;
};
export type FieldSpec = readonly [string, string, string, string?];

export const CLS = {
  bar: "flex min-h-[44px] items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 md:px-6",
  row: "flex flex-wrap items-start justify-between gap-3 px-4 py-3.5 hover:bg-slate-50 md:px-6",
  box: "rounded-lg border border-slate-200 bg-slate-50",
  mono: "font-mono text-xs tabular-nums",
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

export function useLoad<T>(
  ctx: Ctx,
  init: T,
  load: () => Promise<T>,
  fb: string,
  on = true,
) {
  const [data, setData] = useState<T>(init);
  const [loading, setLoading] = useState(on);
  const ref = useRef({ init, load, fb, notify: ctx.onNotify });
  ref.current = { init, load, fb, notify: ctx.onNotify };
  useEffect(() => {
    void [ctx.config, ctx.kbId, ctx.refreshSignal];
    const r = ref.current;
    if (!on) {
      setData(r.init);
      return setLoading(false);
    }
    let ok = true;
    setLoading(true);
    r.load()
      .then((v) => ok && setData(v))
      .catch((e) => ok && r.notify(errMsg(e, r.fb), "error"))
      .finally(() => ok && setLoading(false));
    return () => {
      ok = false;
    };
  }, [ctx.config, ctx.kbId, ctx.refreshSignal, on]);
  return [data, setData, loading] as const;
}

export const dot = (c: string, l?: N, cls = "") => (
  <span className={`inline-flex items-center gap-1.5 text-xs ${cls}`}>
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
    className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 font-medium text-slate-900 hover:text-blue-600 ${cls}`}
  >
    <FileText
      size={13}
      className="shrink-0 text-slate-400"
      aria-hidden="true"
    />
    <span className="truncate">{t}</span>
  </button>
);

export const meta = (items: Array<N | false | null>) => (
  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
    {items.filter(Boolean).map((it, i) => (
      <Fragment key={i}>
        {i > 0 && (
          <span className="text-slate-300" aria-hidden="true">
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
  out: ["outline", "bg-white"],
  muted: ["outline", "bg-white text-slate-600 hover:text-slate-900"],
  danger: [
    "outline",
    "bg-white text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700",
  ],
  ghost: ["ghost", ""],
  gDanger: ["ghost", "text-slate-500 hover:bg-red-50 hover:text-red-700"],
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
  cls = "h-7 w-[124px] bg-white text-xs",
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

export function QualitySectionShell<T extends string = string>(p: {
  title: string;
  loading?: boolean;
  collapsed?: boolean;
  leadDot?: string;
  empty?: N;
  total?: number;
  summary?: N;
  controls?: N;
  children?: N;
  filter?: readonly [T, (v: T) => void, string, Array<readonly [T, string]>];
  toggle?: readonly [boolean, () => void, string, N];
}) {
  const f = p.filter;
  const ctrl = f ? filterSelect(f[0], f[1], f[3], f[2]) : p.controls;
  if (p.loading || p.collapsed)
    return (
      <section className={CLS.bar}>
        {p.loading ? (
          <>
            <div className="flex items-center gap-2.5">
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-3.5 w-28" />
            </div>
            {ctrl && <Skeleton className="h-7 w-[124px] rounded-md" />}
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2 text-xs">
              {p.leadDot && (
                <span
                  className={`size-1.5 shrink-0 rounded-full ${p.leadDot}`}
                  aria-hidden="true"
                />
              )}
              <span className="shrink-0 font-medium text-slate-900">
                {p.title}
              </span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className="truncate text-slate-500">{p.empty}</span>
              {f && f[0] !== "all" && (p.total ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => f[1]("all" as T)}
                  className="shrink-0 cursor-pointer text-blue-600 hover:underline"
                >
                  查看全部 ({p.total})
                </button>
              )}
            </div>
            {ctrl}
          </>
        )}
      </section>
    );
  const hdr = (
    <>
      <h2 className="text-[13.5px] font-semibold text-slate-900">{p.title}</h2>
      {p.summary && (
        <span className={`${CLS.mono} text-slate-500`}>{p.summary}</span>
      )}
    </>
  );
  const t = p.toggle;
  const bar =
    "flex min-h-[44px] w-full items-center justify-between gap-3 bg-slate-50 px-4 py-2.5 md:px-6";
  return (
    <section className="flex flex-col border-b border-slate-200 bg-white">
      {t ? (
        <button
          type="button"
          aria-expanded={t[0]}
          onClick={t[1]}
          className={`${bar} cursor-pointer text-left hover:bg-slate-100/70`}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {t[3]}
            <span
              className={`size-1.5 shrink-0 rounded-full ${t[2]}`}
              aria-hidden="true"
            />
            {hdr}
          </div>
          <span className="shrink-0 text-xs text-slate-500">
            {t[0] ? "收起" : "展开详情"}
          </span>
        </button>
      ) : (
        <div className={`${bar} flex-wrap border-b border-slate-200`}>
          <div className="flex items-center gap-2.5">{hdr}</div>
          {ctrl}
        </div>
      )}
      {p.children}
    </section>
  );
}

export const fields = (
  specs: ReadonlyArray<FieldSpec>,
  vals: Rec,
  onCh: (k: string, v: string) => void,
  dis?: boolean,
) =>
  specs.map(([k, l, ph, o = ""]) => {
    const r = Number(/r(\d+)/.exec(o)?.[1] ?? 0);
    const El = r ? Textarea : Input;
    return (
      <Field key={k} name={k}>
        <FieldLabel>{l}</FieldLabel>
        <El
          rows={r || undefined}
          className={o.includes("mono") ? "font-mono" : undefined}
          value={vals[k] ?? ""}
          disabled={dis}
          onValueChange={(v) => onCh(k, v)}
          placeholder={ph}
          required={o.includes("req")}
        />
      </Field>
    );
  });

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
            {fields(p.specs, vals, (k, v) =>
              setVals((s) => ({ ...s, [k]: v })),
            )}
            <div className="mt-1 flex justify-end gap-2">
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
  m: "bg-slate-50 font-semibold text-slate-500",
  h: "bg-blue-50 font-semibold text-blue-700",
  a: "bg-emerald-50 text-emerald-700",
  d: "bg-red-50 text-red-700",
  c: "text-slate-900",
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
      <div className="px-4 py-4 text-xs text-slate-500 md:px-6">{p.empty}</div>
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
                className="w-20 shrink-0 select-none border-r border-slate-200 px-2 text-right text-[11px] text-slate-400"
              >{`${o.padStart(3)} ${n.padStart(3)}`}</span>
              <span className="flex-1 whitespace-pre px-3">{text || " "}</span>
            </>
          ) : (
            text || " "
          )}
        </div>
      ))}
    </div>
  );
