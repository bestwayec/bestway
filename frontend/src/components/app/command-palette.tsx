"use client";

import * as React from "react";
import {
  BarChart3,
  BookA,
  BookOpen,
  Compass,
  CornerDownLeft,
  Gamepad2,
  GraduationCap,
  LayoutDashboard,
  MessageCircle,
  Plus,
  Search,
  SquarePen,
  Target,
  Trophy,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Skeleton } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import type { ChatThread } from "@/lib/chat-types";
import {
  buildRoleCommandPages,
  COMMAND_GROUP_ORDER,
  filterCommandItems,
  isCommandPaletteShortcut,
  nextActiveIndex,
  type CommandGroupId,
  type CommandPaletteItem,
  type ResolvedCommandItem,
} from "@/lib/command-palette";
import type { GroupListItem, MockExamListItem, Role } from "@/lib/types";
import { cn } from "@/lib/utils";

const OPEN_EVENT = "bw-open-command-palette";
const CACHE_TTL_MS = 60_000;

interface DynamicSearchData {
  role: Role;
  groups: GroupListItem[];
  vocabSets: Array<{ id: string; title: string; level?: string; wordCount?: number }>;
  exams: MockExamListItem[];
  threads: ChatThread[];
  fetchedAt: number;
}

export function openCommandPalette() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_EVENT));
  }
}

function CommandIcon({ iconKey }: { iconKey: CommandPaletteItem["iconKey"] }) {
  const cls = "size-4 shrink-0";
  switch (iconKey) {
    case "dashboard":
      return <LayoutDashboard className={cls} aria-hidden />;
    case "mock":
      return <Target className={cls} aria-hidden />;
    case "examBuilder":
      return <SquarePen className={cls} aria-hidden />;
    case "vocabulary":
      return <BookA className={cls} aria-hidden />;
    case "runner":
      return <Gamepad2 className={cls} aria-hidden />;
    case "messages":
      return <MessageCircle className={cls} aria-hidden />;
    case "groups":
      return <BookOpen className={cls} aria-hidden />;
    case "teacher":
      return <GraduationCap className={cls} aria-hidden />;
    case "results":
      return <BarChart3 className={cls} aria-hidden />;
    case "leaderboard":
      return <Trophy className={cls} aria-hidden />;
    case "action":
      return <Plus className={cls} aria-hidden />;
    default:
      return <Compass className={cls} aria-hidden />;
  }
}

