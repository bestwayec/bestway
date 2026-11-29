"use client";

import * as React from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn, safeHref } from "@/lib/utils";
import { ALT_SECTION, H2, WRAP } from "./styles";

/**
 * Teacher profile data — rendered from the CMS/backend, never hardcoded.
 * Gallery items ("Name — IELTS 8.5") and `/teachers` records both map here.
 */
export interface TeacherProfile {
  id: string;
  name: string;
  /** Role, e.g. "IELTS Instructor" (teacher specialty / gallery caption). */
  title?: string | null;
  /** Short proof, e.g. "IELTS 8.5" — only shown when the backend provides it. */
  achievement?: string | null;
  photoUrl?: string | null;
  /** Optional external profile / social link. No CTA is rendered without it. */
  profileUrl?: string | null;
  /** Optional seniority badge — only shown when the backend provides it. */
  badge?: string | null;
}

/**
 * Teachers as a horizontal scroll-snap row: swipe on touch screens; from 860px, previous/next buttons
 * appear when the row overflows. No autoplay.
 */
export function Teachers({ teachers }: { teachers: TeacherProfile[] }) {
  const t = useTranslations("home.teachers");
  const trackRef = React.useRef<HTMLUListElement>(null);
  const [edges, setEdges] = React.useState({ prev: false, next: false });

  const update = React.useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setEdges({ prev: el.scrollLeft > 4, next: el.scrollLeft < el.scrollWidth - el.clientWidth - 4 });
  }, []);

  React.useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [update]);

  const scrollBy = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reduce ? "auto" : "smooth" });
  };

  const arrow =
    "inline-flex size-11 items-center justify-center rounded-full border border-bw-line-strong transition-colors hover:border-brand hover:text-brand-hover disabled:pointer-events-none disabled:opacity-35";

  return (
    <section id="teachers" aria-labelledby="teachers-title" className={cn(ALT_SECTION, "scroll-mt-4")}>
      <div className={cn(WRAP, "py-20 min-[860px]:py-24")}>
        <div className="mb-12 flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-[680px]">
            <p className="lbl-landing mb-4">{t("label")}</p>
            <h2 id="teachers-title" className={H2}>{t("title")}</h2>
            <p className="m-0 mt-5 text-fg-subtle">{t("lead")}</p>
          </div>
          {(edges.prev || edges.next) && (
            <div className="hidden gap-2 min-[860px]:flex">
              <button type="button" className={arrow} onClick={() => scrollBy(-1)} disabled={!edges.prev} aria-label={t("previous")}>
                <ArrowLeft className="size-5" aria-hidden />
              </button>
              <button type="button" className={arrow} onClick={() => scrollBy(1)} disabled={!edges.next} aria-label={t("next")}>
                <ArrowRight className="size-5" aria-hidden />
              </button>
            </div>
          )}
        </div>

        <ul
          ref={trackRef}
          aria-label={t("listLabel")}
          className="-mx-5 m-0 flex list-none snap-x snap-mandatory scroll-px-5 gap-5 overflow-x-auto px-5 pb-2 [scrollbar-width:none] min-[860px]:mx-0 min-[860px]:scroll-px-0 min-[860px]:px-0 [&::-webkit-scrollbar]:hidden"
        >
          {teachers.map((teacher) => (
            <li key={teacher.id} className="w-[78%] max-w-[280px] shrink-0 snap-start min-[600px]:w-[44%] min-[860px]:w-[calc((100%-60px)/4)]">
              <TeacherCard teacher={teacher} viewLabel={t("viewProfile")} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function TeacherCard({ teacher, viewLabel }: { teacher: TeacherProfile; viewLabel: string }) {
  const [failed, setFailed] = React.useState(false);
  const href = safeHref(teacher.profileUrl);
  const initials = teacher.name.trim().split(/\s+/).slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join("") || "B";

  return (
    <article className="h-full overflow-hidden rounded-bw-card border border-border bg-surface">
      <div className="relative aspect-[4/5] bg-brand-subtle">
        {teacher.photoUrl && !failed ? (
          // CMS photos come from arbitrary hosts, so a plain lazy <img> rather than next/image.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={teacher.photoUrl}
            alt="" // the name is the heading right below
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
        ) : (
          <span aria-hidden className="font-display absolute inset-0 flex items-center justify-center text-6xl font-extrabold text-brand-hover">
            {initials}
          </span>
        )}
      </div>
      <div className="p-5">
        <h3 className="font-display m-0 text-[22px] leading-tight font-bold">{teacher.name}</h3>
        {teacher.title && <p className="m-0 mt-1 text-sm text-fg-subtle">{teacher.title}</p>}
        {teacher.achievement && (
          <p className="m-0 mt-3">
            <span className="inline-block rounded-full border border-bw-line-strong px-3 py-1 text-sm font-bold">
              {teacher.achievement}
            </span>
          </p>
        )}
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-brand-hover hover:underline"
          >
            {viewLabel}
            <ArrowUpRight className="size-4" aria-hidden />
          </a>
        )}
      </div>
    </article>
  );
}
