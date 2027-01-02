import { normalizeWikiPath } from "@okf-kb/shared/markdown";
import type * as T from "@/types";

export type WikiTreeNode =
  | {
      kind: "folder";
      key: string;
      name: string;
      path: string;
      children: WikiTreeNode[];
    }
  | {
      kind: "page";
      key: string;
      name: string;
      path: string;
      page: T.OkfPageSummary;
    };

const isGuide = (path: string) => {
  const norm = normalizeWikiPath(path);
  return (
    norm === "wiki/quickstart.md" ||
    norm === "quickstart.md" ||
    norm === "index.md"
  );
};

export function buildWikiTree(
  pages: readonly T.OkfPageSummary[],
): WikiTreeNode[] {
  const folders = new Map<
    string,
    {
      name: string;
      path: string;
      subfolders: Map<string, string>;
      pages: T.OkfPageSummary[];
    }
  >([["", { name: "", path: "", subfolders: new Map(), pages: [] }]]);

  const ensureFolder = (dir: string) => {
    const existing = folders.get(dir);
    if (existing) return existing;
    const parts = dir.split("/");
    const parentDir = parts.slice(0, -1).join("/");
    const name = parts[parts.length - 1] ?? dir;
    const node = {
      name,
      path: dir,
      subfolders: new Map<string, string>(),
      pages: [] as T.OkfPageSummary[],
    };
    const parent = ensureFolder(parentDir);
    parent.subfolders.set(name, dir);
    folders.set(dir, node);
    return node;
  };

  pages.forEach((page) => {
    const norm = normalizeWikiPath(page.path);
    const slash = norm.lastIndexOf("/");
    ensureFolder(slash === -1 ? "" : norm.slice(0, slash)).pages.push(page);
  });

  const toNodes = (dir: string): WikiTreeNode[] => {
    const entry = folders.get(dir);
    if (!entry) return [];
    const sortedPages: WikiTreeNode[] = [...entry.pages]
      .sort((a, b) => {
        const ra = isGuide(a.path) ? 0 : 1;
        const rb = isGuide(b.path) ? 0 : 1;
        return ra - rb || a.path.localeCompare(b.path);
      })
      .map((page) => ({
        kind: "page",
        key: normalizeWikiPath(page.path),
        name: page.title,
        path: page.path,
        page,
      }));
    const sortedFolders: WikiTreeNode[] = [...entry.subfolders.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, fullPath]) => ({
        kind: "folder",
        key: `dir:${fullPath}`,
        name,
        path: fullPath,
        children: toNodes(fullPath),
      }));
    return [...sortedPages, ...sortedFolders];
  };

  return toNodes("");
}

export function flattenWikiTree(
  nodes: readonly WikiTreeNode[],
): T.OkfPageSummary[] {
  return nodes.flatMap((node) =>
    node.kind === "page" ? [node.page] : flattenWikiTree(node.children),
  );
}

export function defaultExpandedFolders(
  nodes: readonly WikiTreeNode[],
  activePath?: string,
): string[] {
  if (activePath) {
    const target = normalizeWikiPath(activePath);
    const findAncestors = (
      list: readonly WikiTreeNode[],
      trail: string[],
    ): string[] | null => {
      for (const node of list) {
        if (node.kind === "page") {
          if (node.key === target) return trail;
          continue;
        }
        const hit = findAncestors(node.children, [...trail, node.key]);
        if (hit) return hit;
      }
      return null;
    };
    const found = findAncestors(nodes, []);
    if (found && found.length > 0) return found;
  }
  return nodes.filter((node) => node.kind === "folder").map((node) => node.key);
}

export function groupScenariosByDomain(report: T.ScenarioList) {
  const map = new Map<
    string,
    {
      domainPath: string;
      title: string;
      owner?: string;
      state?: T.BusinessDomain["state"];
      hasDomainDoc: boolean;
      items: T.ScenarioReport[];
      readyCount: number;
      reviewCount: number;
    }
  >();

  report.domains.forEach((domain) => {
    map.set(domain.path, {
      domainPath: domain.path,
      title: domain.title,
      owner: domain.owner,
      state: domain.state,
      hasDomainDoc: true,
      items: [],
      readyCount: 0,
      reviewCount: 0,
    });
  });

  let reviewCount = 0;
  report.items.forEach((item) => {
    let group = map.get(item.domainPath);
    if (!group) {
      group = {
        domainPath: item.domainPath,
        title: item.domain || "业务域未关联",
        hasDomainDoc: false,
        items: [],
        readyCount: 0,
        reviewCount: 0,
      };
      map.set(item.domainPath, group);
    }
    group.items.push(item);
    if (item.state === "ready") group.readyCount += 1;
    if (item.state === "review") {
      group.reviewCount += 1;
      reviewCount += 1;
    }
  });

  return {
    groups: [...map.values()],
    invalid: report.invalid,
    totalCount: report.items.length,
    reviewCount,
  };
}
