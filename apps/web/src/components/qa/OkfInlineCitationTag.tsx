import * as I from "lucide-react";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useMemo,
} from "react";
import * as IC from "@/components/ai-elements/inline-citation";
import * as M from "@/components/ai-elements/message";
import * as SR from "@/components/ai-elements/sources";
import * as AD from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import * as D from "@/components/ui/dialog";
import * as DD from "@/components/ui/dropdown-menu";
import { HoverCardTrigger } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import * as H from "./qa-helpers";

type N = ReactNode;
type MenuSpec =
  | readonly [I.LucideIcon | null, string, () => void, boolean?]
  | "-"
  | false
  | null
  | undefined;
const S = {
  close:
    "inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] border border-border bg-surface text-muted-foreground transition-[transform,scale,background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:bg-surface-hover hover:text-foreground",
  tag: "relative -top-[0.12em] mx-[2px] inline-flex h-[18px] min-w-[18px] cursor-pointer items-center justify-center rounded-full border border-transparent px-1 font-mono text-[12px] font-semibold tabular-nums leading-none transition-[transform,scale,background-color,color,border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.95] motion-reduce:active:scale-100",
  card: "w-[316px] rounded-[12px] border border-border bg-surface p-3.5 shadow-[var(--shadow-popover)]",
  link: "flex w-full cursor-pointer items-center justify-between border-t border-border-subtle pt-2 text-left text-[12px] font-medium text-accent-foreground transition-colors duration-[140ms] ease-[var(--ease-out)] hover:text-[var(--brand-blue-hover)]",
  md: "text-[15px] leading-[1.76] text-foreground [&_h2]:font-semibold [&_h2]:tracking-normal [&_h3]:font-semibold [&_h3]:tracking-normal",
  pill: "inline-flex items-center gap-1.5 rounded-[8px] border border-border-subtle bg-surface-subtle/80 px-2.5 py-1 text-[12px] text-foreground transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:border-accent-border hover:bg-accent hover:text-accent-foreground",
  trig: "group/src inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-text-secondary outline-none transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:border-border-strong hover:bg-surface-hover hover:text-foreground",
  inspOn:
    "border-accent-border bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground",
  inspOff:
    "border-border bg-surface text-text-secondary hover:border-border-strong hover:bg-surface-subtle hover:text-foreground",
};

export const QaCitationInspectorContext = createContext<{
  messageId: string | null;
  citationRef: string | null;
}>({ messageId: null, citationRef: null });

export const KbModeIcon = (p: {
  mode?: string | null;
  size?: number;
  className?: string;
}) => {
  const Ic =
    p.mode === "code" ? I.Code2 : p.mode === "docs" ? I.FileText : I.Layers;
  return <Ic size={p.size ?? 12} className={p.className} aria-hidden />;
};

export const TrustDot = (p: {
  status?: T.CitationTrustStatus;
  withLabel?: boolean;
  className?: string;
}) => {
  const t = H.trustStatusMeta(p.status);
  const d = (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        t.dotClass,
        !p.withLabel && p.className,
      )}
      title={p.withLabel ? undefined : t.label}
      aria-hidden
    />
  );
  return p.withLabel ? (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1", p.className)}
    >
      {d}
      {t.label}
    </span>
  ) : (
    d
  );
};

export const dotSep = (
  items: Array<N | false | null | undefined>,
  cls?: string,
) => (
  <div className={cls}>
    {items.filter(Boolean).map((it, i) => (
      <Fragment key={i}>
        {i > 0 && (
          <span className="text-border-strong" aria-hidden>
            ·
          </span>
        )}
        {it}
      </Fragment>
    ))}
  </div>
);

export const iconBtn = (
  Ic: I.LucideIcon,
  label: string,
  onClick: () => void,
  size = 15,
  cls = "size-7",
  disabled?: boolean,
) => (
  <Button
    variant="ghost"
    size="icon-sm"
    disabled={disabled}
    aria-label={label}
    className={cn(
      cls,
      "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
    )}
    onClick={onClick}
  >
    <Ic size={size} aria-hidden />
  </Button>
);

