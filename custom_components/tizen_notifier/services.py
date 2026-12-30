"""Services for the Tizen Notifier integration."""

from __future__ import annotations

import logging
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
from homeassistant.helpers import config_validation as cv, device_registry as dr, entity_registry as er
from homeassistant.helpers.template import Template

from .api import TizenNotifierAuthError, TizenNotifierConnectionError, TizenNotifierError
from .const import (
    CONF_HOST,
    DEFAULT_NOTIFY_DURATION,
    DEFAULT_VOLUME,
    DOMAIN,
)
from .coordinator import TizenNotifierRuntime
from .helpers import callback_webhook_id, ha_url_for_entry

_LOGGER = logging.getLogger(__name__)


# ---- entry resolution ---------------------------------------------------


def _entries(hass: HomeAssistant) -> dict[str, TizenNotifierRuntime]:
    return {
        entry.entry_id: entry.runtime_data
        for entry in hass.config_entries.async_entries(DOMAIN)
        if getattr(entry, "runtime_data", None) is not None
    }


def _resolve_runtime(hass: HomeAssistant, call: ServiceCall) -> TizenNotifierRuntime:
    runtimes = _entries(hass)
    if not runtimes:
        raise HomeAssistantError("No Tizen Notifier TV is loaded")

    data = call.data

    # 1. Explicit entry_id
    entry_id = data.get("entry_id")
    if entry_id:
        if entry_id in runtimes:
            return runtimes[entry_id]
        raise HomeAssistantError(f"Unknown Tizen Notifier entry: {entry_id}")

    # 2. Target device(s)
    device_ids = data.get("device_id") or []
    if isinstance(device_ids, str):
        device_ids = [device_ids]
    dev_reg = dr.async_get(hass)
    for device_id in device_ids:
        device = dev_reg.async_get(device_id)
        if device:
            for ce_id in device.config_entries:
                if ce_id in runtimes:
                    return runtimes[ce_id]

    # 3. Target entity(ies)
    entity_ids = data.get("entity_id") or []
    if isinstance(entity_ids, str):
        entity_ids = [entity_ids]
    ent_reg = er.async_get(hass)
    for entity_id in entity_ids:
        entity = ent_reg.async_get(entity_id)
        if entity and entity.config_entry_id in runtimes:
            return runtimes[entity.config_entry_id]

    # 3b. Target area(s)
    area_ids = data.get("area_id") or []
    if isinstance(area_ids, str):
        area_ids = [area_ids]
    for area_id in area_ids:
        for entity in er.async_entries_for_area(ent_reg, area_id):
            if entity.config_entry_id in runtimes:
                return runtimes[entity.config_entry_id]

    # 4. Free-form `tv`: entry title or host
    tv = data.get("tv")
    if tv:
        needle = str(tv).strip().lower()
        for runtime in runtimes.values():
            entry = runtime.entry
            if needle in (entry.title.lower(), str(entry.data.get(CONF_HOST, "")).lower()):
                return runtime
        raise HomeAssistantError(f"Unknown TV: {tv}")

    if len(runtimes) == 1:
        return next(iter(runtimes.values()))
    raise HomeAssistantError("Choose a TV with target (device/entity), entry_id or tv")


# ---- payload construction -----------------------------------------------


def _as_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


TEMPLATE_MARKERS = ("{{", "{%")


def render_template_text(
    hass: HomeAssistant, text: str, variables: dict[str, Any] | None = None
) -> str:
    """Render a Home Assistant template string, or return it unchanged."""
    if not isinstance(text, str) or not any(m in text for m in TEMPLATE_MARKERS):
        return text
    try:
        return Template(text, hass).async_render(
            variables=variables, parse_result=False
        )
    except Exception as err:  # noqa: BLE001 - keep the service error readable
        raise HomeAssistantError(f"Template error: {err}") from err


def render_templates(
    hass: HomeAssistant, value: Any, variables: dict[str, Any] | None = None
) -> Any:
    """Render templates in every string inside a JSON-like value."""
    if isinstance(value, str):
        return render_template_text(hass, value, variables)
    if isinstance(value, (list, tuple)):
        return type(value)(render_templates(hass, item, variables) for item in value)
    if isinstance(value, dict):
        return {key: render_templates(hass, item, variables) for key, item in value.items()}
    return value


