"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  BookOpen,
  CheckCircle2,
  FileSpreadsheet,
  Plus,
  Sparkles,
  Trash2,
  X,
  Upload,
  AlertCircle,
} from "lucide-react";
import type { VocabularyCollection, VocabularyCollectionWordInput } from "@/lib/group-contract.generated";
import { ApiError, api } from "@/lib/api-client";
import { IMPORT_ACCEPT, MAX_IMPORT_BYTES, duplicateIndexes, mergeWithoutDuplicates, readFileText, spreadsheetToParserText } from "@/lib/vocabulary-import";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { PronounceButton, PronunciationSettingsBar } from "@/lib/pronunciation/react";

export interface WordItem extends VocabularyCollectionWordInput {
  part_of_speech?: string;
  context_sentence?: string;
}

export interface VocabularyBuilderProps {
  groupId?: string;
  collection?: VocabularyCollection;
  onSuccess?: (createdSet: any) => void;
  onCancel?: () => void;
}

const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2", "ACADEMIC", "IELTS", "MULTILEVEL", "SAT"];
const EXAM_TRACKS = ["general", "ielts", "multilevel", "sat"] as const;
type ExamTrack = (typeof EXAM_TRACKS)[number];
const ACTIVITY_MODES = ["runner", "quiz", "srs", "any"] as const;
type ActivityMode = (typeof ACTIVITY_MODES)[number];

interface BuilderGroupOption {
  id: string;
  name: string;
  studentCount?: number;
}

