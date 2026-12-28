"""Sensor for Tizen Notifier: active messages, version and diagnostics."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorEntity, SensorStateClass
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .coordinator import TizenNotifierCoordinator, TizenNotifierRuntime
from .entity import TizenNotifierEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    runtime: TizenNotifierRuntime = entry.runtime_data
    async_add_entities([TizenNotifierActiveSensor(runtime.coordinator)])


class TizenNotifierActiveSensor(TizenNotifierEntity, SensorEntity):
    """Number of messages currently on screen."""

    _attr_translation_key = "active_messages"
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_native_unit_of_measurement = "messages"

    def __init__(self, coordinator: TizenNotifierCoordinator) -> None:
        super().__init__(coordinator, "active_messages")

    @property
    def native_value(self) -> int | None:
        data = self.coordinator.data or {}
        if not data.get("online"):
            return None
        active = data.get("active")
        return len(active) if isinstance(active, list) else 0

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        data = self.coordinator.data or {}
        return {
            "active": data.get("active", []),
            "allow": data.get("allow", []),
            "capabilities": data.get("capabilities", {}),
            "dashboards": data.get("dashboards"),
            "uptime_s": data.get("uptime_s"),
            "version": data.get("version"),
            "runtime": data.get("runtime"),
            "screen": data.get("screen"),
            "tv_power": data.get("tv_power"),
            "error": data.get("error"),
        }
