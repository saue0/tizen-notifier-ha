"""Buttons for Tizen Notifier."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from homeassistant.components.button import ButtonEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import TizenNotifierError
from .coordinator import TizenNotifierCoordinator, TizenNotifierRuntime
from .entity import TizenNotifierEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    runtime: TizenNotifierRuntime = entry.runtime_data
    coordinator = runtime.coordinator
    async_add_entities(
        [
            TizenNotifierActionButton(coordinator, "selftest", _selftest),
            TizenNotifierActionButton(coordinator, "dismiss_all", _dismiss_all),
            TizenNotifierActionButton(coordinator, "restart", _restart),
            TizenNotifierActionButton(coordinator, "refresh", _refresh),
        ]
    )


class TizenNotifierActionButton(TizenNotifierEntity, ButtonEntity):
    """A stateless action button."""

    def __init__(
        self,
        coordinator: TizenNotifierCoordinator,
        key: str,
        action: Callable[[TizenNotifierCoordinator], Awaitable[None]],
    ) -> None:
        super().__init__(coordinator, f"button_{key}")
        self._attr_translation_key = key
        self._action = action

    async def async_press(self) -> None:
        try:
            await self._action(self.coordinator)
        except TizenNotifierError as err:
            raise HomeAssistantError(str(err)) from err
        await self.coordinator.async_request_refresh()


async def _selftest(coordinator: TizenNotifierCoordinator) -> None:
    await coordinator.api.selftest()


async def _dismiss_all(coordinator: TizenNotifierCoordinator) -> None:
    await coordinator.api.dismiss(all_messages=True)


async def _restart(coordinator: TizenNotifierCoordinator) -> None:
    await coordinator.api.restart()


async def _refresh(coordinator: TizenNotifierCoordinator) -> None:
    await coordinator.async_request_refresh()
