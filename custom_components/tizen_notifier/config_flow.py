"""Config and options flow for the Tizen Notifier integration."""

from __future__ import annotations

import logging
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.network import NoURLAvailableError, get_url

from .api import TizenNotifierApi, TizenNotifierAuthError, TizenNotifierConnectionError
from .const import (
    CONF_HA_URL,
    CONF_HOST,
    CONF_PORT,
    CONF_SCAN_INTERVAL,
    CONF_TOKEN,
    CONF_TV_API_PORT,
    DEFAULT_PORT,
    DEFAULT_SCAN_INTERVAL,
    DEFAULT_TV_API_PORT,
    DOMAIN,
)

_LOGGER = logging.getLogger(__name__)


def _default_ha_url(hass: HomeAssistant) -> str:
    try:
        return get_url(hass, prefer_external=True).rstrip("/")
    except NoURLAvailableError:
        return ""


def _schema(defaults: dict[str, Any]) -> vol.Schema:
    return vol.Schema(
        {
            vol.Required(CONF_HOST, default=defaults.get(CONF_HOST, "")): cv.string,
            vol.Optional(CONF_PORT, default=defaults.get(CONF_PORT, DEFAULT_PORT)): cv.port,
            vol.Required(CONF_TOKEN, default=defaults.get(CONF_TOKEN, "")): cv.string,
            vol.Optional(
                CONF_TV_API_PORT, default=defaults.get(CONF_TV_API_PORT, DEFAULT_TV_API_PORT)
            ): cv.port,
            vol.Optional(CONF_HA_URL, default=defaults.get(CONF_HA_URL, "")): cv.string,
            vol.Optional(
                CONF_SCAN_INTERVAL,
                default=defaults.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL),
            ): vol.All(vol.Coerce(int), vol.Range(min=5, max=300)),
        }
    )


async def _validate(hass: HomeAssistant, data: dict[str, Any]) -> str | None:
    """Check the TV: return None when OK, else the error key."""
    api = TizenNotifierApi(
        async_get_clientsession(hass),
        data[CONF_HOST],
        data.get(CONF_PORT, DEFAULT_PORT),
        data[CONF_TOKEN],
        data.get(CONF_TV_API_PORT, DEFAULT_TV_API_PORT),
    )
    try:
        await api.info()
    except TizenNotifierAuthError:
        return "invalid_auth"
    except TizenNotifierConnectionError:
        # The app may be closed (the TV kills it on power off). Start it when the TV is on, then retry.
        _LOGGER.debug("Notifier app did not answer on %s, trying to launch it", data[CONF_HOST])
        try:
            await api.ensure_running(timeout=30)
            await api.info()
        except TizenNotifierAuthError:
            return "invalid_auth"
        except TizenNotifierConnectionError:
            return "cannot_connect"
        except Exception:  # noqa: BLE001 - keep the flow explainable on any surprise
            _LOGGER.exception("Unexpected error while starting Tizen Notifier")
            return "unknown"
    except Exception:  # noqa: BLE001 - keep the flow explainable on any surprise
        _LOGGER.exception("Unexpected error while validating Tizen Notifier")
        return "unknown"
    return None


class TizenNotifierConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle a config flow for Tizen Notifier."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            host = str(user_input[CONF_HOST]).strip()
            data = {
                **user_input,
                CONF_HOST: host,
                CONF_TOKEN: str(user_input[CONF_TOKEN]).strip(),
                CONF_HA_URL: str(user_input.get(CONF_HA_URL, "")).strip().rstrip("/"),
            }
            error = await _validate(self.hass, data)
            if error:
                errors["base"] = error
            else:
                await self.async_set_unique_id(f"{host}:{data.get(CONF_PORT, DEFAULT_PORT)}")
                self._abort_if_unique_id_configured()
                return self.async_create_entry(title=host, data=data)

        defaults = {
            CONF_HOST: (user_input or {}).get(CONF_HOST, ""),
            CONF_PORT: (user_input or {}).get(CONF_PORT, DEFAULT_PORT),
            CONF_TOKEN: (user_input or {}).get(CONF_TOKEN, ""),
            CONF_TV_API_PORT: (user_input or {}).get(CONF_TV_API_PORT, DEFAULT_TV_API_PORT),
            CONF_HA_URL: (user_input or {}).get(CONF_HA_URL, _default_ha_url(self.hass)),
            CONF_SCAN_INTERVAL: (user_input or {}).get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL),
        }
        return self.async_show_form(
            step_id="user",
            data_schema=_schema(defaults),
            errors=errors,
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return TizenNotifierOptionsFlow()


class TizenNotifierOptionsFlow(OptionsFlow):
    """Options: host, token, ports, HA URL and poll interval."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        entry = self.config_entry
        current = {**entry.data, **entry.options}

        if user_input is not None:
            data = {
                **current,
                **user_input,
                CONF_HOST: str(user_input[CONF_HOST]).strip(),
                CONF_TOKEN: str(user_input[CONF_TOKEN]).strip(),
                CONF_HA_URL: str(user_input.get(CONF_HA_URL, "")).strip().rstrip("/"),
            }
            error = await _validate(self.hass, data)
            if error:
                errors["base"] = error
            else:
                return self.async_create_entry(title="", data=data)

        return self.async_show_form(
            step_id="init",
            data_schema=_schema(user_input or current),
            errors=errors,
        )
