"use client";

import * as React from "react";
import { MessageSquarePlus, Search, User } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, api, isAbortError } from "@/lib/api-client";
import type { ChatContact, ChatThread } from "@/lib/chat-types";

interface NewDmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onThreadOpened: (thread: ChatThread) => void;
}

export function NewDmDialog({ open, onOpenChange, onThreadOpened }: NewDmDialogProps) {
  const t = useTranslations("chat");
  const tr = useTranslations("roles");
  const [contacts, setContacts] = React.useState<ChatContact[]>([]);
  const [search, setSearch] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [openingId, setOpeningId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const load = async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setLoading(true);
      try {
        const res = await api.get<{ contacts: ChatContact[] }>("/chat/contacts", undefined, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setContacts(Array.isArray(res?.contacts) ? res.contacts : []);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        toast.error(err instanceof ApiError && err.message ? err.message : t("loadContactsFailed"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [open, t]);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.groups.some((g) => g.toLowerCase().includes(q)),
    );
  }, [contacts, search]);

  const handleSelect = async (contact: ChatContact) => {
    if (openingId) return;
    setOpeningId(contact.id);
    try {
      const thread = await api.post<ChatThread>("/chat/threads/direct", {
        targetUserId: contact.id,
      });
      onThreadOpened(thread);
      onOpenChange(false);
      setSearch("");
    } catch {
      toast.error(t("openDmFailed"));
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-fg">
            <MessageSquarePlus className="size-4 text-brand" />
            <span>{t("newDmTitle")}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3 pb-5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("searchContacts")}
              className="pl-9"
            />
          </div>

          <div className="max-h-72 space-y-1 overflow-y-auto">
            {loading ? (
              <p className="py-6 text-center text-sm text-fg-muted">{t("loading")}</p>
            ) : filtered.length === 0 ? (
              <p className="py-6 text-center text-sm text-fg-muted">{t("noContacts")}</p>
            ) : (
              filtered.map((contact) => {
                const roleLabel = tr.has(contact.role) ? tr(contact.role) : contact.role;
                return (
                  <button
                    key={contact.id}
                    type="button"
                    disabled={openingId !== null}
                    onClick={() => void handleSelect(contact)}
                    className="flex w-full items-center gap-3 rounded-card border border-transparent px-3 py-2.5 text-left transition-colors hover:border-border hover:bg-surface-hover disabled:opacity-60"
                  >
                    <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-subtle text-brand">
                      <User className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{contact.name}</p>
                      <p className="truncate text-xs text-fg-muted">
                        {roleLabel}
                        {contact.groups.length > 0 ? ` · ${contact.groups.join(", ")}` : ""}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