async def _tts_url(
    hass: HomeAssistant, ha_url: str, text: str, data: dict[str, Any]
) -> str:
    """Generate TTS audio with Home Assistant and return the URL the TV can fetch."""
    if not ha_url:
        raise HomeAssistantError("Set the Home Assistant URL in the integration options for TTS")
    if "tts" not in hass.config.components:
        raise HomeAssistantError("No TTS engine is loaded in Home Assistant")

    from homeassistant.components import media_source
    from homeassistant.components.tts import generate_media_source_id

    if media_source.DOMAIN not in hass.config.components:
        await async_setup_component(hass, media_source.DOMAIN, {})

    engine = str(data.get("tts_engine") or "").strip() or None
    language = str(data.get("tts_language") or "").strip() or None
    options = data.get("tts_options") or None
    try:
        media_id = generate_media_source_id(hass, text, engine, language, options)
        resolved = await media_source.async_resolve_media(hass, media_id, None)
    except HomeAssistantError as err:
        raise HomeAssistantError(f"TTS failed: {err}") from err
    except Exception as err:  # noqa: BLE001 - keep the service error readable
        raise HomeAssistantError(f"TTS failed: {err}") from err

    url = resolved.url
    if url.startswith("/"):
        url = f"{ha_url}{url}"
    return url


async def _attach_sound(
    hass: HomeAssistant, ha_url: str, request: dict[str, Any], data: dict[str, Any]
) -> None:
    """Add `sound` from the tts/sound/volume fields when the request has none."""
    if request.get("sound"):
        return
    tts_text = str(data.get("tts") or "").strip()
    sound = data.get("sound")
    if tts_text:
        src = await _tts_url(hass, ha_url, tts_text, data)
        # Speech needs full scale by default (the 0.35 default is for chimes/tones).
        volume = float(data.get("volume", 1.0))
        volume = min(max(volume, 0.0), 1.0)
        request["sound"] = {"src": src, "volume": volume**3}
    elif sound:
        src = str(sound)
        if src.startswith("/"):
            src = f"{ha_url}{src}"
        volume = float(data.get("volume", DEFAULT_VOLUME))
        volume = min(max(volume, 0.0), 1.0)
        request["sound"] = {"src": src, "volume": volume**3}


