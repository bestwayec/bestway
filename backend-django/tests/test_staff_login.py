"""Regression tests for staff creation, canonical phone normalization, and teacher login."""
from __future__ import annotations

from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.phone_utils import normalize_phone, phone_lookup_variants
from apps.legacy_schema.models import User
from common.auth.authentication import LegacyUser
from common.auth.passwords import hash_password, is_argon2


def _auth_client(actor: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(
        LegacyUser(
            id=actor.id,
            name=actor.name,
            phone=actor.phone,
            role=actor.role,
            is_active=actor.is_active,
        )
    )
    return client


class PhoneNormalizationUnitTests(TestCase):
    def test_normalize_phone_canonicalizes_spaces_hyphens_parens_and_local_uz(self):
        self.assertEqual(normalize_phone("+998 97 157 52 05"), "+998971575205")
        self.assertEqual(normalize_phone("  +998 (97) 157-52-05  "), "+998971575205")
        self.assertEqual(normalize_phone("998 97 157 52 05"), "+998971575205")
        self.assertEqual(normalize_phone("97 157 52 05"), "+998971575205")
        self.assertEqual(normalize_phone("00998-97-157-52-05"), "+998971575205")
        self.assertEqual(normalize_phone("+1 (415) 555-2671"), "+14155552671")

    def test_phone_lookup_variants_ignores_non_phone_identifiers(self):
        self.assertEqual(phone_lookup_variants("teacher@bestwayec.uz"), (None, []))
        self.assertEqual(phone_lookup_variants("tg_123456789"), (None, []))
        self.assertEqual(
            phone_lookup_variants("+998 97 157 52 05"),
            ("+998971575205", ["998971575205", "971575205"]),
        )


@override_settings(JWT_SECRET="regression-only-secret-longer-than-32-chars")
class StaffCreationAndLoginRegressionTests(TestCase):
    def setUp(self):
        now = timezone.now()
        self.super_admin = User.objects.create(
            id=str(uuid4()),
            name="Super Admin",
            phone="+998900000101",
            password_hash=hash_password("SuperPass123!"),
            role="super_admin",
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        self.admin = User.objects.create(
            id=str(uuid4()),
            name="Center Admin",
            phone="+998900000102",
            password_hash=hash_password("AdminPass123!"),
            role="admin",
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        self.anon = APIClient()

    def test_create_teacher_with_spaced_phone_normalizes_and_logs_in_immediately(self):
        admin_client = _auth_client(self.admin)
        password = "TeacherPass2026!"

        create_res = admin_client.post(
            "/v1/users",
            {
                "name": "  Dilshod Karimov  ",
                "phone": "+998 97 157 52 05",
                "password": password,
                "role": "teacher",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, 201, create_res.data)
        created = create_res.data["data"]
        self.assertEqual(created["phone"], "+998971575205")
        self.assertEqual(created["name"], "Dilshod Karimov")
        self.assertEqual(created["role"], "teacher")
        self.assertTrue(created["isActive"])

        db_user = User.objects.get(id=created["id"])
        self.assertEqual(db_user.phone, "+998971575205")
        self.assertTrue(db_user.is_active)
        self.assertTrue(is_argon2(db_user.password_hash))

        # Immediately log in with canonical phone
        login_canonical = self.anon.post(
            "/v1/auth/login",
            {"phone": "+998971575205", "password": password},
            format="json",
        )
        self.assertEqual(login_canonical.status_code, 200, login_canonical.data)
        self.assertEqual(login_canonical.data["data"]["user"]["id"], created["id"])
        self.assertEqual(login_canonical.data["data"]["user"]["role"], "teacher")
        self.assertTrue(login_canonical.data["data"]["accessToken"])
        self.assertTrue(login_canonical.data["data"]["refreshToken"])

        # Immediately log in with spaced phone
        login_spaced = self.anon.post(
            "/v1/auth/login",
            {"phone": "+998 97 157 52 05", "password": password},
            format="json",
        )
        self.assertEqual(login_spaced.status_code, 200, login_spaced.data)
        self.assertEqual(login_spaced.data["data"]["user"]["id"], created["id"])

        # Also works with local 9-digit format
        login_local = self.anon.post(
            "/v1/auth/login",
            {"phone": "97 157 52 05", "password": password},
            format="json",
        )
        self.assertEqual(login_local.status_code, 200, login_local.data)
        self.assertEqual(login_local.data["data"]["user"]["id"], created["id"])

    def test_create_admin_parent_and_student_with_formatted_phones_can_login(self):
        super_client = _auth_client(self.super_admin)
        cases = [
            ("admin", "Admin Staff", "+998 (91) 234-56-78", "+998912345678"),
            ("parent", "Parent Staff", "998 93 345 67 89", "+998933456789"),
            ("student", "Student User", "94 456 78 90", "+998944567890"),
        ]
        for role, name, raw_phone, expected_phone in cases:
            with self.subTest(role=role):
                pwd = f"SecretPass_{role}!"
                res = super_client.post(
                    "/v1/users",
                    {"name": name, "phone": raw_phone, "password": pwd, "role": role},
                    format="json",
                )
                self.assertEqual(res.status_code, 201, res.data)
                self.assertEqual(res.data["data"]["phone"], expected_phone)
                self.assertEqual(res.data["data"]["role"], role)
                self.assertTrue(res.data["data"]["isActive"])

                login_res = self.anon.post(
                    "/v1/auth/login",
                    {"phone": raw_phone, "password": pwd},
                    format="json",
                )
                self.assertEqual(login_res.status_code, 200, login_res.data)
                self.assertEqual(login_res.data["data"]["user"]["phone"], expected_phone)

    def test_existing_legacy_user_with_spaces_in_db_phone_can_still_login(self):
        now = timezone.now()
        password = "LegacyTeacher99!"
        legacy_teacher = User.objects.create(
            id=str(uuid4()),
            name="Legacy Teacher",
            phone="+998 97 157 52 05",
            password_hash=hash_password(password),
            role="teacher",
            is_active=True,
            created_at=now,
            updated_at=now,
        )

        # Login with canonical stripped phone
        res_canonical = self.anon.post(
            "/v1/auth/login",
            {"phone": "+998971575205", "password": password},
            format="json",
        )
        self.assertEqual(res_canonical.status_code, 200, res_canonical.data)
        self.assertEqual(res_canonical.data["data"]["user"]["id"], legacy_teacher.id)

        # Login with spaced phone
        res_spaced = self.anon.post(
            "/v1/auth/login",
            {"phone": "+998 97 157 52 05", "password": password},
            format="json",
        )
        self.assertEqual(res_spaced.status_code, 200, res_spaced.data)
        self.assertEqual(res_spaced.data["data"]["user"]["id"], legacy_teacher.id)

        # Login with hyphens/parentheses
        res_hyphen = self.anon.post(
            "/v1/auth/login",
            {"phone": "+998-(97)-157-52-05", "password": password},
            format="json",
        )
        self.assertEqual(res_hyphen.status_code, 200, res_hyphen.data)
        self.assertEqual(res_hyphen.data["data"]["user"]["id"], legacy_teacher.id)

    def test_duplicate_detection_blocks_formatted_or_legacy_duplicates(self):
        now = timezone.now()
        User.objects.create(
            id=str(uuid4()),
            name="Existing Legacy",
            phone="+998 97 157 52 05",
            password_hash=hash_password("ExistingPass1!"),
            role="teacher",
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        admin_client = _auth_client(self.admin)
        dup_res = admin_client.post(
            "/v1/users",
            {
                "name": "Duplicate Teacher",
                "phone": "+998971575205",
                "password": "AnotherPassword1!",
                "role": "teacher",
            },
            format="json",
        )
        self.assertEqual(dup_res.status_code, 409)
        self.assertEqual(dup_res.data["error"]["code"], "PHONE_TAKEN")

    def test_staff_update_patch_and_put_normalizes_phone_and_resets_password(self):
        now = timezone.now()
        teacher = User.objects.create(
            id=str(uuid4()),
            name="Legacy Edit Target",
            phone="+998 97 157 52 05",
            password_hash=hash_password("OldPassword123!"),
            role="teacher",
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        admin_client = _auth_client(self.admin)

        # Editing the same legacy user normalizes their phone and resets password without self-collision
        patch_res = admin_client.patch(
            f"/v1/users/{teacher.id}",
            {
                "name": "Updated Teacher",
                "phone": "+998 97 157 52 05",
                "password": "NewPassword456!",
            },
            format="json",
        )
        self.assertEqual(patch_res.status_code, 200, patch_res.data)
        self.assertEqual(patch_res.data["data"]["phone"], "+998971575205")

        # Old password must fail; new password must succeed
        self.assertEqual(
            self.anon.post("/v1/auth/login", {"phone": "+998971575205", "password": "OldPassword123!"}, format="json").status_code,
            401,
        )
        self.assertEqual(
            self.anon.post("/v1/auth/login", {"phone": "+998971575205", "password": "NewPassword456!"}, format="json").status_code,
            200,
        )

        # PUT also works and normalizes a new phone
        put_res = admin_client.put(
            f"/v1/users/{teacher.id}",
            {"phone": "+998 (95) 999-88-77"},
            format="json",
        )
        self.assertEqual(put_res.status_code, 200, put_res.data)
        self.assertEqual(put_res.data["data"]["phone"], "+998959998877")
        self.assertEqual(
            self.anon.post("/v1/auth/login", {"phone": "+998 95 999 88 77", "password": "NewPassword456!"}, format="json").status_code,
            200,
        )

    def test_invalid_phones_and_short_passwords_return_clear_validation_errors(self):
        admin_client = _auth_client(self.admin)
        for bad_phone in (
            "+999 97 157 52 05",
            "+999971575205",
            "+998 97 157 52",
            "+998 97 157 52 05 9",
            "abc123456789",
            "12345",
        ):
            with self.subTest(bad_phone=bad_phone):
                res = admin_client.post(
                    "/v1/users",
                    {
                        "name": "Bad Phone Staff",
                        "phone": bad_phone,
                        "password": "ValidPassword123!",
                        "role": "teacher",
                    },
                    format="json",
                )
                self.assertEqual(res.status_code, 400, f"{bad_phone} should be rejected")
                self.assertEqual(res.data["error"]["code"], "VALIDATION_ERROR")

        short_pwd_res = admin_client.post(
            "/v1/users",
            {
                "name": "Short Pass Staff",
                "phone": "+998 97 157 52 09",
                "password": "short",
                "role": "teacher",
            },
            format="json",
        )
        self.assertEqual(short_pwd_res.status_code, 400)
        self.assertEqual(short_pwd_res.data["error"]["code"], "VALIDATION_ERROR")

    def test_register_normalizes_spaced_phone_and_allows_login(self):
        res = self.anon.post(
            "/v1/auth/register",
            {
                "name": "New Student",
                "phone": "+998 90 555 44 33",
                "password": "StudentPass123!",
                "role": "student",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["data"]["user"]["phone"], "+998905554433")

        login_res = self.anon.post(
            "/v1/auth/login",
            {"phone": "+998 90 555 44 33", "password": "StudentPass123!"},
            format="json",
        )
        self.assertEqual(login_res.status_code, 200, login_res.data)
        self.assertEqual(login_res.data["data"]["user"]["phone"], "+998905554433")
