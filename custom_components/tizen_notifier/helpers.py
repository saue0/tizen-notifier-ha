"""Small helpers shared by the integration modules."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.network import NoURLAvailableError, get_url

from .const import CONF_HA_URL, DOMAIN


def options_value(entry: ConfigEntry, key: str, default: Any = None) -> Any:
    """Return an option, falling back to the config data."""
    if key in entry.options and entry.options[key] not in (None, ""):
        return entry.options[key]
    return entry.data.get(key, default)


def ha_url_for_entry(hass: HomeAssistant, entry: ConfigEntry) -> str:
    """Base URL the TV uses to reach Home Assistant (images, callbacks)."""
    url = options_value(entry, CONF_HA_URL, "") or ""
    if url:
        return str(url).rstrip("/")
    try:
        return get_url(hass).rstrip("/")
    except NoURLAvailableError:
        return ""


def callback_webhook_id(entry_id: str) -> str:
    """Deterministic webhook id used as the TV callback URL for an entry."""
    return f"{DOMAIN}_{entry_id}"