export const msgAct = (
  label: string,
  tooltip: string,
  icon: N,
  cls: string,
  onClick?: () => void,
  disabled?: boolean,
) => (
  <M.MessageAction
    label={label}
    tooltip={tooltip}
    className={cls}
    disabled={disabled}
    onClick={onClick}
  >
    {icon}
  </M.MessageAction>
);

export const menuBtn = (
  items: MenuSpec[],
  align: "start" | "end",
  trigger: N,
) => (
  <DD.DropdownMenu>
    {trigger}
    <DD.DropdownMenuContent align={align}>
      {items.map((it, i) => {
        if (!it) return null;
        if (it === "-") return <DD.DropdownMenuSeparator key={i} />;
        const [Ic, lbl, fn, dest] = it;
        return (
          <DD.DropdownMenuItem key={lbl} destructive={dest} onSelect={fn}>
            {Ic && <Ic size={13} aria-hidden />}
            {lbl}
          </DD.DropdownMenuItem>
        );
      })}
    </DD.DropdownMenuContent>
  </DD.DropdownMenu>
);

export const inspToggle = (
  open: boolean,
  count: number,
  onClick: () => void,
  ariaLabel?: string,
  cls?: string,
) => (
  <Button
    variant={open ? "secondary" : "outline"}
    size="xs"
    aria-label={ariaLabel}
    onClick={onClick}
    className={cn("gap-1.5", open ? S.inspOn : S.inspOff, cls)}
  >
    <I.PanelRight size={13} aria-hidden />
    来源
    {count > 0 && (
      <>
        <span
          className={open ? "text-accent-foreground/60" : "text-border-strong"}
          aria-hidden
        >
          ·
        </span>
        <span className="font-mono text-[12px] tabular-nums">{count}</span>
      </>
    )}
  </Button>
);

export const modalDlg = (
  open: boolean,
  onOpenChange: (o: boolean) => void,
  title: string,
  desc: string,
  closeLabel: string,
  children: N,
  cls?: string,
) => (
  <D.Dialog open={open} onOpenChange={onOpenChange}>
    <D.DialogBackdrop />
    <D.DialogContent className={cls}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <D.DialogTitle>{title}</D.DialogTitle>
          <D.DialogDescription>{desc}</D.DialogDescription>
        </div>
        <D.DialogClose aria-label={closeLabel} className={S.close}>
          <I.X size={15} aria-hidden />
        </D.DialogClose>
      </div>
      {children}
    </D.DialogContent>
  </D.Dialog>
);

export const confirmDlg = (
  open: boolean,
  onOpenChange: (o: boolean) => void,
  title: string,
  desc: string,
  label: string,
  agent: string,
  onConfirm: () => void,
) => (
  <AD.AlertDialog open={open} onOpenChange={onOpenChange}>
    <AD.AlertDialogBackdrop />
    <AD.AlertDialogContent>
      <AD.AlertDialogTitle>{title}</AD.AlertDialogTitle>
      <AD.AlertDialogDescription>{desc}</AD.AlertDialogDescription>
      <div className="flex justify-end gap-2">
        <AD.AlertDialogClose>取消</AD.AlertDialogClose>
        <AD.AlertDialogClose
          value="confirm"
          destructive
          data-agent-confirm={agent}
          onClick={onConfirm}
        >
          {label}
        </AD.AlertDialogClose>
      </div>
    </AD.AlertDialogContent>
  </AD.AlertDialog>
);