async def build_notify_payload(
    hass: HomeAssistant, runtime: TizenNotifierRuntime, data: dict[str, Any]
) -> dict[str, Any]:
    """Build a /notify request, like script.tizen_notify in the YAML package."""
    entry = runtime.entry
    ha_url = ha_url_for_entry(hass, entry)

    payload = data.get("payload")
    if payload:
        request = dict(payload)
        await _attach_sound(hass, ha_url, request, data)
        return request

    source = str(data.get("image") or "")
    if source.startswith("camera."):
        state = hass.states.get(source)
        token = state.attributes.get("access_token", "") if state else ""
        source = f"{ha_url}/api/camera_proxy/{source}?token={token}"
    elif source.startswith("/"):
        source = f"{ha_url}{source}"

    has_img = len(source) > 0
    duration = float(data.get("duration", DEFAULT_NOTIFY_DURATION))
    width = int(data.get("w", 900) or 900)
    width = min(max(width, 200), 1920)
    card_h = 230 if has_img else 200
    tx = 370 if has_img else 40
    tw = width - tx - 40
    title = str(data.get("title") or "Home Assistant")
    message = str(data.get("message") or "")
    markup = _as_bool(data.get("markup", False))
    refresh_ms = int(data.get("refresh_ms", 0) or 0)

    raw_buttons = data.get("buttons") or []
    if isinstance(raw_buttons, (str, dict)):
        raw_buttons = [raw_buttons]
    buttons = list(raw_buttons)
    height = card_h + (100 if buttons else 0)

    children: list[dict[str, Any]] = []
    if has_img:
        image_node: dict[str, Any] = {
            "type": "image",
            "src": source,
            "x": 20,
            "y": 20,
            "w": 320,
            "h": card_h - 40,
            "radius": 16,
            "fit": "cover",
        }
        if refresh_ms > 0:
            image_node["refresh_ms"] = refresh_ms
        children.append(image_node)

    children.append(
        {
            "type": "text",
            "x": tx,
            "y": 26,
            "w": tw,
            "text": title,
            "size": 30,
            "bold": True,
            "color": "#73bfff",
            "ellipsis": True,
        }
    )
    children.append(
        {
            "type": "text",
            "name": "message",
            "x": tx,
            "y": 86,
            "w": tw,
            "h": card_h - 86 - 36,
            "text": message,
            "size": 36,
            "color": "#ffffff",
            "multiline": True,
            "ellipsis": True,
            "markup": markup,
        }
    )
    if duration > 0 and not buttons:
        children.append(
            {
                "type": "progress",
                "x": tx,
                "y": card_h - 26,
                "w": tw,
                "h": 8,
                "radius": 4,
                "bg": "#ffffff22",
                "color": "#73bfff",
            }
        )

    if buttons:
        count = len(buttons)
        bw = int((width - 80 - 20 * (count - 1)) / count)
        for index, button in enumerate(buttons):
            if isinstance(button, dict):
                label = str(button.get("label", ""))
                button_id = str(button.get("id") or label.lower().replace(" ", "_"))
                action_data = button.get("data")
            else:
                label = str(button)
                button_id = label.lower().replace(" ", "_")
                action_data = None
            node: dict[str, Any] = {
                "type": "box",
                "action": button_id,
                "x": 40 + index * (bw + 20),
                "y": card_h,
                "w": bw,
                "h": 70,
                "radius": 35,
                "bg": "#2a2a33",
                "focus": {"bg": "#2f7fd6", "scale": 1.06},
                "children": [
                    {
                        "type": "text",
                        "x": 0,
                        "y": 0,
                        "w": bw,
                        "h": 70,
                        "text": label,
                        "size": 28,
                        "color": "#ffffff",
                        "align": "center",
                        "valign": "center",
                    }
                ],
            }
            if action_data is not None:
                node["data"] = action_data
            children.append(node)

    request: dict[str, Any] = {
        "duration": duration,
        "w": width,
        "h": height,
        "anchor": str(data.get("anchor") or "top-right"),
        "root": {
            "type": "box",
            "bg": "#0d0d12f0",
            "radius": 28,
            "shadow": {"blur": 30, "y": 8, "color": "#000000c0"},
            "children": children,
        },
    }

    if data.get("level"):
        request["level"] = str(data["level"])
    if data.get("id"):
        request["id"] = str(data["id"])
    if "timeout" in data and data["timeout"] is not None:
        request["timeout"] = int(data["timeout"])
    if data.get("data") is not None:
        request["data"] = data["data"]

    callback_url = None
    webhook_id = data.get("webhook_id")
    if webhook_id:
        callback_url = f"{ha_url}/api/webhook/{webhook_id}"
    elif _as_bool(data.get("event", False)):
        callback_url = f"{ha_url}/api/webhook/{callback_webhook_id(entry.entry_id)}"
    if callback_url and ha_url:
        request["callback"] = callback_url
        if data.get("data") is None:
            request["data"] = {"entry_id": entry.entry_id}

    await _attach_sound(hass, ha_url, request, data)
    return request


# ---- handlers ------------------------------------------------------------


def _http_error(err: Exception) -> HomeAssistantError:
    if isinstance(err, TizenNotifierAuthError):
        return HomeAssistantError("The TV refused the token (check the integration options)")
    return HomeAssistantError(str(err))