export function VocabularyBuilder({ groupId, collection, onSuccess, onCancel }: VocabularyBuilderProps) {
  const t = useTranslations("vocabularyBuilder");
  const tp = useTranslations("pronunciation");
  const te = useTranslations("vocabularyEditor");
  const [editWord, setEditWord] = React.useState<number | null>(null);
  const [title, setTitle] = React.useState(collection?.title ?? "");
  const [description, setDescription] = React.useState(collection?.description ?? "");
  const [level, setLevel] = React.useState(collection?.level ?? "B1");
  const [examTrack, setExamTrack] = React.useState<ExamTrack>(
    ((collection as (VocabularyCollection & { examTrack?: ExamTrack }) | undefined)?.examTrack ?? "general"),
  );
  const [isPublic, setIsPublic] = React.useState(collection?.isPublic ?? true);
  const [words, setWords] = React.useState<WordItem[]>(collection?.words ?? []);

  // Optional one-flow assignment to one or more groups right after saving
  const [assignAfterSave, setAssignAfterSave] = React.useState(false);
  const [teacherGroups, setTeacherGroups] = React.useState<BuilderGroupOption[]>([]);
  const [selectedGroupIds, setSelectedGroupIds] = React.useState<string[]>(groupId ? [groupId] : []);
  const [activityMode, setActivityMode] = React.useState<ActivityMode>("runner");
  const [assignDeadline, setAssignDeadline] = React.useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 3);
    d.setHours(20, 0, 0, 0);
    return d.toISOString().slice(0, 16);
  });
  const [assignMinPass, setAssignMinPass] = React.useState(70);

  React.useEffect(() => {
    if (!assignAfterSave || teacherGroups.length > 0) return;
    let active = true;
    api
      .get<{ groups?: BuilderGroupOption[] }>("/teacher/workspace/overview")
      .then((res) => {
        if (!active || !res?.groups) return;
        setTeacherGroups(res.groups);
      })
      .catch(() => {
        /* ignore if teacher has no workspace overview access */
      });
    return () => {
      active = false;
    };
  }, [assignAfterSave, teacherGroups.length]);

  const toggleGroupSelection = (gid: string) => {
    setSelectedGroupIds((prev) => (prev.includes(gid) ? prev.filter((x) => x !== gid) : [...prev, gid]));
  };

  // Single word inputs
  const [engInput, setEngInput] = React.useState("");
  const [uzbInput, setUzbInput] = React.useState("");
  const [posInput, setPosInput] = React.useState("");
  const [contextInput, setContextInput] = React.useState("");

  // Smart Paste Modal state
  const [isSmartPasteOpen, setIsSmartPasteOpen] = React.useState(false);
  const [rawPasteText, setRawPasteText] = React.useState("");
  const [parsedPreview, setParsedPreview] = React.useState<WordItem[]>([]);
  const [isParsing, setIsParsing] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [pasteError, setPasteError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const duplicates = React.useMemo(() => duplicateIndexes(words), [words]);
  const previewDuplicates = React.useMemo(() => {
    const combined = duplicateIndexes([...words, ...parsedPreview]);
    return new Set([...combined].filter((index) => index >= words.length).map((index) => index - words.length));
  }, [words, parsedPreview]);

  const handleAddSingleWord = () => {
    if (!engInput.trim() || !uzbInput.trim()) return;
    const newWord: WordItem = {
      english: engInput.trim(),
      uzbek: uzbInput.trim(),
      part_of_speech: posInput.trim() || undefined,
      context_sentence: contextInput.trim() || undefined,
    };
    setWords((prev) => [...prev, newWord]);
    setEngInput("");
    setUzbInput("");
    setPosInput("");
    setContextInput("");
  };

  const handleRemoveWord = (index: number) => {
    setWords((prev) => prev.filter((_, i) => i !== index));
  };

  const handleParseRawText = async (text: string = rawPasteText) => {
    if (!text.trim()) return;
    setIsParsing(true);
    setPasteError(null);
    try {
      const res = await api.post<{ words: WordItem[]; count: number }>("/v1/vocabulary/sets/parse-text", {
        rawText: text,
      });
      setParsedPreview(res.words || []);
      if ((res.words || []).length === 0) setPasteError(t("noParsedWords"));
    } catch (err: unknown) {
      // A server answer (auth, validation, rate limit) is shown as-is. Only when the
      // server could not be reached is a local preview offered; saving still goes
      // through the server's validation.
      if (err instanceof ApiError && err.status > 0) {
        setParsedPreview([]);
        setPasteError(err.message || t("saveFailed"));
        return;
      }
      setPasteError(t("offlinePreview"));
      const lines = text.trim().split("\n");
      const fallbackList: WordItem[] = [];
      for (const line of lines) {
        const clean = line.replace(/^\s*(?:\d+[\.\)]|[-•*])\s*/, "").trim();
        const parts = clean.includes("\t") ? clean.split("\t") : clean.split(/\s+-\s+|\s*[—–:=]\s*/);
        if (parts.length >= 2 && parts[0] && parts[1]) {
          fallbackList.push({ english: parts[0].trim(), uzbek: parts[1].trim() });
        }
      }
      setParsedPreview(fallbackList);
    } finally {
      setIsParsing(false);
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    setPasteError(null);
    if (/\.xlsx?$/i.test(file.name)) {
      setPasteError(t("xlsxHint"));
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setPasteError(t("fileTooLarge"));
      return;
    }
    const text = spreadsheetToParserText(file.name, await readFileText(file));
    setRawPasteText(text);
    await handleParseRawText(text);
  };

  const handleApplySmartPaste = () => {
    if (parsedPreview.length > 0) {
      const merged = mergeWithoutDuplicates(words, parsedPreview);
      setWords(merged.words);
      setNotice(merged.skipped > 0 ? t("duplicatesSkipped", { count: merged.skipped }) : null);
      setParsedPreview([]);
      setRawPasteText("");
      setIsSmartPasteOpen(false);
    }
  };

  const handleSubmit = async () => {
    if (!title.trim()) {
      setErrorMsg(t("needTitle"));
      return;
    }
    if (words.length === 0) {
      setErrorMsg(t("needWord"));
      return;
    }
    if (duplicates.size > 0) {
      setErrorMsg(t("duplicatesBlock", { count: duplicates.size }));
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim() || undefined,
        level,
        examTrack,
        groupId: groupId || undefined,
        isPublic,
        words: words.map(word => ({ ...word, synonyms: word.synonyms?.map(item => item.trim()).filter(Boolean) })),
      };
      const res = collection
        ? await api.patch<VocabularyCollection>(`/v1/vocabulary/sets/${encodeURIComponent(collection.id)}`, {
            revision: collection.revision,
            title: payload.title, description: description.trim(), level, examTrack, isPublic,
            words: payload.words.map(({ part_of_speech, context_sentence, ...word }) => ({
              ...word,
              partOfSpeech: word.partOfSpeech ?? part_of_speech,
              contextSentence: word.contextSentence ?? context_sentence,
            })),
          })
        : await api.post<VocabularyCollection>("/v1/vocabulary/sets", payload);

      if (assignAfterSave && selectedGroupIds.length > 0 && res?.id) {
        await api.post("/v1/teacher/vocabulary/assign", {
          vocabularySetId: res.id,
          groupIds: selectedGroupIds,
          activityMode,
          title: payload.title,
          deadline: new Date(assignDeadline).toISOString(),
          minPassPercent: assignMinPass,
        });
        setNotice(t("assignSuccess", { count: selectedGroupIds.length }));
      }
      if (onSuccess) {
        onSuccess(res);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || t("saveFailed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  function updateWord(index: number, patch: Partial<WordItem>) {
    setWords(current => current.map((word, i) => i === index ? { ...word, ...patch } : word));
  }

  return (
    <div className="max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xl">
      {/* Sticky Header */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-6 py-4">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-fg flex items-center gap-2">
            <BookOpen className="h-6 w-6 shrink-0 text-brand" />
            <span className="truncate">{t("title")}</span>
          </h2>
          <p className="text-sm text-fg-muted mt-0.5">
            {t("subtitle")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => setIsSmartPasteOpen(true)}
            className="border-brand/40 text-brand hover:bg-brand-hover/10"
          >
            <Sparkles className="mr-2 h-4 w-4 text-brand" />
            {t("smartPaste")}
          </Button>
          {onCancel && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onCancel}
              aria-label={t("cancel")}
              title={t("cancel")}
              className="text-fg-muted hover:text-fg"
            >
              <X className="h-5 w-5" />
            </Button>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-6">

      {notice && (
        <p role="status" className="rounded-xl border border-border bg-bg-subtle p-3 text-sm text-fg-muted">{notice}</p>
      )}

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl bg-danger/10 p-4 text-sm text-danger border border-danger/20">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Meta Inputs */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="md:col-span-2 space-y-2">
          <label htmlFor="vb-title" className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            {t("setTitle")}
          </label>
          <Input
            id="vb-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("setTitlePlaceholder")}
            className="bg-bg"
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="vb-level" className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            {t("level")}
          </label>
          <select
            id="vb-level"
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            className="w-full h-10 px-3 rounded-md border border-input bg-bg text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-brand"
          >
            {LEVELS.map((lvl) => (
              <option key={lvl} value={lvl}>
                {lvl}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor="vb-exam-track" className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            {t("examTrack")}
          </label>
          <select
            id="vb-exam-track"
            data-testid="vb-exam-track"
            value={examTrack}
            onChange={(e) => setExamTrack(e.target.value as ExamTrack)}
            className="w-full h-10 px-3 rounded-md border border-input bg-bg text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-brand"
          >
            <option value="general">{t("trackGeneral")}</option>
            <option value="ielts">{t("trackIelts")}</option>
            <option value="multilevel">{t("trackMultilevel")}</option>
            <option value="sat">{t("trackSat")}</option>
          </select>
        </div>
      </div>

      <div className="space-y-2">
        <label htmlFor="vb-description" className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
          {t("description")}
        </label>
        <Input
          id="vb-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("descriptionPlaceholder")}
          className="bg-bg"
        />
      </div>

      {/* Add single word row */}
      <div className="rounded-xl border border-dashed border-border bg-bg-subtle/30 p-4 space-y-3">
        <span className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
          {t("addWord")}
        </span>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            value={engInput}
            onChange={(e) => setEngInput(e.target.value)}
            placeholder={t("englishPlaceholder")}
            aria-label={t("colEnglish")}
            className="bg-bg w-full"
          />
          <Input
            value={uzbInput}
            onChange={(e) => setUzbInput(e.target.value)}
            placeholder={t("uzbekPlaceholder")}
            aria-label={t("colUzbek")}
            className="bg-bg w-full"
          />
          <Input
            value={posInput}
            onChange={(e) => setPosInput(e.target.value)}
            placeholder={t("posPlaceholder")}
            aria-label={t("colPos")}
            className="bg-bg w-full"
          />
          <div className="flex items-center gap-2 min-w-0">
            <Input
              value={contextInput}
              onChange={(e) => setContextInput(e.target.value)}
              placeholder={t("contextPlaceholder")}
              aria-label={t("colContext")}
              className="bg-bg flex-1 min-w-0"
              onKeyDown={(e) => e.key === "Enter" && handleAddSingleWord()}
            />
            <Button
              type="button"
              onClick={handleAddSingleWord}
              aria-label={t("addWordButton")}
              disabled={!engInput.trim() || !uzbInput.trim()}
              className="bg-brand hover:bg-brand-hover text-brand-fg shrink-0"
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Words List Table */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-fg flex items-center gap-2">
            <span>{t("wordsTitle")}</span>
            <Badge variant="neutral" className="border-brand/40 text-brand">
              {t("wordCount", { count: words.length })}
            </Badge>
          </h3>
          {words.length > 0 && (
            <button
              type="button"
              onClick={() => setWords([])}
              className="text-xs text-danger hover:underline"
            >
              {t("clearAll")}
            </button>
          )}
        </div>

        {words.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border p-8 text-center text-fg-muted">
            <p className="text-sm">{t("emptyWords")}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsSmartPasteOpen(true)}
              data-testid="vb-empty-smart-paste"
              className="border-brand/40 text-brand hover:bg-brand-hover/10"
            >
              <Sparkles className="mr-2 h-4 w-4 text-brand" />
              {t("smartPaste")}
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border max-h-80 overflow-y-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-bg-subtle text-fg-muted sticky top-0 z-10 text-xs uppercase tracking-wider">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">#</th>
                  <th className="py-2.5 px-4 font-semibold">{t("colEnglish")}</th>
                  <th className="py-2.5 px-4 font-semibold">{t("colUzbek")}</th>
                  <th className="py-2.5 px-4 font-semibold">{t("colPos")}</th>
                  <th className="py-2.5 px-4 font-semibold">{t("colContext")}</th>
                  <th className="py-2.5 px-4 font-semibold text-right whitespace-nowrap">{t("colAction")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {words.map((w, idx) => (
                  <React.Fragment key={w.id ?? idx}>
                  <tr key={idx} className={duplicates.has(idx) ? "bg-warning/10" : "hover:bg-bg-subtle/50 transition-colors"}>
                    <td className="py-2.5 px-4 text-fg-muted font-mono text-xs">{idx + 1}</td>
                    <td className="py-2.5 px-4 font-medium text-fg">
                      {w.english}
                      {duplicates.has(idx) && <Badge className="ml-2 border border-warning/40 bg-warning/10 text-fg">{t("duplicate")}</Badge>}
                    </td>
                    <td className="py-2.5 px-4 text-brand font-medium">{w.uzbek}</td>
                    <td className="py-2.5 px-4 text-xs text-fg-muted">{w.partOfSpeech || w.part_of_speech || "—"}</td>
                    <td className="py-2.5 px-4 text-xs text-fg-muted max-w-xs truncate">
                      {w.contextSentence || w.context_sentence || "—"}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
                        <button
                          type="button"
                          className="underline whitespace-nowrap"
                          aria-expanded={editWord === idx}
                          onClick={() => setEditWord(editWord === idx ? null : idx)}
                        >
                          {te("editWord")}
                        </button>
                        <button
                          type="button"
                          onClick={() => { handleRemoveWord(idx); setEditWord(null); }}
                          className="inline-flex items-center justify-center text-fg-muted hover:text-danger transition-colors p-1 shrink-0"
                          aria-label={t("removeWord", { word: w.english })}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  {editWord === idx && <tr><td colSpan={6} className="p-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      {([
                        ["english", t("colEnglish")], ["uzbek", t("colUzbek")],
                        ["definition", te("definition")], ["contextSentence", t("colContext")],
                        ["partOfSpeech", t("colPos")], ["pronunciation", te("pronunciation")],
                        ["audioUrl", te("audio")],
                      ] as const).map(([key, label]) => (
                        <label className="grid gap-1" key={key}>{label}
                          <Input value={w[key] ?? (key === "contextSentence" ? w.context_sentence : key === "partOfSpeech" ? w.part_of_speech : "") ?? ""}
                            onChange={event => updateWord(idx, { [key]: event.target.value })} />
                        </label>
                      ))}
                      <label className="grid gap-1">{te("synonyms")}
                        <Input value={(w.synonyms ?? []).join(",")} onChange={event => updateWord(idx, { synonyms: event.target.value.split(",") })} />
                      </label>
                      <label className="grid gap-1">{te("wordLevel")}
                        <select className="rounded-field border border-border bg-surface p-2" value={w.level ?? ""} onChange={event => updateWord(idx, { level: event.target.value })}>
                          <option value="">{te("inherit")}</option>{LEVELS.map(level => <option key={level}>{level}</option>)}
                        </select>
                      </label>
                    </div>
                    {/* Teacher check: hear exactly what students will hear (stored audio first, then the browser voice). */}
                    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-field border border-border bg-bg-subtle p-2 text-xs" data-testid="builder-pronunciation">
                      <PronounceButton text={w.english} audioUrl={w.audioUrl || null} resetKey={`${idx}:${w.english}:${w.audioUrl ?? ""}`} size="sm" label={tp("play")} />
                      <span className={w.audioUrl ? "text-fg-muted" : "text-warning"}>
                        {w.audioUrl ? tp("storedAudio") : tp("noStoredAudio")}
                      </span>
                      {w.pronunciation && <span className="font-mono text-fg-muted">{w.pronunciation}</span>}
                      <PronunciationSettingsBar />
                    </div>
                  </td></tr>}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Optional Assign to Group(s) Flow */}
      <div className="rounded-xl border border-border bg-bg-subtle/30 p-4 space-y-3" data-testid="vb-assign-panel">
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            data-testid="vb-assign-toggle"
            checked={assignAfterSave}
            onChange={(e) => setAssignAfterSave(e.target.checked)}
            className="mt-0.5 rounded border-input text-brand focus:ring-brand h-4 w-4"
          />
          <span>
            <span className="block text-sm font-semibold text-fg">{t("assignNowToggle")}</span>
            <span className="block text-xs text-fg-muted">{t("assignNowHint")}</span>
          </span>
        </label>

        {assignAfterSave && (
          <div className="grid gap-3 pt-2 border-t border-border sm:grid-cols-2">
            <div className="sm:col-span-2 space-y-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{t("selectGroups")}</span>
              {teacherGroups.length === 0 ? (
                <p className="text-xs text-fg-muted">{t("noActiveGroups")}</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {teacherGroups.map((g) => {
                    const checked = selectedGroupIds.includes(g.id);
                    return (
                      <label
                        key={g.id}
                        className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer transition ${
                          checked ? "border-brand bg-brand/10 text-fg" : "border-border bg-surface text-fg-muted"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleGroupSelection(g.id)}
                          className="h-3.5 w-3.5 rounded text-brand"
                        />
                        <span>{g.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="vb-activity-mode" className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
                {t("activityMode")}
              </label>
              <select
                id="vb-activity-mode"
                data-testid="vb-activity-mode"
                value={activityMode}
                onChange={(e) => setActivityMode(e.target.value as ActivityMode)}
                className="w-full h-10 px-3 rounded-md border border-input bg-bg text-sm"
              >
                <option value="runner">{t("activityRunner")}</option>
                <option value="quiz">{t("activityQuiz")}</option>
                <option value="srs">{t("activitySrs")}</option>
                <option value="any">{t("activityAny")}</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="vb-assign-deadline" className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
                {t("assignDeadline")}
              </label>
              <Input
                id="vb-assign-deadline"
                type="datetime-local"
                value={assignDeadline}
                onChange={(e) => setAssignDeadline(e.target.value)}
                className="bg-bg"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="vb-assign-pass" className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
                {t("assignMinPass")}: {assignMinPass}%
              </label>
              <input
                id="vb-assign-pass"
                type="range"
                min={50}
                max={100}
                step={5}
                value={assignMinPass}
                onChange={(e) => setAssignMinPass(Number(e.target.value))}
                className="w-full accent-brand"
              />
            </div>
          </div>
        )}
      </div>

      </div>

      {/* Sticky Footer Submit */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-6 py-4">
        <label className="flex items-center gap-2 cursor-pointer text-sm text-fg-muted">
          <input
            type="checkbox"
            checked={isPublic}
            onChange={(e) => setIsPublic(e.target.checked)}
            className="rounded border-input text-brand focus:ring-brand h-4 w-4"
          />
          {t("public")}
        </label>
        <div className="flex items-center gap-2">
          {onCancel && (
            <Button type="button" variant="ghost" onClick={onCancel}>
              {t("cancel")}
            </Button>
          )}
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={isSubmitting || words.length === 0}
            className="bg-brand hover:bg-brand-hover text-brand-fg px-6 font-semibold shadow-lg"
          >
            {isSubmitting ? t("saving") : collection ? te("save") : t("publish")}
          </Button>
        </div>
      </div>

      {/* Smart Paste Dialog */}
      {isSmartPasteOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
            {/* Sticky Smart Paste Header */}
            <div className="shrink-0 flex items-center justify-between border-b border-border bg-surface px-6 py-4">
              <h3 className="text-lg font-bold text-fg flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-brand" />
                {t("smartPaste")}
              </h3>
              <button
                type="button"
                aria-label={t("cancel")}
                onClick={() => setIsSmartPasteOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Scrollable Smart Paste Body */}
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 space-y-4">
              <p className="text-xs text-fg-muted leading-relaxed">
                {t("pasteHint")} <code>apple - olma</code>, <code>1. banana : banan</code>, <code>• car = mashina</code>
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={IMPORT_ACCEPT}
                  className="sr-only"
                  aria-label={t("importFile")}
                  onChange={(event) => { void handleImportFile(event.target.files?.[0]); event.target.value = ""; }}
                />
                <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} disabled={isParsing}>
                  <Upload className="mr-2 h-4 w-4" aria-hidden />
                  {t("importFile")}
                </Button>
                <span className="text-xs text-fg-muted">{t("importHint")}</span>
              </div>

              {pasteError && <p role="alert" className="text-xs text-danger">{pasteError}</p>}

              <textarea
                rows={7}
                value={rawPasteText}
                onChange={(e) => setRawPasteText(e.target.value)}
                aria-label={t("smartPaste")}
                placeholder={`${t("pasteExample")}\n1. environment - atrof-muhit\n2. pollution — ifloslanish\n• recycle : qayta ishlamoq\nresilient [adj] (e.g. He is very resilient) - chidamli`}
                className="w-full rounded-xl border border-input bg-bg p-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-brand resize-y"
              />

              <div className="flex items-center justify-between">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleParseRawText()}
                  disabled={isParsing || !rawPasteText.trim()}
                  className="border-brand/40 text-brand"
                >
                  {isParsing ? t("parsing") : t("parse")}
                </Button>
                {parsedPreview.length > 0 && (
                  <span className="text-xs font-semibold text-brand">
                    {parsedPreview.length > 15 ? t("foundPreview", { count: parsedPreview.length, shown: 15 }) : t("found", { count: parsedPreview.length })}
                  </span>
                )}
              </div>

              {parsedPreview.length > 0 && (
                <div className="overflow-y-auto max-h-48 border border-border rounded-xl">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-bg-subtle text-fg-muted sticky top-0">
                      <tr>
                        <th className="py-2 px-3">{t("colEnglish")}</th>
                        <th className="py-2 px-3">{t("colUzbek")}</th>
                        <th className="py-2 px-3">{t("colPos")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {parsedPreview.slice(0, 15).map((p, i) => (
                        <tr key={i} className={previewDuplicates.has(i) ? "bg-warning/10" : undefined}>
                          <td className="py-1.5 px-3 font-medium text-fg">
                            {p.english}
                            {previewDuplicates.has(i) && <span className="ml-2 text-[10px] font-semibold text-fg-muted">({t("duplicate")})</span>}
                          </td>
                          <td className="py-1.5 px-3 text-brand font-medium">{p.uzbek}</td>
                          <td className="py-1.5 px-3 text-fg-muted">{p.part_of_speech || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Sticky Smart Paste Footer */}
            <div className="shrink-0 flex justify-end gap-2 border-t border-border bg-surface px-6 py-4">
              <Button type="button" variant="ghost" onClick={() => setIsSmartPasteOpen(false)}>
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={parsedPreview.length === 0}
                onClick={handleApplySmartPaste}
                className="bg-brand hover:bg-brand-hover text-brand-fg"
              >
                {t("addParsed", { count: parsedPreview.length - previewDuplicates.size })}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
