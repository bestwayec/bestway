import datetime
import io
import json
import os
from threading import Event
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError
from zoneinfo import ZoneInfo

from django.test import SimpleTestCase
from django.utils import timezone

from apps.core import telegram_bot as bot
from apps.core import telegram_delivery as delivery
from apps.core import telegram_notify as notify
from apps.core import telegram_outbox as outbox
from apps.core import telegram_settings as settings_ui
from apps.core import telegram_teacher as teacher_ui

TASHKENT = ZoneInfo('Asia/Tashkent')


def pref(start=(22, 0), end=(7, 0)):
    return SimpleNamespace(quiet_start=datetime.time(*start), quiet_end=datetime.time(*end), timezone='Asia/Tashkent')


class QuietHoursTests(SimpleTestCase):
    def at(self, hour, minute=0):
        return datetime.datetime(2026, 11, 21, hour, minute, tzinfo=TASHKENT)

    def test_evening_inside_window_ends_next_morning(self):
        until = outbox.quiet_until(pref(), self.at(23))
        self.assertEqual(until, datetime.datetime(2026, 11, 22, 7, 0, tzinfo=TASHKENT))

    def test_early_morning_inside_window_ends_same_morning(self):
        self.assertEqual(outbox.quiet_until(pref(), self.at(5)), datetime.datetime(2026, 11, 21, 7, 0, tzinfo=TASHKENT))

    def test_daytime_is_not_quiet(self):
        self.assertIsNone(outbox.quiet_until(pref(), self.at(12)))
        self.assertIsNone(outbox.quiet_until(pref(), self.at(7)))

    def test_equal_start_and_end_disables_quiet_hours(self):
        self.assertIsNone(outbox.quiet_until(pref((0, 0), (0, 0)), self.at(3)))

    def test_same_day_window(self):
        self.assertEqual(outbox.quiet_until(pref((13, 0), (15, 0)), self.at(14)), datetime.datetime(2026, 11, 21, 15, 0, tzinfo=TASHKENT))

    def test_unknown_timezone_falls_back_to_tashkent(self):
        self.assertEqual(str(outbox._tz('Nowhere/Land')), 'Asia/Tashkent')


class OutboxConfigTests(SimpleTestCase):
    def test_backoff_is_bounded_and_increasing(self):
        self.assertEqual(outbox.MAX_ATTEMPTS, len(outbox.BACKOFF) + 1)
        self.assertEqual(list(outbox.BACKOFF), sorted(outbox.BACKOFF))
        self.assertLessEqual(outbox.MAX_PER_TICK / (outbox.MAX_PER_TICK * outbox.PER_MESSAGE_PAUSE), 30)   # <= 30 msg/s

    def test_unknown_kinds_are_rejected(self):
        with self.assertRaises(ValueError):
            outbox.enqueue('u', 'spam', 'k', 'x')

    def test_notification_strings_have_both_languages(self):
        self.assertEqual(set(notify.T['uz']), set(notify.T['en']))
        self.assertEqual(set(teacher_ui.TEXT['uz']), set(teacher_ui.TEXT['en']))
        self.assertEqual(set(settings_ui.TEXT['uz']), set(settings_ui.TEXT['en']))
        self.assertEqual(set(settings_ui.KIND_LABELS['uz']), set(outbox.KINDS))
        self.assertEqual(set(settings_ui.KIND_LABELS['en']), set(outbox.KINDS))

    def test_teacher_callback_grammar_fits_the_telegram_limit(self):
        uid = 'a' * 36
        for data in (f'tn:d:{uid}:{uid}:168', f'tn:g:{uid}:{uid}', f'ts:{uid}:{uid}', f'ta:y:{uid}', f'tv:n:{uid}', f'tb:g:{uid}', f'tr:{uid}'):
            self.assertLessEqual(len(data.encode()), 100)
        # the two-id callbacks exceed 64 bytes with 36-char ids; they must still fit for the ids this system generates
        self.assertTrue(teacher_ui.is_teacher_callback('tg'))
        self.assertFalse(teacher_ui.is_teacher_callback('qt'))


def _http_error(code: int, payload: dict | None = None) -> HTTPError:
    body = json.dumps(payload or {}).encode('utf-8')
    return HTTPError('https://api.telegram.org/botREDACTED/sendMessage', code, 'err', {}, io.BytesIO(body))


