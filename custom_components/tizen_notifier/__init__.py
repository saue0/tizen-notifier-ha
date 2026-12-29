"""The Tizen Notifier integration."""

from __future__ import annotations

import logging
from typing import Any

from aiohttp.web import Response

from homeassistant.components import webhook
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import TizenNotifierApi
from .const import (
    CONF_HOST,
    CONF_PORT,
    CONF_SCAN_INTERVAL,
    CONF_TOKEN,
    CONF_TV_API_PORT,
    DEFAULT_PORT,
    DEFAULT_SCAN_INTERVAL,
    DEFAULT_TV_API_PORT,
    DOMAIN,
    EVENT_CALLBACK,
    PLATFORMS,
)
from .coordinator import TizenNotifierCoordinator, TizenNotifierRuntime
from .helpers import callback_webhook_id, options_value
from .panel import async_register_panel
from .services import async_setup_services

_LOGGER = logging.getLogger(__name__)


async def async_setup(hass: HomeAssistant, config: dict[str, Any]) -> bool:
    """Register integration-wide services and the sidebar panel."""
    await async_setup_services(hass)
    await async_register_panel(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up Tizen Notifier from a config entry."""
    api = TizenNotifierApi(
        async_get_clientsession(hass),
        options_value(entry, CONF_HOST, ""),
        options_value(entry, CONF_PORT, DEFAULT_PORT),
        options_value(entry, CONF_TOKEN, ""),
        options_value(entry, CONF_TV_API_PORT, DEFAULT_TV_API_PORT),
    )
    scan_interval = int(options_value(entry, CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL))
    coordinator = TizenNotifierCoordinator(hass, entry, api, scan_interval)
    runtime = TizenNotifierRuntime(entry=entry, api=api, coordinator=coordinator)
    entry.runtime_data = runtime

    await coordinator.async_config_entry_first_refresh()

    webhook.async_register(
        hass,
        DOMAIN,
        "Tizen Notifier callback",
        callback_webhook_id(entry.entry_id),
        _callback_webhook,
    )
    entry.async_on_unload(
        lambda: webhook.async_unregister(hass, callback_webhook_id(entry.entry_id))
    )

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_async_update_listener))
    await async_setup_services(hass)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def _async_update_listener(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Reload the entry when its options change."""
    await hass.config_entries.async_reload(entry.entry_id)


async def _callback_webhook(hass: HomeAssistant, webhook_id: str, request: Any) -> Response:
    """Receive POST {id, action, data} from a TV (button, Back, timeout, dismiss)."""
    try:
        payload = await request.json()
    except Exception:  # noqa: BLE001 - malformed callback body
        payload = {}
    if not isinstance(payload, dict):
        payload = {}

    entry_id = webhook_id.removeprefix(f"{DOMAIN}_")
    entry = hass.config_entries.async_get_entry(entry_id)
    if entry is not None:
        runtime: TizenNotifierRuntime | None = getattr(entry, "runtime_data", None)
        if runtime is not None:
            runtime.coordinator.async_callback_received(payload)

    hass.bus.async_fire(
        EVENT_CALLBACK,
        {
            "entry_id": entry_id,
            "id": payload.get("id"),
            "action": payload.get("action"),
            "data": payload.get("data"),
        },
    )
    return Response(status=200)
