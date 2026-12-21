from __future__ import annotations

from contextvars import ContextVar, Token
from typing import NamedTuple

_DEFAULT_TENANT_ID = "default"
_CURRENT_TENANT_ID: ContextVar[str] = ContextVar("current_tenant_id", default=_DEFAULT_TENANT_ID)


def normalize_tenant_id(value: str | None) -> str:
    tenant_id = str(value or "").strip()
    return tenant_id or _DEFAULT_TENANT_ID


def get_current_tenant_id() -> str:
    return normalize_tenant_id(_CURRENT_TENANT_ID.get())


def set_current_tenant_id(value: str | None) -> Token[str]:
    return _CURRENT_TENANT_ID.set(normalize_tenant_id(value))


def reset_current_tenant_id(token: Token[str]) -> None:
    _CURRENT_TENANT_ID.reset(token)


class PortalPrincipal(NamedTuple):
    member_id: int | None
    created_at: str | None
    hidden_admin: bool


# Auth dependencies can run in a worker with a copy of the request context.
# Both contexts share this request-owned slot.
_PORTAL_PRINCIPAL: ContextVar[list[PortalPrincipal] | None] = ContextVar("portal_principal", default=None)


def set_portal_principal_context() -> Token:
    return _PORTAL_PRINCIPAL.set([])


def reset_portal_principal_context(token: Token) -> None:
    _PORTAL_PRINCIPAL.reset(token)


def register_portal_principal(principal: PortalPrincipal) -> None:
    slot = _PORTAL_PRINCIPAL.get()
    if slot is not None:
        slot[:] = [principal]


def get_portal_principal() -> PortalPrincipal | None:
    slot = _PORTAL_PRINCIPAL.get()
    return slot[0] if slot else None
