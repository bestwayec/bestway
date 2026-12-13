"""Reference-compatible public auth request limits (per client IP)."""
from rest_framework.throttling import SimpleRateThrottle


class PublicAuthThrottle(SimpleRateThrottle):
    scope = "auth_public"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class SensitiveAuthThrottle(PublicAuthThrottle):
    scope = "auth_sensitive"


class LiveRoomPinThrottle(SimpleRateThrottle):
    """Rate-limit 6-digit live room PIN lookups/joins per authenticated user or client IP."""

    scope = "live_room_pin"

    def get_cache_key(self, request, view):
        user = getattr(request, "user", None)
        if user is not None and getattr(user, "is_authenticated", False) and getattr(user, "id", None):
            ident = f"user:{user.id}"
        else:
            ident = self.get_ident(request)
        return self.cache_format % {"scope": self.scope, "ident": ident}