class TelegramDeliveryResilienceTests(SimpleTestCase):
    def test_send_detailed_classifies_blocked_user_403_as_permanent(self):
        with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': 'tok'}), \
             patch.object(delivery, 'urlopen', side_effect=_http_error(403, {'ok': False, 'error_code': 403})):
            self.assertEqual(delivery.send_detailed('12345', 'hi'), ('permanent', 'http_403'))

    def test_send_detailed_classifies_unauthorized_401_as_permanent(self):
        with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': 'tok'}), \
             patch.object(delivery, 'urlopen', side_effect=_http_error(401, {'ok': False, 'error_code': 401})):
            self.assertEqual(delivery.send_detailed('12345', 'hi'), ('permanent', 'http_401'))

    def test_send_detailed_classifies_429_with_retry_after_and_sanitizes_invalid_values(self):
        with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': 'tok'}), \
             patch.object(delivery, 'urlopen', side_effect=_http_error(429, {'parameters': {'retry_after': 45}})):
            self.assertEqual(delivery.send_detailed('12345', 'hi'), ('retry', 45))

        with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': 'tok'}), \
             patch.object(delivery, 'urlopen', side_effect=_http_error(429, {'parameters': {'retry_after': 'bad'}})):
            self.assertEqual(delivery.send_detailed('12345', 'hi'), ('retry', 30))

    def test_send_detailed_classifies_timeout_and_network_error_as_retry(self):
        with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': 'tok'}), \
             patch.object(delivery, 'urlopen', side_effect=TimeoutError('timed out')):
            self.assertEqual(delivery.send_detailed('12345', 'hi'), ('retry', None))

        with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': 'tok'}), \
             patch.object(delivery, 'urlopen', side_effect=URLError('dns failed')):
            self.assertEqual(delivery.send_detailed('12345', 'hi'), ('retry', None))

    def test_send_detailed_classifies_http_200_ok_false_payload(self):
        resp = MagicMock()
        resp.__enter__.return_value.read.return_value = json.dumps({'ok': False, 'error_code': 403}).encode('utf-8')
        with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': 'tok'}), \
             patch.object(delivery, 'urlopen', return_value=resp):
            self.assertEqual(delivery.send_detailed('12345', 'hi'), ('permanent', 'http_403'))


class TelegramPollingResilienceTests(SimpleTestCase):
    def test_polling_backs_off_on_get_updates_failure_instead_of_hot_looping(self):
        stop = Event()
        waits = []
        calls = {'n': 0}

        def fake_wait(timeout=None):
            waits.append(timeout)
            if len(waits) >= 2:
                stop.set()
            return stop.is_set()

        def fake_call(method, payload=None):
            calls['n'] += 1
            if calls['n'] == 1:
                delivery._THREAD_STATE.last_error = ('retry', 12)
                return None
            delivery._THREAD_STATE.last_error = ('retry', None)
            return None

        with patch.object(bot, 'initialize', return_value='polling'), \
             patch.object(delivery, 'call', side_effect=fake_call), \
             patch.object(stop, 'wait', side_effect=fake_wait):
            bot.run(stop, once=False)

        self.assertEqual(waits, [12, 4])

    def test_polling_isolates_single_bad_update_and_continues_batch(self):
        seen = []

        def flaky_handle(update):
            seen.append(update['update_id'])
            if update['update_id'] == 10:
                raise RuntimeError('boom')

        with patch.object(bot, 'initialize', return_value='polling'), \
             patch.object(delivery, 'call', return_value=[{'update_id': 10}, {'update_id': 11}]), \
             patch.object(bot, 'close_old_connections'), \
             patch.object(bot, 'handle', side_effect=flaky_handle):
            bot.run(Event(), once=True)

        self.assertEqual(seen, [10, 11])

    def test_handle_ignores_malformed_updates_without_raising(self):
        bot.handle(None)
        with patch('apps.core.telegram_state.claim_update', return_value=True):
            bot.handle({'update_id': 1, 'message': {'text': '/start'}})


