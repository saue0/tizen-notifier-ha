"""Constants for the Tizen Notifier integration."""

from __future__ import annotations

from homeassistant.const import Platform

DOMAIN = "tizen_notifier"

PLATFORMS: list[Platform] = [
    Platform.BINARY_SENSOR,
    Platform.BUTTON,
    Platform.EVENT,
    Platform.SENSOR,
]

# Config / options keys
CONF_HOST = "host"
CONF_PORT = "port"
CONF_TOKEN = "token"
CONF_TV_API_PORT = "tv_api_port"
CONF_HA_URL = "ha_url"
CONF_SCAN_INTERVAL = "scan_interval"

DEFAULT_PORT = 9123
DEFAULT_TV_API_PORT = 8001
DEFAULT_SCAN_INTERVAL = 15
DEFAULT_NOTIFY_DURATION = 10
DEFAULT_VOLUME = 0.35

APP_ID = "TizNotify1.notifier"

# Event fired on every TV callback (button press, Back, timeout, dismiss).
EVENT_CALLBACK = f"{DOMAIN}_callback"

# Entity / device names
MANUFACTURER = "Tizen Notifier"
MODEL = "Samsung Tizen TV overlay"

# Callback action -> HA event entity event type
CALLBACK_EVENT_TYPES = ["button", "back", "timeout", "dismissed", "ended"]
