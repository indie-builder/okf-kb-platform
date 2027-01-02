import * as Sel from "@/components/ui/select";
import type { KbSearchTrust } from "@/types";

const items = [
  { value: "all", label: "默认范围" },
  { value: "current", label: "现行文档" },
  { value: "reviewed", label: "人工核验" },
] satisfies { value: KbSearchTrust; label: string }[];

export function SearchTrustPicker({
  value,
  onChange,
  disabled,
}: {
  value: KbSearchTrust;
  onChange: (value: KbSearchTrust) => void;
  disabled?: boolean;
}) {
  return (
    <Sel.Select<KbSearchTrust>
      items={items}
      value={value}
      onValueChange={(v) => v && onChange(v)}
      disabled={disabled}
    >
      <Sel.SelectTrigger
        aria-label="文档可信范围"
        className="h-8 w-[108px] bg-surface text-[12.5px] max-[420px]:w-[98px]"
      >
        <Sel.SelectValue />
      </Sel.SelectTrigger>
      <Sel.SelectContent>
        {items.map((item) => (
          <Sel.SelectItem key={item.value} value={item.value}>
            {item.label}
          </Sel.SelectItem>
        ))}
      </Sel.SelectContent>
    </Sel.Select>
  );
}

export function SearchTrustHint({ value }: { value: KbSearchTrust }) {
  if (value === "all") return null;
  return (
    <p className="mt-2 text-[12.5px] leading-relaxed text-muted-foreground">
      {value === "reviewed"
        ? "仅匹配带有效人工核验记录的现行 OKF 文档。"
        : "仅匹配正式且未过期、未被替代的 OKF 文档。"}
      已排除存在引用问题的文档、原始资料和标准问答。
    </p>
  );
}
