"""Sidebar panel: message generator, JSON payload editor and TV preview."""

from __future__ import annotations

import logging
from pathlib import Path

from homeassistant.components import panel_custom
from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

PANEL_URL_PATH = "tizen-notifier"
PANEL_STATIC_URL = "/tizen_notifier_static"
FRONTEND_DIR = Path(__file__).parent / "frontend"
DATA_PANEL_REGISTERED = "tizen_notifier_panel_registered"


async def _register_static(hass: HomeAssistant) -> None:
    try:
        from homeassistant.components.http import StaticPathConfig
    except ImportError:  # Home Assistant < 2024.7
        hass.http.register_static_path(
            PANEL_STATIC_URL, str(FRONTEND_DIR), cache_headers=False
        )
        return
    await hass.http.async_register_static_paths(
        [StaticPathConfig(PANEL_STATIC_URL, str(FRONTEND_DIR), cache_headers=False)]
    )


async def async_register_panel(hass: HomeAssistant) -> None:
    """Serve the panel files and add the Tizen Notifier entry in the sidebar."""
    if hass.data.get(DATA_PANEL_REGISTERED):
        return

    await _register_static(hass)

    kwargs = {
        "webcomponent_name": "tizen-notifier-panel",
        "sidebar_title": "Tizen Notifier",
        "sidebar_icon": "mdi:television",
        "module_url": f"{PANEL_STATIC_URL}/tizen-notifier-panel.js?v=1.2.12",
        "config": {},
        "require_admin": False,
        "embed_iframe": False,
    }
    try:
        await panel_custom.async_register_panel(
            hass, frontend_url_path=PANEL_URL_PATH, **kwargs
        )
    except TypeError:
        # Newer Home Assistant renamed frontend_url_path to url_path.
        await panel_custom.async_register_panel(hass, url_path=PANEL_URL_PATH, **kwargs)
    hass.data[DATA_PANEL_REGISTERED] = True
    _LOGGER.debug("Tizen Notifier panel registered at /%s", PANEL_URL_PATH)