export const UserMsg = (p: { text: string; body?: N; children?: N }) => (
  <M.Message from="user" className="max-w-[76%]">
    <M.MessageContent className="rounded-[16px] bg-surface-muted px-4 py-2.5 text-foreground">
      {p.body ?? (
        <p className="m-0 whitespace-pre-wrap text-[15px] leading-[1.6]">
          {p.text}
        </p>
      )}
    </M.MessageContent>
    {p.children}
  </M.Message>
);

export function OkfInlineCitationTag(p: {
  citation: T.KbCitation;
  index: number;
  messageId?: string;
  active?: boolean;
  profile?: T.EffectiveQaProfile;
  onSelect: (c: T.KbCitation) => void;
}) {
  const st = useContext(QaCitationInspectorContext);
  const c = p.citation;
  const isFaq = c.page.startsWith("faq/");
  const on =
    p.active ||
    (Boolean(p.messageId) &&
      st.messageId === p.messageId &&
      st.citationRef === c.ref);
  const repo = c.sources?.find((s) => s.startsWith("repo://"));
  const src = repo ?? c.sources?.[0];
  const cls = cn(
    S.tag,
    on
      ? "border-[var(--brand-blue)] bg-[var(--brand-blue)] text-primary-foreground"
      : "border-accent-border bg-accent text-accent-foreground hover:border-[var(--brand-blue-hover)] hover:bg-[var(--brand-blue-hover)] hover:text-primary-foreground",
  );
  const click = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    p.onSelect(c);
  };
  return (
    <IC.InlineCitation className="align-super">
      <IC.InlineCitationCard openDelay={120} closeDelay={80}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            aria-label={`查看引用 ${p.index}：${c.title ?? c.page}`}
            className={cls}
            onClick={click}
          >
            {p.index}
          </button>
        </HoverCardTrigger>
        <IC.InlineCitationCardBody className={S.card}>
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 text-[12px] text-muted-foreground">
              {dotSep(
                [
                  <span key="k" className="flex min-w-0 items-center gap-1.5">
                    <KbModeIcon
                      mode={c.kbMode}
                      size={11}
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="truncate font-medium text-text-secondary">
                      {c.kbName ?? c.kbId ?? "知识库"}
                    </span>
                  </span>,
                  <TrustDot key="t" status={c.trustStatus} withLabel />,
                ],
                "flex min-w-0 items-center gap-1.5",
              )}
              <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                [{p.index}]
              </span>
            </div>
            <IC.InlineCitationSource
              title={c.title ?? c.page}
              url={
                isFaq
                  ? "标准问答"
                  : c.section
                    ? `${c.page}#${c.section}`
                    : c.page
              }
            >
              {!isFaq && c.heading && (
                <div className="text-[12px] font-medium text-text-secondary">
                  § {c.heading}
                </div>
              )}
            </IC.InlineCitationSource>
            {src && (p.profile === "code" || Boolean(repo)) && (
              <div className="truncate rounded-[6px] border border-border bg-surface-subtle px-2 py-1 font-mono text-[12px] text-text-secondary">
                {src}
              </div>
            )}
            {c.excerpt && (
              <IC.InlineCitationQuote className="line-clamp-2 border-accent-border text-[12px] not-italic text-text-secondary">
                {c.excerpt}
              </IC.InlineCitationQuote>
            )}
            <button
              type="button"
              onClick={() => p.onSelect(c)}
              className={S.link}
            >
              查看原文与依据
              <I.ArrowUpRight size={13} aria-hidden />
            </button>
          </div>
        </IC.InlineCitationCardBody>
      </IC.InlineCitationCard>
    </IC.InlineCitation>
  );
}

