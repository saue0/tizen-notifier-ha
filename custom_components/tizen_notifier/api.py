"""HTTP client for the Tizen Notifier app and the TV's own API."""

from __future__ import annotations

import asyncio
import json
from time import monotonic
from typing import Any

import aiohttp

from .const import APP_ID


class TizenNotifierError(Exception):
    """Base error for the Tizen Notifier client."""


class TizenNotifierAuthError(TizenNotifierError):
    """The token was refused by the TV."""


class TizenNotifierConnectionError(TizenNotifierError):
    """The TV or the notifier app could not be reached."""


class TizenNotifierApi:
    """Small async client around the notifier app (:9123) and the TV API (:8001)."""

    def __init__(
        self,
        session: aiohttp.ClientSession,
        host: str,
        port: int,
        token: str,
        tv_api_port: int = 8001,
    ) -> None:
        self._session = session
        self.host = host
        self.port = port
        self.token = token
        self.tv_api_port = tv_api_port

    # ---- low level -----------------------------------------------------

    async def _request(
        self,
        method: str,
        path: str,
        body: Any = None,
        *,
        auth: bool = True,
        timeout: float = 10,
        port: int | None = None,
    ) -> dict[str, Any]:
        url = f"http://{self.host}:{port or self.port}{path}"
        headers: dict[str, str] = {}
        if auth:
            headers["Authorization"] = f"Bearer {self.token}"
        kwargs: dict[str, Any] = {
            "headers": headers,
            "timeout": aiohttp.ClientTimeout(total=timeout),
        }
        if body is not None:
            kwargs["json"] = body
        try:
            async with self._session.request(method, url, **kwargs) as resp:
                text = await resp.text()
                status = resp.status
        except (aiohttp.ClientError, TimeoutError, OSError) as err:
            raise TizenNotifierConnectionError(str(err)) from err

        data: Any
        try:
            data = _parse_json(text)
        except ValueError:
            data = {"raw": text}

        if status == 401:
            raise TizenNotifierAuthError("Unauthorized: bad or missing token")
        if status != 200:
            message = data.get("error") if isinstance(data, dict) else text
            if status >= 500:
                raise TizenNotifierConnectionError(f"HTTP {status}: {message}")
            raise TizenNotifierError(f"HTTP {status}: {message}")
        if not isinstance(data, dict):
            return {"data": data}
        return data

    # ---- notifier app (:9123) ------------------------------------------

    async def health(self) -> dict[str, Any]:
        """GET /health (no auth). Raises ConnectionError when down."""
        return await self._request("GET", "/health", auth=False, timeout=3)

    async def is_up(self) -> bool:
        try:
            data = await self.health()
        except TizenNotifierError:
            return False
        return bool(data.get("ok"))

    async def info(self) -> dict[str, Any]:
        return await self._request("GET", "/info")

    async def log(self, lines: int = 100) -> dict[str, Any]:
        return await self._request("GET", f"/log?n={int(lines)}")

    async def selftest(self) -> dict[str, Any]:
        return await self._request("POST", "/selftest", {}, timeout=30)

    async def notify(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", "/notify", payload, timeout=30)

    async def update(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", "/update", payload)

    async def dismiss(self, *, msg_id: str | None = None, all_messages: bool = False) -> dict[str, Any]:
        body: dict[str, Any] = {"all": True} if all_messages or not msg_id else {"id": msg_id}
        return await self._request("POST", "/dismiss", body)

    async def set_allow(self, allow: list[str]) -> dict[str, Any]:
        return await self._request("POST", "/config", {"allow": allow})

    async def dashboard_status(self) -> dict[str, Any]:
        return await self._request("GET", "/dashboard")

    async def dashboard_start(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", "/dashboard", payload)

    async def dashboard_stop(self, *, dash_id: str | None = None, all_dashboards: bool = False) -> dict[str, Any]:
        body: dict[str, Any] = {"all": True} if all_dashboards or not dash_id else {"id": dash_id}
        return await self._request("POST", "/dashboard/stop", body)

    async def play(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", "/play", payload)

    # ---- TV API (:8001) -------------------------------------------------

    async def tv_info(self) -> dict[str, Any]:
        return await self._request(
            "GET", "/api/v2/", auth=False, timeout=3, port=self.tv_api_port
        )

    async def tv_power(self) -> str | None:
        """Return "on", "off" or None when the TV API does not answer."""
        try:
            data = await self.tv_info()
        except TizenNotifierError:
            return None
        device = data.get("device")
        if isinstance(device, dict):
            power = device.get("PowerState")
            if isinstance(power, str):
                return power.lower()
        return None

    async def tv_launch(self) -> None:
        await self._request(
            "POST",
            f"/api/v2/applications/{APP_ID}",
            {},
            auth=False,
            timeout=5,
            port=self.tv_api_port,
        )

    # ---- lifecycle ------------------------------------------------------

    async def ensure_running(self, timeout: float = 60) -> bool:
        """Start the notifier if needed. Returns True when it had to start it.

        Never wakes a TV that is off.
        """
        if await self.is_up():
            return False
        power = await self.tv_power()
        if power != "on":
            raise TizenNotifierConnectionError("TV is off or unreachable")
        started = False
        deadline = monotonic() + timeout
        attempt = 0
        while monotonic() < deadline:
            if attempt % 5 == 0:
                try:
                    await self.tv_launch()
                except TizenNotifierError:
                    pass
            await asyncio.sleep(1)
            attempt += 1
            if await self.is_up():
                return True
            # TV API may start refusing launches right after power-on: check still on
            if attempt == 1:
                power = await self.tv_power()
                if power == "off":
                    raise TizenNotifierConnectionError("TV is off or unreachable")
        raise TizenNotifierConnectionError(
            f"Notifier did not start on {self.host} (TV off, app not installed, or not allowed)"
        )

    async def restart(self, timeout: float = 30) -> None:
        """Relaunch the notifier app over the TV API (only when the TV is on)."""
        power = await self.tv_power()
        if power != "on":
            raise TizenNotifierConnectionError("TV is off or unreachable")
        deadline = monotonic() + timeout
        attempt = 0
        while monotonic() < deadline:
            if attempt % 5 == 0:
                try:
                    await self.tv_launch()
                except TizenNotifierError:
                    pass
            await asyncio.sleep(1)
            attempt += 1
            if attempt >= 2 and await self.is_up():
                return
        raise TizenNotifierConnectionError("Notifier did not answer after restart")


def _parse_json(text: str) -> Any:
    """Parse a JSON body; raises ValueError on invalid JSON."""
    return json.loads(text)
