export interface IndexLabels {
  files: string;
  directories: string;
}

export const ENGLISH_INDEX_LABELS: IndexLabels = {
  files: "Files",
  directories: "Directories",
};

const INDEX_LABELS: Record<string, IndexLabels> = {
  en: ENGLISH_INDEX_LABELS,
  ar: { files: "ملفات", directories: "مجلدات" },
  bg: { files: "Файлове", directories: "Директории" },
  ca: { files: "Fitxers", directories: "Directoris" },
  cs: { files: "Soubory", directories: "Adresáře" },
  da: { files: "Filer", directories: "Mapper" },
  de: { files: "Dateien", directories: "Verzeichnisse" },
  el: { files: "Αρχεία", directories: "Κατάλογοι" },
  es: { files: "Archivos", directories: "Directorios" },
  fi: { files: "Tiedostot", directories: "Hakemistot" },
  fr: { files: "Fichiers", directories: "Répertoires" },
  he: { files: "קבצים", directories: "תיקיות" },
  hi: { files: "फ़ाइलें", directories: "निर्देशिकाएँ" },
  hr: { files: "Datoteke", directories: "Direktoriji" },
  hu: { files: "Fájlok", directories: "Könyvtárak" },
  id: { files: "Berkas", directories: "Direktori" },
  it: { files: "File", directories: "Cartelle" },
  ja: { files: "ファイル", directories: "ディレクトリ" },
  ko: { files: "파일", directories: "디렉터리" },
  ms: { files: "Fail", directories: "Direktori" },
  nb: { files: "Filer", directories: "Mapper" },
  nl: { files: "Bestanden", directories: "Mappen" },
  no: { files: "Filer", directories: "Mapper" },
  pl: { files: "Pliki", directories: "Katalogi" },
  pt: { files: "Arquivos", directories: "Diretórios" },
  "pt-PT": { files: "Ficheiros", directories: "Diretórios" },
  ro: { files: "Fișiere", directories: "Directoare" },
  ru: { files: "Файлы", directories: "Каталоги" },
  sk: { files: "Súbory", directories: "Adresáre" },
  sl: { files: "Datoteke", directories: "Mape" },
  sr: { files: "Датотеке", directories: "Директоријуми" },
  sv: { files: "Filer", directories: "Kataloger" },
  th: { files: "ไฟล์", directories: "ไดเรกทอรี" },
  tr: { files: "Dosyalar", directories: "Dizinler" },
  uk: { files: "Файли", directories: "Каталоги" },
  vi: { files: "Tập tin", directories: "Thư mục" },
  zh: { files: "文件", directories: "目录" },
  "zh-TW": { files: "檔案", directories: "目錄" },
};

export function resolveIndexLabels(language: string | undefined): IndexLabels {
  if (!language) return ENGLISH_INDEX_LABELS;
  return (
    INDEX_LABELS[language] ??
    INDEX_LABELS[primarySubtag(language)] ??
    ENGLISH_INDEX_LABELS
  );
}

export const ENGLISH_CONCEPT_TYPE = "Reference";

const CONCEPT_TYPE_LABELS: Record<string, string> = {
  en: ENGLISH_CONCEPT_TYPE,
  ar: "مرجع",
  ca: "Referència",
  cs: "Reference",
  da: "Reference",
  de: "Referenz",
  el: "Αναφορά",
  es: "Referencia",
  fr: "Référence",
  hi: "संदर्भ",
  hr: "Referenca",
  id: "Referensi",
  it: "Riferimento",
  ja: "リファレンス",
  ko: "참조",
  ms: "Rujukan",
  nb: "Referanse",
  nl: "Referentie",
  no: "Referanse",
  pt: "Referência",
  ro: "Referință",
  ru: "Справочник",
  sk: "Referencia",
  sr: "Референца",
  sv: "Referens",
  th: "อ้างอิง",
  tr: "Referans",
  uk: "Довідник",
  vi: "Tham khảo",
  zh: "参考",
  "zh-TW": "參考",
};

export function resolveConceptTypeLabel(language: string | undefined): string {
  if (!language) return ENGLISH_CONCEPT_TYPE;
  return (
    CONCEPT_TYPE_LABELS[language] ??
    CONCEPT_TYPE_LABELS[primarySubtag(language)] ??
    ENGLISH_CONCEPT_TYPE
  );
}

function primarySubtag(tag: string): string {
  try {
    return new Intl.Locale(tag).language;
  } catch {
    return tag;
  }
}