export function CitationMarkdown(p: {
  text: string;
  citations: T.KbCitation[];
  messageId: string;
  profile: T.EffectiveQaProfile;
  isAnimating?: boolean;
  mode?: "static" | "streaming";
  onSelect: (c: T.KbCitation) => void;
}) {
  const byIdx = useMemo(
    () => new Map(p.citations.map((c, i) => [c.index ?? i + 1, c])),
    [p.citations],
  );
  const md = useMemo(
    () => H.injectInlineCitationLinks(p.text, p.citations),
    [p.text, p.citations],
  );
  return (
    <M.MessageResponse
      mode={p.mode}
      isAnimating={p.isAnimating}
      linkSafety={{ enabled: false }}
      className={S.md}
      components={{
        a: ({ href, children, ...rest }) => {
          const n = href?.startsWith("#okf-cite-") ? Number(href.slice(10)) : 0;
          const c = n ? byIdx.get(n) : undefined;
          return c ? (
            <OkfInlineCitationTag
              citation={c}
              index={n}
              messageId={p.messageId}
              profile={p.profile}
              onSelect={p.onSelect}
            />
          ) : (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-accent-foreground transition-colors duration-[140ms] ease-[var(--ease-out)] hover:text-[var(--brand-blue-hover)] hover:underline"
              {...rest}
            >
              {children}
            </a>
          );
        },
      }}
    >
      {md}
    </M.MessageResponse>
  );
}

export function CitationPills(p: {
  citations: T.KbCitation[];
  grouped?: boolean;
  showSection?: boolean;
  shareStyle?: boolean;
  onSelect: (c: T.KbCitation) => void;
}) {
  const groups = useMemo(() => {
    if (!p.grouped) return null;
    const m = new Map<
      string,
      { kbName: string; kbMode?: T.KbCitation["kbMode"]; items: T.KbCitation[] }
    >();
    for (const c of p.citations) {
      const k = c.kbId ?? c.kbName ?? "default";
      (
        m.get(k) ??
        m
          .set(k, {
            kbName: c.kbName ?? c.kbId ?? "知识库",
            kbMode: c.kbMode,
            items: [],
          })
          .get(k)!
      ).items.push(c);
    }
    return Array.from(m.values());
  }, [p.grouped, p.citations]);

  const pills = (list: T.KbCitation[], maxW: string) => (
    <div className="flex flex-wrap gap-1.5">
      {list.map((c, i) => (
        <SR.Source
          key={`${c.kbId ?? ""}:${c.ref}`}
          href={`#${c.ref}`}
          className={S.pill}
          onClick={(e) => {
            e.preventDefault();
            p.onSelect(c);
          }}
        >
          <span className="font-mono text-[12px] font-semibold tabular-nums text-accent-foreground">
            [{c.index ?? i + 1}]
          </span>
          <span className={`truncate ${maxW}`}>
            {c.title ?? c.page}
            {p.showSection && c.section && !c.page.startsWith("faq/")
              ? ` § ${c.section}`
              : ""}
          </span>
          <TrustDot status={c.trustStatus} />
        </SR.Source>
      ))}
    </div>
  );
  return (
    <SR.Sources
      className={
        p.shareStyle
          ? "mb-0 overflow-visible rounded-none border-0 bg-transparent"
          : "mb-0"
      }
    >
      <SR.SourcesTrigger count={p.citations.length} className={S.trig}>
        引用来源
        <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
          ({p.citations.length})
        </span>
        <I.ChevronDown
          size={12}
          className="text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none group-data-[open]/src:rotate-180"
          aria-hidden
        />
      </SR.SourcesTrigger>
      <SR.SourcesContent
        className={
          p.shareStyle
            ? "mt-2.5 w-full border-0 bg-transparent p-0"
            : "mt-2.5 w-full gap-2.5"
        }
      >
        {groups
          ? groups.map((g) => (
              <div key={g.kbName} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
                  <KbModeIcon mode={g.kbMode} size={11.5} />
                  {g.kbName}
                  <span className="font-mono tabular-nums text-muted-foreground">
                    ({g.items.length})
                  </span>
                </div>
                {pills(g.items, "max-w-[200px]")}
              </div>
            ))
          : pills(p.citations, "max-w-[220px]")}
      </SR.SourcesContent>
    </SR.Sources>
  );
}
