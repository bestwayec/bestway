"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCreateUser, useUpdateUser } from "@/hooks/use-users";
import { ApiError } from "@/lib/api-client";
import { normalizePhoneInput, validatePhoneInput } from "@/lib/phone";
import type { CreateUserInput, GroupListItem, Role, UserDetail, UserListItem } from "@/lib/types";
import { cn } from "@/lib/utils";

type CreatableRole = Exclude<Role, "super_admin">;

type FieldErrors = {
  name?: string;
  phone?: string;
  password?: string;
};

export function UserFormDialog({
  open,
  onClose,
  editUser,
  roleOptions,
  defaultRole,
  groups = [],
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  /** Berilsa — tahrirlash rejimi */
  editUser?: UserListItem | null;
  /** Yaratishda tanlanadigan rollar */
  roleOptions: CreatableRole[];
  /** Yangi foydalanuvchi yaratishda boshlang'ich rol */
  defaultRole?: CreatableRole;
  groups?: GroupListItem[];
  onSaved?: (user: UserDetail) => void;
}) {
  const t = useTranslations("staff");
  const isEdit = !!editUser;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isEdit ? t("editTitle") : t("create")}</DialogTitle>
        </DialogHeader>
        {open && (
          <UserFormFields
            key={editUser?.id ?? `new-${defaultRole ?? roleOptions[0] ?? "student"}`}
            editUser={editUser}
            roleOptions={roleOptions}
            defaultRole={defaultRole}
            groups={groups}
            onClose={onClose}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function mapServerErrorToField(code: string, message: string): keyof FieldErrors | null {
  if (code === "PHONE_TAKEN") return "phone";
  const lower = message.toLowerCase();
  if (lower.includes("phone") || lower.includes("telefon")) return "phone";
  if (lower.includes("password") || lower.includes("parol")) return "password";
  if (lower.includes("name") || lower.includes("ism")) return "name";
  return null;
}

function UserFormFields({
  editUser,
  roleOptions,
  defaultRole,
  groups,
  onClose,
  onSaved,
}: {
  editUser?: UserListItem | null;
  roleOptions: CreatableRole[];
  defaultRole?: CreatableRole;
  groups: GroupListItem[];
  onClose: () => void;
  onSaved?: (user: UserDetail) => void;
}) {
  const t = useTranslations("staff");
  const tc = useTranslations("common");
  const tr = useTranslations("roles");
  const ts = useTranslations("student");
  const isEdit = !!editUser;

  const create = useCreateUser();
  const update = useUpdateUser(editUser?.id ?? "");
  const pending = create.isPending || update.isPending;

  const initialRole: CreatableRole = editUser
    ? editUser.role === "super_admin"
      ? "admin"
      : editUser.role
    : defaultRole && roleOptions.includes(defaultRole)
      ? defaultRole
      : (roleOptions[0] ?? "student");

  const [name, setName] = React.useState(editUser?.name ?? "");
  const [phone, setPhone] = React.useState(editUser?.phone ?? "");
  const [password, setPassword] = React.useState("");
  const [showPass, setShowPass] = React.useState(false);
  const [role, setRole] = React.useState<CreatableRole>(initialRole);
  const [groupId, setGroupId] = React.useState(editUser?.student?.groupId ?? "none");
  const [isActive, setIsActive] = React.useState(editUser?.isActive ?? true);
  const [isApproved, setIsApproved] = React.useState(editUser?.student?.isApproved ?? false);
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [serverError, setServerError] = React.useState<string | null>(null);

  const effectiveRole = isEdit ? editUser!.role : role;
  const isStudent = effectiveRole === "student";

  function clearFieldError(field: keyof FieldErrors) {
    setFieldErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
    if (serverError) setServerError(null);
  }

  function phoneErrorMessage(errKey: ReturnType<typeof validatePhoneInput>): string | undefined {
    if (!errKey) return undefined;
    switch (errKey) {
      case "required":
        return t("errors.phoneRequired");
      case "invalidCountryCode":
        return t("errors.phoneInvalidCountryCode");
      case "invalidUzLength":
        return t("errors.phoneInvalidUzLength");
      default:
        return t("errors.phoneInvalid");
    }
  }

  function handlePhoneBlur() {
    const trimmed = phone.trim();
    if (!trimmed) return;
    if (validatePhoneInput(trimmed) === null) {
      setPhone(normalizePhoneInput(trimmed));
      clearFieldError("phone");
    } else {
      setPhone(trimmed);
    }
  }

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    setServerError(null);

    const nextErrors: FieldErrors = {};
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      nextErrors.name = t("errors.nameShort");
    } else if (trimmedName.length > 100) {
      nextErrors.name = t("errors.nameLong");
    }

    const phoneErr = validatePhoneInput(phone);
    if (phoneErr) {
      nextErrors.phone = phoneErrorMessage(phoneErr);
    }

    if (!isEdit) {
      if (password.length < 8) {
        nextErrors.password = t("errors.passwordShort");
      } else if (password.length > 72) {
        nextErrors.password = t("errors.passwordLong");
      }
    } else if (password.length > 0) {
      if (password.length < 8) {
        nextErrors.password = t("errors.passwordShort");
      } else if (password.length > 72) {
        nextErrors.password = t("errors.passwordLong");
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    const normalizedPhone = normalizePhoneInput(phone);
    setPhone(normalizedPhone);

    const onSettled = {
      onSuccess: (saved: UserDetail) => {
        toast.success(isEdit ? t("updated") : t("created"));
        onSaved?.(saved);
        onClose();
      },
      onError: (err: unknown) => {
        if (err instanceof ApiError) {
          const targetField = mapServerErrorToField(err.code, err.message);
          if (targetField) {
            setFieldErrors({ [targetField]: err.message });
          }
          setServerError(err.message);
        } else {
          setServerError(tc("unknownError"));
        }
      },
    };

    if (isEdit) {
      update.mutate(
        {
          name: trimmedName,
          phone: normalizedPhone,
          isActive,
          ...(password ? { password } : {}),
          ...(isStudent ? { isApproved, groupId: groupId === "none" ? null : groupId } : {}),
        },
        onSettled,
      );
    } else {
      const input: CreateUserInput = {
        name: trimmedName,
        phone: normalizedPhone,
        password,
        role,
        ...(role === "student" && groupId !== "none" ? { groupId } : {}),
      };
      create.mutate(input, onSettled);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <DialogBody className="space-y-4">
        {serverError && (
          <div
            role="alert"
            className="rounded-field border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger"
          >
            {serverError}
          </div>
        )}

        {!isEdit && roleOptions.length > 1 && (
          <Field label={t("role")}>
            <div className="flex flex-wrap gap-2">
              {roleOptions.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRole(r)}
                  aria-pressed={role === r}
                  className={cn(
                    "rounded-field border px-3 py-2 text-sm font-medium transition-colors",
                    role === r
                      ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                      : "border-border bg-surface text-fg-muted hover:bg-surface-hover",
                  )}
                >
                  {tr(r)}
                </button>
              ))}
            </div>
          </Field>
        )}

        <Field label={tc("name")} htmlFor="uname" error={fieldErrors.name}>
          <Input
            id="uname"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              clearFieldError("name");
            }}
            aria-invalid={!!fieldErrors.name}
            autoFocus
          />
        </Field>

        <Field
          label={tc("phone")}
          htmlFor="uphone"
          hint={t("phoneHint")}
          error={fieldErrors.phone}
        >
          <Input
            id="uphone"
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              clearFieldError("phone");
            }}
            onBlur={handlePhoneBlur}
            aria-invalid={!!fieldErrors.phone}
            placeholder="+998901234567"
          />
        </Field>

        <Field
          label={isEdit ? t("passwordReset") : t("password")}
          htmlFor="upass"
          hint={t("passwordHint")}
          error={fieldErrors.password}
        >
          <div className="relative">
            <Input
              id="upass"
              type={showPass ? "text" : "password"}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                clearFieldError("password");
              }}
              aria-invalid={!!fieldErrors.password}
              autoComplete="new-password"
              className="pr-10"
              placeholder={isEdit ? t("passwordResetPlaceholder") : t("passwordPlaceholder")}
            />
            <button
              type="button"
              onClick={() => setShowPass((v) => !v)}
              className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-fg-muted hover:text-fg"
              aria-label={showPass ? t("hidePassword") : t("showPassword")}
              title={showPass ? t("hidePassword") : t("showPassword")}
              tabIndex={-1}
            >
              {showPass ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Field>

        {isStudent && groups.length > 0 && (
          <Field label={tc("group")}>
            <Select value={groupId} onValueChange={setGroupId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{tc("notSelected")}</SelectItem>
                {groups.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}

        {isEdit && (
          <div className="flex flex-wrap gap-2">
            <ToggleChip active={isActive} onClick={() => setIsActive((v) => !v)}>
              {isActive ? t("active") : t("inactive")}
            </ToggleChip>
            {isStudent && (
              <ToggleChip active={isApproved} onClick={() => setIsApproved((v) => !v)}>
                {ts("approved")}
              </ToggleChip>
            )}
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {tc("cancel")}
        </Button>
        <Button type="submit" loading={pending}>
          {tc("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ToggleChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
        active
          ? "border-success bg-success-bg text-success"
          : "border-border bg-surface text-fg-muted hover:bg-surface-hover",
      )}
    >
      {children}
    </button>
  );
}