async def _handle_notify(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    data = render_templates(hass, dict(call.data))
    if _as_bool(data.get("ensure", True)):
        try:
            await runtime.api.ensure_running()
        except TizenNotifierError as err:
            raise _http_error(err) from err
    payload = await build_notify_payload(hass, runtime, data)
    try:
        return await runtime.api.notify(payload)
    except TizenNotifierError as err:
        raise _http_error(err) from err


async def _handle_render(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    text = str(call.data.get("template") or "")
    variables = call.data.get("variables") or None
    return {"text": render_template_text(hass, text, variables)}


async def _handle_dismiss(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    try:
        return await runtime.api.dismiss(
            msg_id=call.data.get("id"),
            all_messages=_as_bool(call.data.get("all", False)),
        )
    except TizenNotifierError as err:
        raise _http_error(err) from err


async def _handle_update(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    payload: dict[str, Any] = {"id": call.data["id"], "nodes": call.data["nodes"]}
    if call.data.get("duration") is not None:
        payload["duration"] = call.data["duration"]
    try:
        return await runtime.api.update(payload)
    except TizenNotifierError as err:
        raise _http_error(err) from err


async def _handle_dashboard_start(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    data = call.data
    payload: dict[str, Any] = {}
    if data.get("options"):
        payload.update(dict(data["options"]))
    if data.get("dashboard") is not None:
        payload["dashboard"] = data["dashboard"]
    if data.get("config") is not None:
        payload["config"] = data["config"]
    if data.get("view") not in (None, ""):
        payload["view"] = str(data["view"])
    payload.setdefault("id", "main")
    if "dashboard" not in payload and "config" not in payload:
        raise HomeAssistantError("dashboard (url_path) or config is required")
    if _as_bool(data.get("ensure", True)):
        try:
            await runtime.api.ensure_running()
        except TizenNotifierError as err:
            raise _http_error(err) from err
    try:
        return await runtime.api.dashboard_start(payload)
    except TizenNotifierError as err:
        raise _http_error(err) from err


async def _handle_dashboard_stop(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    try:
        return await runtime.api.dashboard_stop(
            dash_id=call.data.get("id"),
            all_dashboards=_as_bool(call.data.get("all", False)),
        )
    except TizenNotifierError as err:
        raise _http_error(err) from err


async def _handle_selftest(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    try:
        result = await runtime.api.selftest()
    except TizenNotifierError as err:
        raise _http_error(err) from err
    await runtime.coordinator.async_request_refresh()
    return result


async def _handle_restart(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    try:
        await runtime.api.restart()
    except TizenNotifierError as err:
        raise _http_error(err) from err
    await runtime.coordinator.async_request_refresh()
    return {"ok": True}


async def _handle_set_allow(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    try:
        result = await runtime.api.set_allow(list(call.data["allow"]))
    except TizenNotifierError as err:
        raise _http_error(err) from err
    await runtime.coordinator.async_request_refresh()
    return result


async def _handle_get_log(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    try:
        return await runtime.api.log(int(call.data.get("lines", 100)))
    except TizenNotifierError as err:
        raise _http_error(err) from err


async def _handle_play(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_runtime(hass, call)
    payload = dict(call.data.get("payload") or {})
    for key in ("src", "start", "volume", "w", "h", "x", "y", "anchor", "margin", "opacity", "quality", "duration", "bg", "level", "id"):
        if key in call.data and call.data[key] is not None:
            payload[key] = call.data[key]
    if not payload.get("src"):
        raise HomeAssistantError("src is required")
    if _as_bool(call.data.get("ensure", True)):
        try:
            await runtime.api.ensure_running()
        except TizenNotifierError as err:
            raise _http_error(err) from err
    try:
        return await runtime.api.play(payload)
    except TizenNotifierError as err:
        raise _http_error(err) from err


# ---- registration ----------------------------------------------------------

TARGET_FIELDS: dict[Any, Any] = {
    vol.Optional("entry_id"): cv.string,
    vol.Optional("tv"): cv.string,
    vol.Optional("entity_id"): vol.Any(cv.entity_id, cv.entity_ids),
    vol.Optional("device_id"): vol.Any(cv.string, [cv.string]),
    vol.Optional("area_id"): vol.Any(cv.string, [cv.string]),
}

SCHEMAS: dict[str, vol.Schema] = {
    "notify": vol.Schema(
        {
            **TARGET_FIELDS,
            vol.Optional("title"): cv.string,
            vol.Optional("message"): cv.string,
            vol.Optional("image"): cv.string,
            vol.Optional("refresh_ms"): vol.All(vol.Coerce(int), vol.Range(min=0, max=10000)),
            vol.Optional("duration"): vol.Coerce(float),
            vol.Optional("anchor"): cv.string,
            vol.Optional("w"): vol.All(vol.Coerce(int), vol.Range(min=10, max=1920)),
            vol.Optional("level"): cv.string,
            vol.Optional("sound"): cv.string,
            vol.Optional("tts"): cv.string,
            vol.Optional("tts_engine"): cv.string,
            vol.Optional("tts_language"): cv.string,
            vol.Optional("tts_options"): dict,
            vol.Optional("volume"): vol.Coerce(float),
            vol.Optional("buttons"): vol.Any(cv.string, dict, list),
            vol.Optional("webhook_id"): cv.string,
            vol.Optional("event"): cv.boolean,
            vol.Optional("id"): cv.string,
            vol.Optional("markup"): cv.boolean,
            vol.Optional("timeout"): vol.Coerce(int),
            vol.Optional("data"): dict,
            vol.Optional("ensure"): cv.boolean,
            vol.Optional("payload"): dict,
        }
    ),
    "render": vol.Schema(
        {
            vol.Required("template"): cv.string,
            vol.Optional("variables"): dict,
        }
    ),
    "dismiss": vol.Schema(
        {
            vol.Optional("id"): cv.string,
            vol.Optional("all"): cv.boolean,
        }
    ),
    "update": vol.Schema(
        {
            vol.Required("id"): cv.string,
            vol.Required("nodes"): dict,
            vol.Optional("duration"): vol.Coerce(float),
        }
    ),
    "dashboard_start": vol.Schema(
        {
            vol.Optional("dashboard"): cv.string,
            vol.Optional("config"): dict,
            vol.Optional("view"): vol.Any(cv.string, vol.Coerce(int)),
            vol.Optional("options"): dict,
            vol.Optional("ensure"): cv.boolean,
        }
    ),
    "dashboard_stop": vol.Schema(
        {
            vol.Optional("id"): cv.string,
            vol.Optional("all"): cv.boolean,
        }
    ),
    "selftest": vol.Schema(
        {
        }
    ),
    "restart": vol.Schema(
        {
        }
    ),
    "set_allow": vol.Schema(
        {
            vol.Required("allow"): vol.All(cv.ensure_list, [cv.string]),
        }
    ),
    "get_log": vol.Schema(
        {
            vol.Optional("lines"): vol.All(vol.Coerce(int), vol.Range(min=1, max=300)),
        }
    ),
    "play": vol.Schema(
        {
            vol.Optional("src"): cv.string,
            vol.Optional("start"): vol.Coerce(float),
            vol.Optional("volume"): vol.Coerce(float),
            vol.Optional("w"): vol.Coerce(int),
            vol.Optional("h"): vol.Coerce(int),
            vol.Optional("x"): vol.Coerce(int),
            vol.Optional("y"): vol.Coerce(int),
            vol.Optional("anchor"): cv.string,
            vol.Optional("margin"): vol.Any(vol.Coerce(int), list),
            vol.Optional("opacity"): vol.Coerce(float),
            vol.Optional("quality"): cv.string,
            vol.Optional("duration"): vol.Coerce(float),
            vol.Optional("bg"): cv.string,
            vol.Optional("level"): cv.string,
            vol.Optional("id"): cv.string,
            vol.Optional("ensure"): cv.boolean,
            vol.Optional("payload"): dict,
        }
    ),
}

HANDLERS = {
    "notify": _handle_notify,
    "render": _handle_render,
    "dismiss": _handle_dismiss,
    "update": _handle_update,
    "dashboard_start": _handle_dashboard_start,
    "dashboard_stop": _handle_dashboard_stop,
    "selftest": _handle_selftest,
    "restart": _handle_restart,
    "set_allow": _handle_set_allow,
    "get_log": _handle_get_log,
    "play": _handle_play,
}


async def async_setup_services(hass: HomeAssistant) -> None:
    """Register the tizen_notifier.* services once."""
    if hass.services.has_service(DOMAIN, "notify"):
        return

    for name, handler in HANDLERS.items():

        async def _service(call: ServiceCall, _handler=handler) -> ServiceResponse:
            return await _handler(hass, call)

        schema = vol.Schema({**SCHEMAS[name].schema, **TARGET_FIELDS})
        hass.services.async_register(
            DOMAIN,
            name,
            _service,
            schema=schema,
            supports_response=SupportsResponse.OPTIONAL,
        )
