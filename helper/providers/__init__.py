"""One provider per video platform: reading its channel URLs and finding new videos."""

from .registry import provider_for_platform, provider_for_url, resolve_channel

__all__ = ['provider_for_platform', 'provider_for_url', 'resolve_channel']