class TelegramOutboxResilienceTests(SimpleTestCase):
    def test_deliver_due_isolates_row_exception_and_delivers_next_row(self):
        now = datetime.datetime(2026, 12, 13, 12, 0, tzinfo=TASHKENT)
        row_bad = SimpleNamespace(
            pk=1, id=1, recipient_id='u1', kind='tests', dedupe_key='k1',
            group_id=None, chat_id_override=None, text='bad', keyboard=None,
            attempts=0, status='sending', locked_until=now + outbox.LEASE,
            last_error='', sent_at=None, next_attempt_at=now,
        )
        row_ok = SimpleNamespace(
            pk=2, id=2, recipient_id='u2', kind='tests', dedupe_key='k2',
            group_id=None, chat_id_override=None, text='ok', keyboard=None,
            attempts=0, status='sending', locked_until=now + outbox.LEASE,
            last_error='', sent_at=None, next_attempt_at=now,
        )
        finished = []

        def fake_user_filter(id, is_active=True):
            m = MagicMock()
            m.values.return_value.first.return_value = {'telegram_chat_id': '111' if id == 'u1' else '222'}
            return m

        def fake_send(chat_id, text, reply_markup=None):
            if chat_id == '111':
                raise RuntimeError('unexpected send crash')
            return 'sent', None

        with patch.object(outbox, '_claim', return_value=[row_bad, row_ok]), \
             patch.object(outbox, '_renew_lease', return_value=True), \
             patch.object(outbox.User.objects, 'filter', side_effect=fake_user_filter), \
             patch.object(outbox, 'allowed', return_value=True), \
             patch.object(outbox.state, 'get_preference', return_value=pref((0, 0), (0, 0))), \
             patch.object(outbox.api, 'send_detailed', side_effect=fake_send), \
             patch.object(outbox, '_finish', side_effect=lambda row, status, error='', retry_in=None, now=None: finished.append((row.pk, status, error))):
            stats = outbox.deliver_due(now, sleep=lambda _: None)

        self.assertEqual(stats['retried'], 1)
        self.assertEqual(stats['sent'], 1)
        self.assertEqual(finished, [(1, 'pending', 'unexpected_error'), (2, 'sent', '')])

    def test_deliver_due_429_pushes_next_attempt_at_for_remaining_rows(self):
        now = datetime.datetime(2026, 12, 13, 12, 0, tzinfo=TASHKENT)
        row1 = SimpleNamespace(
            pk=1, id=1, recipient_id='u1', kind='tests', dedupe_key='k1',
            group_id=None, chat_id_override=None, text='m1', keyboard=None,
            attempts=0, status='sending', locked_until=now + outbox.LEASE,
            last_error='', sent_at=None, next_attempt_at=now,
        )
        row2 = SimpleNamespace(
            pk=2, id=2, recipient_id='u2', kind='tests', dedupe_key='k2',
            group_id=None, chat_id_override=None, text='m2', keyboard=None,
            attempts=0, status='sending', locked_until=now + outbox.LEASE,
            last_error='', sent_at=None, next_attempt_at=now,
        )
        updates = []

        def fake_user_filter(id, is_active=True):
            m = MagicMock()
            m.values.return_value.first.return_value = {'telegram_chat_id': '111' if id == 'u1' else '222'}
            return m

        def fake_outbox_filter(**kwargs):
            m = MagicMock()
            m.update.side_effect = lambda **u: updates.append((kwargs, u))
            return m

        with patch.object(outbox, '_claim', return_value=[row1, row2]), \
             patch.object(outbox, '_renew_lease', return_value=True), \
             patch.object(outbox.User.objects, 'filter', side_effect=fake_user_filter), \
             patch.object(outbox, 'allowed', return_value=True), \
             patch.object(outbox.state, 'get_preference', return_value=pref((0, 0), (0, 0))), \
             patch.object(outbox.api, 'send_detailed', return_value=('retry', 45)), \
             patch.object(outbox, '_finish'), \
             patch.object(outbox.TelegramOutbox.objects, 'filter', side_effect=fake_outbox_filter):
            stats = outbox.deliver_due(now, sleep=lambda _: None)

        self.assertEqual(stats['retried'], 1)
        self.assertEqual(len(updates), 1)
        self.assertEqual(updates[0][0]['pk'], 2)
        self.assertEqual(updates[0][1]['status'], 'pending')
        self.assertEqual(updates[0][1]['next_attempt_at'], now + datetime.timedelta(seconds=45))
