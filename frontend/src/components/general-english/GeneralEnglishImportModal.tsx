"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, Download, FileJson, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api-client";
import {
  DEFAULT_GENERAL_ENGLISH_EXAM,
  validateGeneralEnglishImportPayload,
  type GeneralEnglishExamSpec,
} from "@/lib/general-english-checker";

export interface GeneralEnglishImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported?: (created: { id: string; title: string; counts: { grammar: number; reading: number; writing: number; total: number } }) => void;
}

/**
 * Teacher/Admin modal for importing 3-part General English exams (Grammar, Reading, EN↔UZ Translation):
 * - Load Sample Template (from `GET /general-english/template` with local fallback)
 * - Download Sample Template (.json)
 * - Live structural validation
 * - Import & Publish (`POST /general-english/import`)
 */
export function GeneralEnglishImportModal({
  open,
  onOpenChange,
  onImported,
}: GeneralEnglishImportModalProps) {
  const t = useTranslations("generalEnglish");
  const [rawJson, setRawJson] = React.useState("");
  const [loadingTemplate, setLoadingTemplate] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [serverError, setServerError] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const parsedValidation = React.useMemo(() => {
    const trimmed = rawJson.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return validateGeneralEnglishImportPayload(parsed);
    } catch {
      return { valid: false as const, errors: [t("importInvalidJson")] };
    }
  }, [rawJson, t]);

  const handleLoadSample = async () => {
    setLoadingTemplate(true);
    setServerError(null);
    try {
      const tpl = await api.get<GeneralEnglishExamSpec>("/general-english/template");
      setRawJson(JSON.stringify(tpl ?? DEFAULT_GENERAL_ENGLISH_EXAM, null, 2));
    } catch {
      setRawJson(JSON.stringify(DEFAULT_GENERAL_ENGLISH_EXAM, null, 2));
    } finally {
      setLoadingTemplate(false);
    }
  };

  const handleDownloadSample = () => {
    const text = rawJson.trim() || JSON.stringify(DEFAULT_GENERAL_ENGLISH_EXAM, null, 2);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "general-english-exam-template.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setServerError(null);
    const text = await file.text();
    setRawJson(text);
    event.target.value = "";
  };

  const handleImport = async () => {
    if (!parsedValidation || !parsedValidation.valid) return;
    setImporting(true);
    setServerError(null);
    try {
      const payload = JSON.parse(rawJson);
      const created = await api.post<{
        id: string;
        title: string;
        counts: { grammar: number; reading: number; writing: number; total: number };
      }>("/general-english/import", payload);
      toast.success(t("importSuccess", { title: created.title }));
      onImported?.(created);
      onOpenChange(false);
      setRawJson("");
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("importFailed");
      setServerError(msg);
      toast.error(msg);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-testid="ge-import-modal">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileJson className="size-5 text-brand" aria-hidden />
            {t("importModalTitle")}
          </DialogTitle>
          <DialogDescription>{t("importModalDesc")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Quick Template & File Upload Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={loadingTemplate}
              onClick={() => void handleLoadSample()}
              data-testid="ge-load-template-btn"
            >
              <FileJson className="size-3.5" aria-hidden />
              {t("loadSampleTemplate")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleDownloadSample}
              data-testid="ge-download-template-btn"
            >
              <Download className="size-3.5" aria-hidden />
              {t("downloadSampleTemplate")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => fileInputRef.current?.click()}
              data-testid="ge-upload-json-btn"
            >
              <Upload className="size-3.5" aria-hidden />
              {t("uploadJsonFile")}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void handleFileChange(e)}
            />
          </div>

          <Textarea
            value={rawJson}
            onChange={(e) => {
              setRawJson(e.target.value);
              setServerError(null);
            }}
            placeholder={t("importTextareaPlaceholder")}
            data-testid="ge-import-textarea"
            rows={12}
            className="font-mono text-xs leading-relaxed"
          />

          {/* Live Validation Summary */}
          {parsedValidation && (
            parsedValidation.valid ? (
              <div
                data-testid="ge-import-valid-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-field border border-success-border bg-success-bg px-3 py-2 text-xs text-success"
              >
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="size-4 shrink-0" aria-hidden />
                  {t("importValidSummary", {
                    grammar: parsedValidation.counts.grammar,
                    reading: parsedValidation.counts.reading,
                    writing: parsedValidation.counts.writing,
                  })}
                </span>
                <Badge variant="success" size="sm">
                  {parsedValidation.counts.total}
                </Badge>
              </div>
            ) : (
              <div
                role="alert"
                data-testid="ge-import-error-banner"
                className="space-y-1 rounded-field border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
              >
                <p className="flex items-center gap-1.5 font-semibold">
                  <AlertCircle className="size-4 shrink-0" aria-hidden />
                  {t("importValidationErrors")}
                </p>
                <ul className="list-disc pl-5">
                  {parsedValidation.errors.slice(0, 5).map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )
          )}

          {serverError && (
            <div
              role="alert"
              data-testid="ge-import-server-error"
              className="rounded-field border border-danger-border bg-danger-bg px-3 py-2 text-xs font-medium text-danger"
            >
              {serverError}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("importCancel")}
          </Button>
          <Button
            type="button"
            loading={importing}
            disabled={!parsedValidation || !parsedValidation.valid || importing}
            onClick={() => void handleImport()}
            data-testid="ge-import-submit-btn"
          >
            {t("importAndPublish")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
