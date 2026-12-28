"""Data update coordinator for the Tizen Notifier integration."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import TizenNotifierApi, TizenNotifierError
from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)


@dataclass
class TizenNotifierRuntime:
    """Runtime data stored on the config entry."""

    entry: ConfigEntry
    api: TizenNotifierApi
    coordinator: TizenNotifierCoordinator
    callback_listeners: list[Any] = field(default_factory=list)


class TizenNotifierCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Poll the notifier app and the TV API."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry,
        api: TizenNotifierApi,
        scan_interval: int,
    ) -> None:
        super().__init__(
            hass,
            _LOGGER,
            name=f"{DOMAIN} {entry.title}",
            update_interval=timedelta(seconds=scan_interval),
        )
        self.entry = entry
        self.api = api

    async def _async_update_data(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "online": False,
            "error": None,
            "version": None,
            "build": None,
            "runtime": None,
            "uptime_s": None,
            "screen": None,
            "active": [],
            "allow": [],
            "capabilities": {},
            "port": self.api.port,
            "dashboards": None,
            "tv_power": None,
        }

        # /health needs no token and tells whether the app is alive.
        try:
            health = await self.api.health()
        except TizenNotifierError as err:
            data["error"] = str(err)
            data["tv_power"] = await self.api.tv_power()
            if data["tv_power"] == "off":
                data["error"] = "TV is off"
            return data

        data["online"] = bool(health.get("ok"))
        data["version"] = health.get("version")
        data["build"] = health.get("build")

        # /info needs the token. A bad token is reported but does not hide the TV.
        try:
            info = await self.api.info()
        except TizenNotifierError as err:
            data["error"] = str(err)
            return data

        for key in ("version", "runtime", "uptime_s", "screen", "active", "allow", "capabilities", "port"):
            if key in info:
                data[key] = info[key]

        try:
            data["dashboards"] = await self.api.dashboard_status()
        except TizenNotifierError as err:
            data["error"] = f"/dashboard: {err}"

        data["tv_power"] = await self.api.tv_power()
        return data

    @callback
    def async_callback_received(self, payload: dict[str, Any]) -> None:
        """Fan out a TV callback to all registered listeners (event entity)."""
        for listener in list(self.callback_listeners):
            listener(payload)


async def async_get_runtime(hass: HomeAssistant, entry: ConfigEntry) -> TizenNotifierRuntime:
    """Return the runtime data of a loaded entry."""
    runtime: TizenNotifierRuntime = entry.runtime_data
    return runtime