export function CommandPalette({ role }: { role: Role }) {
  const t = useTranslations("commandPalette");
  const tNav = useTranslations("nav");
  const router = useRouter();

  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [loadingDynamic, setLoadingDynamic] = React.useState(false);
  const [dynamicData, setDynamicData] = React.useState<DynamicSearchData | null>(null);
  const dynamicDataRef = React.useRef<DynamicSearchData | null>(null);

  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const listboxId = React.useId();

  const isStaff = role === "teacher" || role === "admin" || role === "super_admin";
  const canSearchWorkspace = role !== "parent";

  const closePalette = React.useCallback(() => {
    setOpen(false);
    setQuery("");
    setActiveIndex(0);
  }, []);

  // Global Ctrl+K / Cmd+K and topbar trigger event
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCommandPaletteShortcut(e)) {
        e.preventDefault();
        setOpen((prev) => {
          if (prev) {
            setQuery("");
            setActiveIndex(0);
            return false;
          }
          return true;
        });
      } else if (e.key === "Escape") {
        closePalette();
      }
    };
    const onOpenEvent = () => setOpen(true);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_EVENT, onOpenEvent);
    };
  }, [closePalette]);

  // Focus input & lazily fetch lightweight workspace entities when opened
  React.useEffect(() => {
    if (!open) return;

    const focusTimer = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const cached = dynamicDataRef.current;
    const isFresh =
      cached !== null &&
      cached.role === role &&
      Date.now() - cached.fetchedAt < CACHE_TTL_MS;
    if (!canSearchWorkspace || isFresh) {
      return () => window.cancelAnimationFrame(focusTimer);
    }

    const controller = new AbortController();
    const { signal } = controller;

    const load = async () => {
      await Promise.resolve();
      if (signal.aborted) return;
      setLoadingDynamic(true);

      try {
        const [groupsRes, vocabRes, examsRes, threadsRes] = await Promise.allSettled([
          isStaff ? api.get<GroupListItem[]>("/groups", undefined, { signal }) : Promise.resolve([]),
          api.get<Array<{ id: string; title: string; level?: string; wordCount?: number }>>(
            "/v1/vocabulary/sets",
            undefined,
            { signal },
          ),
          api.get<MockExamListItem[]>("/mock/exams", undefined, { signal }),
          api.get<{ threads: ChatThread[] }>("/chat/threads", undefined, { signal }),
        ]);

        if (signal.aborted) return;

        // Avoid poisoning the 60s cache if every network request failed (e.g. offline/401/429).
        const anyNetworkSucceeded =
          (isStaff && groupsRes.status === "fulfilled") ||
          vocabRes.status === "fulfilled" ||
          examsRes.status === "fulfilled" ||
          threadsRes.status === "fulfilled";

        if (anyNetworkSucceeded) {
          const next: DynamicSearchData = {
            role,
            groups: groupsRes.status === "fulfilled" && Array.isArray(groupsRes.value) ? groupsRes.value : [],
            vocabSets: vocabRes.status === "fulfilled" && Array.isArray(vocabRes.value) ? vocabRes.value : [],
            exams: examsRes.status === "fulfilled" && Array.isArray(examsRes.value) ? examsRes.value : [],
            threads:
              threadsRes.status === "fulfilled" && Array.isArray(threadsRes.value?.threads)
                ? threadsRes.value.threads
                : [],
            fetchedAt: Date.now(),
          };
          dynamicDataRef.current = next;
          setDynamicData(next);
        }
      } finally {
        if (!signal.aborted) {
          setLoadingDynamic(false);
        }
      }
    };

    void load();

    return () => {
      controller.abort();
      window.cancelAnimationFrame(focusTimer);
    };
  }, [open, role, canSearchWorkspace, isStaff]);

  const allItems = React.useMemo<ResolvedCommandItem[]>(() => {
    const pages: ResolvedCommandItem[] = buildRoleCommandPages(role).map((item) => {
      const resolvedTitle =
        item.titleNamespace === "nav"
          ? tNav.has(item.title)
            ? tNav(item.title)
            : item.title
          : item.titleNamespace === "commandPalette"
            ? t(item.title)
            : item.title;
      const resolvedSubtitle =
        item.subtitle && item.subtitleNamespace === "commandPalette" ? t(item.subtitle) : item.subtitle;
      return { ...item, resolvedTitle, resolvedSubtitle };
    });

    if (!dynamicData || dynamicData.role !== role) return pages;

    const groupItems: ResolvedCommandItem[] = dynamicData.groups.map((g) => ({
      id: `group:${g.id}`,
      group: "groups",
      title: g.name,
      resolvedTitle: g.name,
      resolvedSubtitle: [g.teacherName, t("membersCount", { count: g.studentsCount ?? 0 })]
        .filter(Boolean)
        .join(" · "),
      href: `/groups/${g.id}`,
      keywords: ["group", g.teacherName ?? ""],
      iconKey: "groups",
    }));

    const vocabItems: ResolvedCommandItem[] = dynamicData.vocabSets.map((s) => ({
      id: `vocab:${s.id}`,
      group: "vocabulary",
      title: s.title,
      resolvedTitle: s.title,
      resolvedSubtitle: [s.level, s.wordCount != null ? t("wordsCount", { count: s.wordCount }) : ""]
        .filter(Boolean)
        .join(" · "),
      href: `/vocabulary/${s.id}`,
      keywords: ["vocabulary", "words", s.level ?? ""],
      iconKey: "vocabulary",
    }));

    const examItems: ResolvedCommandItem[] = dynamicData.exams.map((ex) => ({
      id: `exam:${ex.id}`,
      group: "exams",
      title: ex.title,
      resolvedTitle: ex.title,
      resolvedSubtitle: [ex.type?.toUpperCase(), ex.level, t("questionsCount", { count: ex.questionCount ?? 0 })]
        .filter(Boolean)
        .join(" · "),
      href: isStaff ? `/exam-builder/${ex.id}` : `/mock/${ex.id}`,
      keywords: ["exam", "mock", ex.type ?? "", ex.level ?? ""],
      iconKey: "mock",
    }));

    const chatItems: ResolvedCommandItem[] = dynamicData.threads.map((th) => ({
      id: `chat:${th.id}`,
      group: "chats",
      title: th.title,
      resolvedTitle: th.title,
      resolvedSubtitle: th.lastMessage?.preview || th.subtitle || undefined,
      href: `/messages?thread=${encodeURIComponent(th.id)}`,
      keywords: ["chat", "message", th.type, th.subtitle ?? ""],
      iconKey: "messages",
    }));

    return [...pages, ...groupItems, ...vocabItems, ...examItems, ...chatItems];
  }, [role, dynamicData, isStaff, t, tNav]);

  const filtered = React.useMemo(() => {
    const matched = filterCommandItems(allItems, query);
    const hasQuery = query.trim().length > 0;
    const perGroupCap = hasQuery ? 6 : 4;
    const pagesCap = hasQuery ? 8 : 8;
    const counts: Record<CommandGroupId, number> = {
      pages: 0,
      groups: 0,
      vocabulary: 0,
      exams: 0,
      chats: 0,
    };
    const out: ResolvedCommandItem[] = [];
    for (const item of matched) {
      const limit = item.group === "pages" ? pagesCap : perGroupCap;
      if (counts[item.group] >= limit) continue;
      counts[item.group] += 1;
      out.push(item);
    }
    return out;
  }, [allItems, query]);

  const safeActiveIndex =
    filtered.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), filtered.length - 1);

  // Scroll active item into view
  React.useEffect(() => {
    if (!open || safeActiveIndex < 0) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-cmd-index="${safeActiveIndex}"]`);
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [safeActiveIndex, open]);

  const selectItem = React.useCallback(
    (item: ResolvedCommandItem) => {
      closePalette();
      router.push(item.href);
    },
    [closePalette, router],
  );

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex(nextActiveIndex(safeActiveIndex, 1, filtered.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex(nextActiveIndex(safeActiveIndex, -1, filtered.length));
    } else if (e.key === "Enter" && safeActiveIndex >= 0 && filtered[safeActiveIndex]) {
      e.preventDefault();
      selectItem(filtered[safeActiveIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closePalette();
    }
  };

  if (!open) return null;

  const groupLabels: Record<CommandGroupId, string> = {
    pages: t("groupPages"),
    groups: t("groupGroups"),
    vocabulary: t("groupVocabulary"),
    exams: t("groupExams"),
    chats: t("groupChats"),
  };

  // Group filtered items while preserving global flat index for keyboard highlight
  const sections = COMMAND_GROUP_ORDER.map((groupId) => ({
    id: groupId,
    label: groupLabels[groupId],
    entries: filtered
      .map((item, flatIndex) => ({ item, flatIndex }))
      .filter((entry) => entry.item.group === groupId),
  })).filter((sec) => sec.entries.length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-3 pt-12 sm:pt-20 backdrop-blur-xs"
      onClick={closePalette}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("dialogLabel")}
        data-testid="command-palette-dialog"
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-xl max-h-[80dvh] flex-col overflow-hidden rounded-card border border-border bg-surface text-fg shadow-xl"
      >
        {/* Search Input Bar */}
        <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-3">
          <Search className="size-4 shrink-0 text-fg-subtle" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder={t("inputPlaceholder")}
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={
              safeActiveIndex >= 0 && filtered[safeActiveIndex] ? `${listboxId}-${safeActiveIndex}` : undefined
            }
            data-testid="command-palette-input"
            className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
              aria-label={t("clearQuery")}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-control text-fg-muted hover:bg-surface-hover hover:text-fg"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          )}
          <button
            type="button"
            onClick={closePalette}
            aria-label={t("close")}
            className="inline-flex h-7 shrink-0 items-center rounded-control border border-border bg-bg-subtle px-2 text-[11px] font-medium text-fg-muted hover:text-fg"
          >
            Esc
          </button>
        </div>

        {/* Results List */}
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          className="min-h-0 flex-1 overflow-y-auto p-2"
        >
          {sections.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center">
              <Search className="size-6 text-fg-subtle" aria-hidden />
              <p className="text-sm font-semibold text-fg">{t("emptyTitle")}</p>
              <p className="max-w-xs text-xs text-fg-muted">{t("emptyHint")}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {sections.map((section) => (
                <div key={section.id} role="group" aria-label={section.label}>
                  <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">
                    {section.label}
                  </p>
                  <div className="space-y-0.5">
                    {section.entries.map(({ item, flatIndex }) => {
                      const active = flatIndex === safeActiveIndex;
                      return (
                        <button
                          key={item.id}
                          id={`${listboxId}-${flatIndex}`}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-cmd-index={flatIndex}
                          onMouseEnter={() => setActiveIndex(flatIndex)}
                          onClick={() => selectItem(item)}
                          className={cn(
                            "flex w-full items-center gap-3 rounded-field px-2.5 py-2 text-left transition-colors",
                            active
                              ? "bg-brand-subtle text-brand-subtle-fg"
                              : "text-fg hover:bg-surface-hover",
                          )}
                        >
                          <span
                            className={cn(
                              "inline-flex size-8 shrink-0 items-center justify-center rounded-control",
                              active
                                ? "bg-brand text-brand-fg"
                                : "bg-bg-subtle text-fg-muted",
                            )}
                          >
                            <CommandIcon iconKey={item.iconKey} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{item.resolvedTitle}</p>
                            {item.resolvedSubtitle && (
                              <p className="truncate text-xs text-fg-muted">{item.resolvedSubtitle}</p>
                            )}
                          </div>
                          {active && (
                            <CornerDownLeft className="size-3.5 shrink-0 text-brand" aria-hidden />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {loadingDynamic && (
            <div className="mt-3 space-y-1.5 border-t border-border pt-3 px-1" aria-label={t("loadingSearch")}>
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-9 w-full rounded-field" />
              <Skeleton className="h-9 w-full rounded-field" />
            </div>
          )}
        </div>

        {/* Keyboard Shortcut Footer */}
        <div className="hidden items-center justify-between gap-3 border-t border-border bg-bg-subtle px-3.5 py-2 text-[11px] text-fg-muted sm:flex">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded-control border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-fg">
                ↑↓
              </kbd>
              {t("hintNavigate")}
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded-control border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-fg">
                ↵
              </kbd>
              {t("hintSelect")}
            </span>
          </div>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded-control border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-fg">
              Esc
            </kbd>
            {t("hintClose")}
          </span>
        </div>
      </div>
    </div>
  );
}
