"""Event entity for TV callbacks (button, back, timeout, dismissed, ended)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.event import EventEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import CALLBACK_EVENT_TYPES
from .coordinator import TizenNotifierCoordinator, TizenNotifierRuntime
from .entity import TizenNotifierEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    runtime: TizenNotifierRuntime = entry.runtime_data
    entity = TizenNotifierCallbackEvent(runtime.coordinator)
    runtime.coordinator.callback_listeners.append(entity.async_handle_callback)
    async_add_entities([entity])


class TizenNotifierCallbackEvent(TizenNotifierEntity, EventEntity):
    """Last action sent by the TV (button press, Back, timeout, dismiss)."""

    _attr_translation_key = "last_action"
    _attr_event_types = list(CALLBACK_EVENT_TYPES)

    def __init__(self, coordinator: TizenNotifierCoordinator) -> None:
        super().__init__(coordinator, "last_action")

    @callback
    def async_handle_callback(self, payload: dict[str, Any]) -> None:
        action = str(payload.get("action") or "button")
        event_type = action if action in CALLBACK_EVENT_TYPES else "button"
        self._trigger_event(
            event_type,
            {
                "id": payload.get("id"),
                "action": action,
                "data": payload.get("data"),
            },
        )
        if self.hass is not None and self.entity_id:
            self.async_write_ha_state()
