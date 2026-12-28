"""Shared entity base for Tizen Notifier."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONF_HOST, CONF_PORT, DEFAULT_PORT, DOMAIN, MANUFACTURER, MODEL
from .coordinator import TizenNotifierCoordinator


class TizenNotifierEntity(CoordinatorEntity[TizenNotifierCoordinator]):
    """Base entity bound to one TV."""

    _attr_has_entity_name = True

    def __init__(self, coordinator: TizenNotifierCoordinator, key: str) -> None:
        super().__init__(coordinator)
        self._entry: ConfigEntry = coordinator.entry
        self._attr_unique_id = f"{coordinator.entry.entry_id}_{key}"

    @property
    def device_info(self) -> DeviceInfo:
        data = self.coordinator.data or {}
        host = self._entry.data.get(CONF_HOST, "")
        port = self._entry.data.get(CONF_PORT, DEFAULT_PORT)
        return DeviceInfo(
            identifiers={(DOMAIN, self._entry.entry_id)},
            name=self._entry.title,
            manufacturer=MANUFACTURER,
            model=MODEL,
            sw_version=data.get("version"),
            configuration_url=f"http://{host}:{port}",
        )

    @property
    def available(self) -> bool:
        # Entities stay available while the TV is off: the online binary sensor
        # reports the state instead of turning everything unavailable.
        return True
