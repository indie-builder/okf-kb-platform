import { createHash } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseYaml, stringify } from "yaml";
import {
  normalizeVirtualPath,
  type OkfFileEntry,
  type OkfStorageBackend,
} from "./storage.js";
const px = path.posix;
const COMPACT_SEQ = /^-(?:\s|$)/u;
const FM_KEY = /^([^:\s][^:]*?)\s*:(.*)$/u;
const STR_FIELDS = [
  "type",
  "title",
  "description",
  "resource",
  "timestamp",
] as const;
const OPT_STR = ["description", "resource", "timestamp"] as const;
const ISO_DT =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/u;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const FM_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const TS_DESC =
  "an ISO 8601 datetime with an explicit UTC offset or a `YYYY-MM-DD` date";
const INDEX_FILE = "index.md";
const EXCLUDED = new Set([INDEX_FILE, "log.md", "INSTRUCTIONS.md"]);
const bunYaml = (() => {
  const b = (globalThis as { Bun?: { YAML?: { parse?: unknown } } }).Bun;
  return typeof b?.YAML?.parse === "function"
    ? (b.YAML.parse as (input: string) => unknown)
    : undefined;
})();
export const OKF_VERSION = "0.3";
export const OPENWIKI_GENERATED_FIELD = "openwiki_generated";
export const OPENWIKI_TRANSLATION_PENDING_FIELD =
  "openwiki_translation_pending";
export const ENGLISH_INDEX_LABELS: IndexLabels = {
  files: "Files",
  directories: "Directories",
};
export const ENGLISH_CONCEPT_TYPE = "Reference";
export const has = Object.hasOwn;
export const cmp = (a: string, b: string) => a.localeCompare(b);
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export const isNonEmpty = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";
export const errMsg = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);
export const sha256 = (s: string): string =>
  createHash("sha256").update(s).digest("hex");
