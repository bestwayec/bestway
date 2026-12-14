import { navForRole } from "@/lib/nav";
import type { Role } from "@/lib/types";

export type CommandGroupId = "pages" | "groups" | "vocabulary" | "exams" | "chats";

export interface CommandPaletteItem {
  id: string;
  group: CommandGroupId;
  /** Translation key in "nav" or "commandPalette" when static, or literal label for dynamic entities. */
  title: string;
  /** Optional namespace hint for static items so UI translates them dynamically. */
  titleNamespace?: "nav" | "commandPalette";
  subtitle?: string;
  subtitleNamespace?: "commandPalette";
  href: string;
  keywords?: string[];
  iconKey:
    | "dashboard"
    | "mock"
    | "examBuilder"
    | "vocabulary"
    | "runner"
    | "messages"
    | "groups"
    | "teacher"
    | "results"
    | "leaderboard"
    | "action"
    | "page";
}

export const COMMAND_GROUP_ORDER: CommandGroupId[] = [
  "pages",
  "groups",
  "vocabulary",
  "exams",
  "chats",
];

const NAV_ICON_MAP: Record<string, CommandPaletteItem["iconKey"]> = {
  dashboard: "dashboard",
  mock: "mock",
  examBuilder: "examBuilder",
  vocabulary: "vocabulary",
  messages: "messages",
  groups: "groups",
  teacherWorkspace: "teacher",
  profile: "results",
  leaderboard: "leaderboard",
};

const NAV_KEYWORDS: Record<string, string[]> = {
  dashboard: ["home", "overview", "bosh sahifa", "dashboard"],
  mock: ["exams", "ielts", "multilevel", "sat", "imtihon", "mock"],
  examBuilder: ["studio", "builder", "create exam", "konstruktor"],
  vocabulary: ["words", "srs", "flashcards", "battle", "lugat"],
  messages: ["chat", "dm", "messenger", "telegram", "xabarlar"],
  groups: ["cohorts", "classes", "guruhlar"],
  teacherWorkspace: ["teacher", "workspace", "ustoz", "cohorts"],
  homework: ["results", "assignments", "vazifa", "natijalar"],
  myHomework: ["assignments", "tasks", "vazifa"],
  leaderboard: ["rank", "top", "xp", "reyting"],
  profile: ["results", "progress", "scores", "natijalar", "profil"],
  attendance: ["davomat"],
  payments: ["billing", "tolov"],
  students: ["users", "oquvchilar"],
  staff: ["teachers", "xodimlar"],
  children: ["parent", "farzand"],
  settings: ["sozlamalar"],
};

const STAFF_ROLES: Role[] = ["teacher", "admin", "super_admin"];
const LEARNING_ROLES: Role[] = ["student", "teacher", "admin", "super_admin"];

/**
 * Builds role-aware core navigation & quick-action entries for the Global Command Palette.
 * Strictly respects role permissions so a student never sees staff-only pages.
 */
export function buildRoleCommandPages(role: Role): CommandPaletteItem[] {
  const seenHrefs = new Set<string>();
  const items: CommandPaletteItem[] = [];

  for (const nav of navForRole(role)) {
    if (seenHrefs.has(nav.href)) continue;
    seenHrefs.add(nav.href);
    items.push({
      id: `page:${nav.key}`,
      group: "pages",
      title: nav.key,
      titleNamespace: "nav",
      href: nav.href,
      keywords: NAV_KEYWORDS[nav.key] ?? [nav.key],
      iconKey: NAV_ICON_MAP[nav.key] ?? "page",
    });
  }

  if (LEARNING_ROLES.includes(role) && !seenHrefs.has("/vocabulary/runner")) {
    seenHrefs.add("/vocabulary/runner");
    items.push({
      id: "page:subway-runner",
      group: "pages",
      title: "subwayRunner",
      titleNamespace: "commandPalette",
      subtitle: "subwayRunnerSub",
      subtitleNamespace: "commandPalette",
      href: "/vocabulary/runner",
      keywords: ["subway", "runner", "game", "arcade", "vocab", "vocabulary", "yugurish"],
      iconKey: "runner",
    });
  }

  if (role === "teacher" && !seenHrefs.has("/teacher")) {
    seenHrefs.add("/teacher");
    items.push({
      id: "page:teacher-workspace",
      group: "pages",
      title: "teacherWorkspace",
      titleNamespace: "nav",
      subtitle: "teacherWorkspaceSub",
      subtitleNamespace: "commandPalette",
      href: "/teacher",
      keywords: ["teacher", "workspace", "cohorts", "ustoz"],
      iconKey: "teacher",
    });
  }

  if (STAFF_ROLES.includes(role) && !seenHrefs.has("/exam-builder/new")) {
    seenHrefs.add("/exam-builder/new");
    items.push({
      id: "action:create-exam",
      group: "pages",
      title: "createExamAction",
      titleNamespace: "commandPalette",
      subtitle: "createExamActionSub",
      subtitleNamespace: "commandPalette",
      href: "/exam-builder/new",
      keywords: ["new exam", "create", "exam builder", "yangi imtihon"],
      iconKey: "action",
    });
  }

  return items;
}

export interface ResolvedCommandItem extends CommandPaletteItem {
  resolvedTitle: string;
  resolvedSubtitle?: string;
}

/**
 * Multi-token, case-insensitive filter with relevance ranking:
 * exact prefix > title substring > subtitle/keyword substring.
 */
export function filterCommandItems<T extends { resolvedTitle: string; resolvedSubtitle?: string; keywords?: string[] }>(
  items: T[],
  query: string,
): T[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return items;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const scored: Array<{ item: T; score: number; index: number }> = [];

  items.forEach((item, index) => {
    const title = item.resolvedTitle.toLowerCase();
    const subtitle = (item.resolvedSubtitle ?? "").toLowerCase();
    const kw = (item.keywords ?? []).join(" ").toLowerCase();
    const haystack = `${title} ${subtitle} ${kw}`;

    if (!tokens.every((token) => haystack.includes(token))) return;

    let score = 1;
    if (title.startsWith(trimmed)) score = 4;
    else if (title.includes(trimmed)) score = 3;
    else if (tokens.every((token) => title.includes(token))) score = 2;

    scored.push({ item, score, index });
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.item);
}

/** Circular keyboard index helper for ArrowUp / ArrowDown navigation. */
export function nextActiveIndex(current: number, delta: 1 | -1, total: number): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return delta > 0 ? 0 : total - 1;
  return (current + delta + total) % total;
}

/** Detects Ctrl+K / Cmd+K shortcut without interfering with AltGr combinations. */
export function isCommandPaletteShortcut(e: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): boolean {
  if (e.altKey) return false;
  return Boolean((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k");
}
