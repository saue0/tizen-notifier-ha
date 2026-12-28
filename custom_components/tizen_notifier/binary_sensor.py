"""Binary sensor for Tizen Notifier: is the app reachable on the TV."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .coordinator import TizenNotifierCoordinator, TizenNotifierRuntime
from .entity import TizenNotifierEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    runtime: TizenNotifierRuntime = entry.runtime_data
    async_add_entities([TizenNotifierOnlineSensor(runtime.coordinator)])


class TizenNotifierOnlineSensor(TizenNotifierEntity, BinarySensorEntity):
    """On when the notifier app answers on :9123."""

    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY
    _attr_translation_key = "online"

    def __init__(self, coordinator: TizenNotifierCoordinator) -> None:
        super().__init__(coordinator, "online")

    @property
    def is_on(self) -> bool:
        return bool((self.coordinator.data or {}).get("online"))

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        data = self.coordinator.data or {}
        return {
            "version": data.get("version"),
            "build": data.get("build"),
            "tv_power": data.get("tv_power"),
            "error": data.get("error"),
        }