export const decodeSafe = (s: string): string => {
  if (!s.includes("%")) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
export const readTags = (v: unknown, trim = false): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : trim
      ? isNonEmpty(v)
        ? [v.trim()]
        : []
      : typeof v === "string" && v.trim()
        ? [v]
        : [];
export const asRecArr = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : isRecord(v) ? [v] : []).filter(isRecord);
function canFastYaml(block: string, allowNested: boolean): boolean {
  if (block.includes("*")) return false;
  const seen = new Set<string>();
  for (const l of block.split(/\r?\n/u)) {
    if (!l.trim() || /^\s*#/u.test(l)) continue;
    if (/^\s/u.test(l) || COMPACT_SEQ.test(l)) {
      if (
        !allowNested &&
        (/^\s+[^-\s][^:]*:/u.test(l) || /^-\s+[^:]+:/u.test(l))
      )
        return false;
      continue;
    }
    const m = FM_KEY.exec(l);
    if (
      !m ||
      `"'?`.includes(m[1]![0]!) ||
      (!allowNested && m[2]!.includes("{")) ||
      seen.has(m[1]!)
    )
      return false;
    seen.add(m[1]!);
  }
  return true;
}
export const parseYamlFast = (block: string, strict = false): unknown =>
  bunYaml && canFastYaml(block, !strict)
    ? bunYaml(block)
    : parseYaml(`\n${block}`, {
        maxAliasCount: 100,
        schema: "core",
        uniqueKeys: true,
      });
export const parseFrontmatterBlock = (
  block?: string,
): Record<string, unknown> | undefined => {
  if (block === undefined) return undefined;
  try {
    const f = parseYamlFast(block, false);
    return isRecord(f) ? f : undefined;
  } catch {
    return undefined;
  }
};
type Derived = { title: string; type: string };
export type FrontmatterIssue = { code: string; line?: number; message: string };
export type FrontmatterValidation =
  { valid: true } | { valid: false; issues: FrontmatterIssue[] };
export type FrontmatterRepair = { changed: boolean; content: string };
export type PersistedFrontmatterRepair = {
  changed: boolean;
  validation: FrontmatterValidation;
};
export interface IndexLabels {
  files: string;
  directories: string;
}
export interface WikiFrontmatterReport {
  generatedPages: string[];
  missingDescriptionPages: string[];
}
export interface SynchronizeWikiIndexesOptions {
  rootPath?: string;
  labels?: IndexLabels;
  conceptType?: string;
}
export interface GeneratedEvent {
  by: string;
  at?: string;
}
export interface ConceptSnapshot {
  bodyHash: string;
  generated?: GeneratedEvent;
}
export type GeneratedProvenanceSnapshot = ReadonlyMap<string, ConceptSnapshot>;
export interface PersistedGeneratedProvenanceEntry {
  page: string;
  bodyHash: string;
  generated?: { by: string; at?: string };
}
export type PersistedGeneratedProvenanceSnapshot =
  PersistedGeneratedProvenanceEntry[];
export interface FinalizeGeneratedProvenanceOptions {
  producerActorsByPage?: ReadonlyMap<string, string>;
  rootPath?: string;
}
export interface ClaimsVerificationEvent {
  by: string;
  at: string;
}
export interface ClaimsVerificationPageStore {
  discoverPages(): Promise<string[]>;
  readMarkdown(page: string): Promise<string>;
  writeMarkdown(page: string, content: string): Promise<void>;
}
export type ClaimsVerificationChanges = ReadonlyMap<string, string>;
export interface SynchronizeClaimsVerificationOptions {
  excludedPages?: ReadonlySet<string>;
  managedActorPattern?: RegExp;
}
const mkInvalid = (
  code: string,
  message: string,
  line?: number,
): FrontmatterValidation => ({
  issues: [{ code, ...(line ? { line } : {}), message }],
  valid: false,
});
const isAbsent = (v: unknown) =>
  v === null ||
  (typeof v === "string" && !v.trim()) ||
  (Array.isArray(v) && !v.length);
const okDate = (y: number, m: number, d: number) =>
  m >= 1 &&
  m <= 12 &&
  d >= 1 &&
  d <=
    31 -
      (m === 2
        ? y % 4 || (y % 100 === 0 && y % 400)
          ? 3
          : 2
        : ((m - 1) % 7) % 2);
function isTs(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const dm = ISO_DATE.exec(v);
  if (dm) return okDate(+dm[1]!, +dm[2]!, +dm[3]!);
  const dt = ISO_DT.exec(v);
  return Boolean(
    dt &&
    okDate(+dt[1]!, +dt[2]!, +dt[3]!) &&
    +dt[4]! <= 23 &&
    +dt[5]! <= 59 &&
    +dt[6]! <= 60 &&
    (dt[7] === undefined || +dt[7] <= 23) &&
    (dt[8] === undefined || +dt[8] <= 59),
  );
}
const isActor = (v: unknown) =>
  isRecord(v) && isNonEmpty(v.by) && (!has(v, "at") || isTs(v.at));
export const isCurrentOkfStatus = (v: unknown) =>
  v === undefined || isAbsent(v) || v === "draft" || v === "stable";
export function validateOkfFrontmatter(content: string): FrontmatterValidation {
  const ls = content.split(/\r?\n/u);
  if (ls[0] !== "---")
    return mkInvalid(
      "missing_opening_delimiter",
      "File must begin with `---`.",
      1,
    );
  const close = ls.indexOf("---", 1);
  if (close === -1)
    return mkInvalid(
      "missing_closing_delimiter",
      "Opening front matter has no closing `---` delimiter.",
    );
  let f: unknown;
  try {
    f = parseYamlFast(ls.slice(1, close).join("\n"), true);
  } catch (e) {
    return mkInvalid("invalid_yaml", errMsg(e));
  }
  if (!isRecord(f))
    return mkInvalid(
      "invalid_yaml_root",
      "Front matter must be a YAML mapping.",
    );
  const issues: FrontmatterIssue[] = [];
  const add = (cond: boolean, code: string, message: string) => {
    if (cond) issues.push({ code, message });
  };
  add(!has(f, "type"), "missing_type", "Required field `type` is missing.");
  for (const k of STR_FIELDS)
    add(
      has(f, k) && !isNonEmpty(f[k]),
      `invalid_${k}`,
      `Field \`${k}\` must be a non-empty string.`,
    );
  const checks: [string, (v: unknown) => boolean, string][] = [
    [
      "tags",
      (v) => !Array.isArray(v) || v.some((t) => !isNonEmpty(t)),
      "Field `tags` must be a YAML list of non-empty strings.",
    ],
    [
      "generated",
      (v) => !isActor(v),
      `Field \`generated\` must be a mapping with a non-empty string \`by\` (actor) and an optional \`at\` timestamp: ${TS_DESC}.`,
    ],
    [
      "verified",
      (v) => !(Array.isArray(v) ? v : [v]).every(isActor),
      `Field \`verified\` must be a \`{by, at}\` mapping or a YAML list of them, each with a non-empty string \`by\` (actor) and any \`at\` value as a timestamp: ${TS_DESC}.`,
    ],
    [
      "sources",
      (v) =>
        !Array.isArray(v) ||
        v.some((e) => !isRecord(e) || !isNonEmpty(e.resource)),
      "Field `sources` must be a YAML list of mappings, each with a non-empty string `resource`.",
    ],
    [
      "status",
      isAbsent,
      "Field `status` must not be null, blank, or an empty list; omit it to mean `stable`.",
    ],
    [
      "stale_after",
      (v) => !isTs(v),
      `Field \`stale_after\` must be ${TS_DESC}.`,
    ],
  ];
  for (const [k, bad, m] of checks)
    add(has(f, k) && bad(f[k]), `invalid_${k}`, m);
  return issues.length ? { issues, valid: false } : { valid: true };
}
export const validatePersistedFile = (
  b: OkfStorageBackend,
  p: string,
): Promise<FrontmatterValidation> =>
  b
    .read(p)
    .then(validateOkfFrontmatter, (e) =>
      mkInvalid(
        "file_read_failed",
        `Could not read the final Markdown text: ${errMsg(e)}.`,
      ),
    );
export async function repairPersistedFile(
  b: OkfStorageBackend,
  p: string,
  t = "Reference",
): Promise<PersistedFrontmatterRepair> {
  const fail = (code: string, m: string): PersistedFrontmatterRepair => ({
    changed: false,
    validation: mkInvalid(code, m),
  });
  const c = await b.read(p).catch((e) => new Error(errMsg(e)));
  if (c instanceof Error)
    return fail(
      "file_read_failed",
      `Could not read the final Markdown text: ${c.message}.`,
    );
  const rep = repairOkfFrontmatter(c, p, t);
  if (!rep.changed)
    return { changed: false, validation: validateOkfFrontmatter(c) };
  return b.write(p, rep.content).then(
    async () => ({
      changed: true,
      validation: await validatePersistedFile(b, p),
    }),
    (e) =>
      fail(
        "file_write_failed",
        `Could not persist repaired Markdown text: ${errMsg(e)}.`,
      ),
  );
}
export function splitFrontmatter(c: string): { block?: string; body: string } {
  const m = FM_BLOCK.exec(c);
  return m ? { block: m[1], body: c.slice(m[0].length) } : { body: c };
}
export const parseFrontmatterFields = (c: string) =>
  parseFrontmatterBlock(splitFrontmatter(c).block);
export const readFrontmatterField = (
  c: string,
  k: string,
): string | undefined => {
  const v = parseFrontmatterFields(c)?.[k];
  return typeof v === "string" ? v : undefined;
};
function replaceBlock(c: string, key: string, repl: readonly string[]): string {
  const { block, body } = splitFrontmatter(c);
  if (block === undefined)
    return repl.length ? `---\n${repl.join("\n")}\n---\n\n${c}` : c;
  const ls = block.split("\n");
  const start = ls.findIndex((l) =>
    new RegExp(
      `^${key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*:`,
      "u",
    ).test(l),
  );
  if (start === -1)
    return repl.length
      ? `---\n${[...ls, ...repl].join("\n")}\n---\n${body}`
      : c;
  let end = start + 1;
  while (
    end < ls.length &&
    (ls[end] === "" || /^\s/u.test(ls[end]!) || COMPACT_SEQ.test(ls[end]!))
  )
    end += 1;
  const next = [...ls.slice(0, start), ...repl, ...ls.slice(end)];
  return next.length
    ? `---\n${next.join("\n")}\n---\n${body}`
    : body.replace(/^\r?\n/u, "");
}
const setList = (
  c: string,
  k: string,
  items: readonly Record<string, unknown>[],
) =>
  items.length
    ? replaceBlock(c, k, [
        `${k}:`,
        ...stringify([...items], { lineWidth: 0 })
          .trimEnd()
          .split("\n")
          .map((l) => `  ${l}`),
      ])
    : replaceBlock(c, k, []);
const setVal = (c: string, k: string, v: unknown) =>
  replaceBlock(
    c,
    k,
    stringify({ [k]: v }, { lineWidth: 0 })
      .trimEnd()
      .split("\n"),
  );
export const setFrontmatterField = (c: string, k: string, v: string) =>
  replaceBlock(c, k, [`${k}: ${JSON.stringify(v)}`]);
export const setGeneratedEvent = (c: string, by: string, at?: string) =>
  replaceBlock(c, "generated", [
    `generated: { by: ${JSON.stringify(by)}${at === undefined ? "" : `, at: ${JSON.stringify(at)}`} }`,
  ]);
export const setOkfSources = (
  c: string,
  s: readonly Record<string, unknown>[],
) => setList(c, "sources", s);
export const setOkfVerified = (
  c: string,
  e: readonly Record<string, unknown>[],
) => setList(c, "verified", e);
export const removeFrontmatterField = (c: string, k: string) =>
  replaceBlock(c, k, []);
export function deriveMinimalFrontmatter(
  body: string,
  fp: string,
  t = "Reference",
): Derived {
  const h = /^#\s+(.+?)\s*$/mu.exec(body)?.[1]?.trim();
  const base = fp.replace(/^.*\//u, "").replace(/\.md$/iu, "");
  const sp = base.replace(/[-_]+/gu, " ").trim();
  return {
    type: t,
    title: h ?? (sp ? sp[0]!.toUpperCase() + sp.slice(1) : base),
  };
}
export const renderFrontmatter = (f: Derived, o: { generated: boolean }) =>
  `---\ntype: ${JSON.stringify(f.type)}\ntitle: ${JSON.stringify(f.title)}${o.generated ? `\n${OPENWIKI_GENERATED_FIELD}: true` : ""}\n---\n\n`;
export const normalizeConceptContent = (
  c: string,
  p: string,
  t = "Reference",
) => repairOkfFrontmatter(c, p, t);
export function repairOkfFrontmatter(
  content: string,
  fp: string,
  t = "Reference",
): FrontmatterRepair {
  if (validateOkfFrontmatter(content).valid) return { changed: false, content };
  const f = parseFrontmatterFields(content);
  const { body } = splitFrontmatter(content);
  const d = deriveMinimalFrontmatter(body, fp, isNonEmpty(t) ? t : "Reference");
  const rebuild = () => {
    const out = `${renderFrontmatter(d, { generated: true })}${body}`;
    return { changed: out !== content, content: out };
  };
  if (!f) return rebuild();
  let r = content;
  const noType = !isNonEmpty(f.type);
  if (noType)
    r = setVal(
      setFrontmatterField(r, "type", d.type),
      OPENWIKI_GENERATED_FIELD,
      true,
    );
  if ((noType && !has(f, "title")) || (has(f, "title") && !isNonEmpty(f.title)))
    r = setFrontmatterField(r, "title", d.title);
  for (const [k, bad] of [
    ...OPT_STR.map((k): [string, boolean] => [k, !isNonEmpty(f[k])]),
    ["generated", !isActor(f.generated)] as [string, boolean],
    ["status", isAbsent(f.status)] as [string, boolean],
    ["stale_after", !isTs(f.stale_after)] as [string, boolean],
  ])
    if (has(f, k) && bad) r = removeFrontmatterField(r, k);
  if (has(f, "tags")) {
    const tags = Array.isArray(f.tags)
      ? f.tags.filter(isNonEmpty)
      : isNonEmpty(f.tags)
        ? [f.tags]
        : [];
    r = tags.length
      ? setVal(r, "tags", tags)
      : removeFrontmatterField(r, "tags");
  }
  if (has(f, "verified"))
    r = setOkfVerified(r, asRecArr(f.verified).filter(isActor));
  if (has(f, "sources"))
    r = setOkfSources(
      r,
      asRecArr(f.sources).filter((s) => isNonEmpty(s.resource)),
    );
  return validateOkfFrontmatter(r).valid
    ? { changed: r !== content, content: r }
    : rebuild();
}
const INDEX_MAP = Object.fromEntries(
  "en:Files|Directories,ar:ملفات|مجلدات,bg:Файлове|Директории,ca:Fitxers|Directoris,cs:Soubory|Adresáře,da:Filer|Mapper,de:Dateien|Verzeichnisse,el:Αρχεία|Κατάλογοι,es:Archivos|Directorios,fi:Tiedostot|Hakemistot,fr:Fichiers|Répertoires,he:קבצים|תיקיות,hi:फ़ाइलें|निर्देशिकाएँ,hr:Datoteke|Direktoriji,hu:Fájlok|Könyvtárak,id:Berkas|Direktori,it:File|Cartelle,ja:ファイル|ディレクトリ,ko:파일|디렉터리,ms:Fail|Direktori,nb:Filer|Mapper,nl:Bestanden|Mappen,no:Filer|Mapper,pl:Pliki|Katalogi,pt:Arquivos|Diretórios,pt-PT:Ficheiros|Diretórios,ro:Fișiere|Directoare,ru:Файлы|Каталоги,sk:Súbory|Adresáre,sl:Datoteke|Mape,sr:Датотеке|Директоријуми,sv:Filer|Kataloger,th:ไฟล์|ไดเรกทอรี,tr:Dosyalar|Dizinler,uk:Файли|Каталоги,vi:Tập tin|Thư mục,zh:文件|目录,zh-TW:檔案|目錄"
    .split(",")
    .map((e) => e.split(":") as [string, string]),
);
const TYPE_MAP = Object.fromEntries(
  "en:Reference,ar:مرجع,ca:Referència,cs:Reference,da:Reference,de:Referenz,el:Αναφορά,es:Referencia,fr:Référence,hi:संदर्भ,hr:Referenca,id:Referensi,it:Riferimento,ja:リファレンス,ko:참조,ms:Rujukan,nb:Referanse,nl:Referentie,no:Referanse,pt:Referência,ro:Referință,ru:Справочник,sk:Referencia,sr:Референца,sv:Referens,th:อ้างอิง,tr:Referans,uk:Довідник,vi:Tham khảo,zh:参考,zh-TW:參考"
    .split(",")
    .map((e) => e.split(":") as [string, string]),
);
const pickLang = (m: Record<string, string>, lang?: string) => {
  if (!lang) return undefined;
  if (lang in m) return m[lang];
  try {
    return m[new Intl.Locale(lang).language];
  } catch {
    return undefined;
  }
};
export const resolveIndexLabels = (lang?: string): IndexLabels => {
  const v = pickLang(INDEX_MAP, lang);
  if (!v) return ENGLISH_INDEX_LABELS;
  const [files, directories] = v.split("|");
  return { files: files!, directories: directories! };
};
export const resolveConceptTypeLabel = (lang?: string): string =>
  pickLang(TYPE_MAP, lang) ?? ENGLISH_CONCEPT_TYPE;
const eName = (e: OkfFileEntry) => px.basename(e.path.replace(/\/$/u, ""));
const isConcept = (e: OkfFileEntry, n: string) =>
  !e.isDir &&
  Boolean(n) &&
  !n.startsWith(".") &&
  px.extname(n).toLowerCase() === ".md" &&
  !EXCLUDED.has(n);
async function normalizeFile(
  b: OkfStorageBackend,
  p: string,
  t = ENGLISH_CONCEPT_TYPE,
) {
  const n = normalizeConceptContent(await b.read(p), p, t);
  if (n.changed) await b.write(p, n.content);
  return n.content;
}
async function collectDirs(
  b: OkfStorageBackend,
  dir: string,
): Promise<Array<{ entries: OkfFileEntry[]; path: string }>> {
  const entries = await b.list(dir);
  const desc = await Promise.all(
    entries
      .filter((e) => e.isDir && !eName(e).startsWith("."))
      .map((e) => collectDirs(b, px.join(dir, eName(e)))),
  );
  return [...desc.flat(), { entries, path: dir }];
}
function renderRootFm(existing: string | null): string {
  const fresh = `---\nokf_version: ${JSON.stringify(OKF_VERSION)}\n---\n\n`;
  const block =
    existing === null ? undefined : splitFrontmatter(existing).block;
  const fields = block === undefined ? undefined : parseFrontmatterBlock(block);
  if (block === undefined || !fields) return fresh;
  const exp = { ...fields, okf_version: OKF_VERSION };
  const ok = (c: string) => isDeepStrictEqual(parseFrontmatterFields(c), exp);
  const kept = `---\n${block}\n---\n`;
  const ed = setFrontmatterField(kept, "okf_version", OKF_VERSION);
  if (ok(ed)) return `${ed}\n`;
  const re = `---\n${stringify(exp, { lineWidth: 0 }).trimEnd()}\n---\n`;
  return `${ok(re) ? re : kept}\n`;
}
function renderLinks(h: string, ls: [string, string, string?][]): string {
  if (!ls.length) return "";
  ls.sort(([a], [b]) => cmp(a, b));
  return `# ${h}\n\n${ls.map(([href, l, d]) => `- [${l.replace(/[\\[\]]/gu, "\\$&")}](${href})${d ? ` - ${d}` : ""}`).join("\n")}`;
}
export async function synchronizeWikiIndexes(
  b: OkfStorageBackend,
  o: SynchronizeWikiIndexesOptions = {},
): Promise<WikiFrontmatterReport> {
  const root = normalizeVirtualPath(o.rootPath ?? "/");
  const labels = o.labels ?? ENGLISH_INDEX_LABELS;
  const t = o.conceptType ?? ENGLISH_CONCEPT_TYPE;
  const report: WikiFrontmatterReport = {
    generatedPages: [],
    missingDescriptionPages: [],
  };
  for (const dir of await collectDirs(b, root)) {
    const files: [string, string, string?][] = [];
    const dirs: [string, string][] = [];
    for (const e of dir.entries) {
      const n = eName(e);
      if (!n || n.startsWith(".")) continue;
      if (e.isDir) {
        dirs.push([`${encodeURIComponent(n)}/`, n]);
        continue;
      }
      if (!isConcept(e, n)) continue;
      const fp = px.join(dir.path, n);
      const f = parseFrontmatterFields(await normalizeFile(b, fp, t));
      const d = isNonEmpty(f?.description) ? f.description : undefined;
      files.push([
        encodeURIComponent(n),
        isNonEmpty(f?.title) ? f.title : px.basename(n, ".md"),
        d,
      ]);
      const rel = px.relative(root, fp);
      if (f?.[OPENWIKI_GENERATED_FIELD] === true)
        report.generatedPages.push(rel);
      if (d === undefined) report.missingDescriptionPages.push(rel);
    }
    const idx = px.join(dir.path, INDEX_FILE);
    const ex = dir.entries.some((e) => !e.isDir && eName(e) === INDEX_FILE)
      ? await b.read(idx)
      : null;
    const secs = [
      renderLinks(labels.files, files),
      renderLinks(labels.directories, dirs),
    ]
      .filter(Boolean)
      .join("\n\n");
    const next = `${dir.path === root ? renderRootFm(ex) : ""}${secs || `# ${labels.files}`}\n`;
    if (ex !== next) await b.write(idx, next);
  }
  return report;
}
export async function migrateWikiToOkf(
  b: OkfStorageBackend,
  o: { rootPath?: string; conceptType?: string } = {},
): Promise<void> {
  for (const p of await listWikiConceptPaths(
    b,
    normalizeVirtualPath(o.rootPath ?? "/"),
  ))
    await normalizeFile(b, p, o.conceptType ?? ENGLISH_CONCEPT_TYPE);
}
export async function listWikiConceptPaths(
  b: OkfStorageBackend,
  rootPath = "/",
): Promise<string[]> {
  return (await collectDirs(b, normalizeVirtualPath(rootPath)))
    .flatMap((d) =>
      d.entries.flatMap((e) =>
        isConcept(e, eName(e)) ? [px.join(d.path, eName(e))] : [],
      ),
    )
    .sort(cmp);
}
const copyGen = (g?: GeneratedEvent) =>
  g ? { generated: { by: g.by, ...(g.at ? { at: g.at } : {}) } } : {};
export const hashConceptBody = (c: string): string =>
  sha256(splitFrontmatter(c).body);
export const serializeGeneratedProvenance = (
  snap: GeneratedProvenanceSnapshot,
): PersistedGeneratedProvenanceSnapshot =>
  [...snap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([page, { bodyHash, generated }]) => ({
      page,
      bodyHash,
      ...copyGen(generated),
    }));
export const deserializeGeneratedProvenance = (
  persisted: PersistedGeneratedProvenanceSnapshot,
): GeneratedProvenanceSnapshot =>
  new Map(
    persisted.map(({ page, bodyHash, generated }) => [
      page,
      { bodyHash, ...copyGen(generated) },
    ]),
  );
function readGen(c: string): GeneratedEvent | undefined {
  const v = parseFrontmatterFields(c)?.generated;
  return isRecord(v) &&
    isNonEmpty(v.by) &&
    (v.at === undefined || isNonEmpty(v.at))
    ? { by: v.by, ...(typeof v.at === "string" && { at: v.at }) }
    : undefined;
}
export async function snapshotGeneratedProvenance(
  b: OkfStorageBackend,
  rootPath = "/",
): Promise<GeneratedProvenanceSnapshot> {
  const out = new Map<string, ConceptSnapshot>();
  for (const p of await listWikiConceptPaths(b, rootPath)) {
    const c = await b.read(p);
    out.set(p, { bodyHash: hashConceptBody(c), generated: readGen(c) });
  }
  return out;
}
export async function finalizeGeneratedProvenance(
  b: OkfStorageBackend,
  initial: GeneratedProvenanceSnapshot,
  now: string,
  actor0: string,
  o: FinalizeGeneratedProvenanceOptions = {},
): Promise<void> {
  const reqActor = (a: string, suffix = "") => {
    if (!a.trim())
      throw new Error(
        `Generated provenance requires a non-empty producer actor${suffix}.`,
      );
  };
  reqActor(actor0);
  for (const [p, a] of o.producerActorsByPage ?? []) reqActor(a, ` for ${p}`);
  for (const p of await listWikiConceptPaths(b, o.rootPath ?? "/")) {
    const c = await b.read(p).catch(() => null);
    if (c === null) continue;
    const init = initial.get(p);
    const actor = o.producerActorsByPage?.get(p) ?? actor0;
    const [prev, cur] = [init?.generated, readGen(c)];
    const cand =
      init === undefined || init.bodyHash !== hashConceptBody(c)
        ? `${removeFrontmatterField(setGeneratedEvent(c, actor, now), "timestamp").replace(/[\r\n]*$/u, "")}\n`
        : prev && cur?.by === prev.by && cur.at === prev.at
          ? c
          : prev
            ? setGeneratedEvent(c, prev.by, prev.at)
            : removeFrontmatterField(c, "generated");
    const rec = repairOkfFrontmatter(cand, p).content;
    if (rec !== c) await b.write(p, rec).catch(() => undefined);
  }
}
export const createStorageVerificationPageStore = (
  b: OkfStorageBackend,
  rootPath = "/",
): ClaimsVerificationPageStore => ({
  discoverPages: () => listWikiConceptPaths(b, rootPath),
  readMarkdown: (p) => b.read(p),
  writeMarkdown: (p, c) => b.write(p, c),
});
export async function synchronizeClaimsVerification(
  store: ClaimsVerificationPageStore,
  verByPage: ReadonlyMap<string, ClaimsVerificationEvent | null>,
  o: SynchronizeClaimsVerificationOptions = {},
): Promise<ClaimsVerificationChanges> {
  const excl = o.excludedPages ?? new Set<string>();
  const re = o.managedActorPattern ?? /^(?:okf-kb|openwiki)\//u;
  const changes = new Map<string, string>();
  for (const p of await store.discoverPages()) {
    if (excl.has(p)) continue;
    const c = await store.readMarkdown(p);
    const rep = repairOkfFrontmatter(c, p).content;
    const raw = parseFrontmatterFields(rep)?.verified;
    const cur = asRecArr(raw).filter(
      (e): e is Record<string, unknown> & { by: string } =>
        isNonEmpty(e.by) && (e.at === undefined || isNonEmpty(e.at)),
    );
    const active = verByPage.get(p);
    const next = [
      ...cur.filter((e) => !re.test(e.by)),
      ...(active ? [{ ...active }] : []),
    ];
    const proj =
      isDeepStrictEqual(cur, next) && (raw === undefined || Array.isArray(raw))
        ? rep
        : repairOkfFrontmatter(setOkfVerified(rep, next), p).content;
    if (proj !== c) {
      await store.writeMarkdown(p, proj);
      changes.set(p, c);
    }
  }
  return changes;
}
export async function rollbackClaimsVerification(
  store: ClaimsVerificationPageStore,
  orig: ClaimsVerificationChanges,
  pages: readonly string[],
): Promise<void> {
  for (const p of pages) {
    const c = orig.get(p);
    if (c !== undefined) await store.writeMarkdown(p, c);
  }
}
