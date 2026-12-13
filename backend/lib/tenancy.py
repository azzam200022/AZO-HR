"""Trusted workspace context and Mongo collection scoping.

Workspace identity is derived from the authenticated session by middleware. It is never
accepted from request payloads. The database wrapper applies the scope to every HR
collection operation, including writes addressed by a guessed record ID.
"""

from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from http.cookies import SimpleCookie
from typing import Any

from starlette.types import ASGIApp, Receive, Scope, Send

TENANT_COLLECTIONS = (
    "employees",
    "attendance",
    "attendance_archive",
    "leaves",
    "payroll",
    "locations",
    "employee_products",
    "sessions",
    "device_change_requests",
    "push_tokens",
    "web_push_subscriptions",
    "notifications",
    "messages",
    "adjustments",
    "account_deletion_requests",
    "salary_deduction_requests",
)

_tenant_id: ContextVar[str | None] = ContextVar("hr_tenant_id", default=None)


def current_tenant_id() -> str | None:
    return _tenant_id.get()


@contextmanager
def tenant_scope(tenant_id: str | None):
    """Temporarily select a server-verified tenant (used by login and scheduled jobs)."""
    token = _tenant_id.set(tenant_id or None)
    try:
        yield
    finally:
        _tenant_id.reset(token)


def _scoped_query(query: dict | None) -> dict:
    tenant_id = current_tenant_id()
    source = deepcopy(query or {})
    if not tenant_id:
        return source
    return {"$and": [source, {"tenant_id": tenant_id}]} if source else {"tenant_id": tenant_id}


def _scoped_update(update: Any) -> Any:
    tenant_id = current_tenant_id()
    if not tenant_id or not isinstance(update, dict):
        return deepcopy(update)

    result = deepcopy(update)
    # A request can update business fields, never move a document into another workspace.
    for operator in ("$set", "$unset", "$inc", "$rename", "$min", "$max", "$mul"):
        values = result.get(operator)
        if isinstance(values, dict):
            values.pop("tenant_id", None)
            if operator == "$rename":
                for key, value in list(values.items()):
                    if value == "tenant_id":
                        values.pop(key, None)
    result.setdefault("$setOnInsert", {})["tenant_id"] = tenant_id
    return result


class TenantScopedCollection:
    """Small proxy that makes tenant filters and ownership stamps unavoidable."""

    _QUERY_METHODS = {
        "find",
        "find_one",
        "count_documents",
        "delete_one",
        "delete_many",
        "update_one",
        "update_many",
        "replace_one",
        "find_one_and_update",
        "find_one_and_replace",
        "find_one_and_delete",
    }

    def __init__(self, collection: Any):
        self._collection = collection

    def __getattr__(self, name: str):
        method = getattr(self._collection, name)
        if name not in self._QUERY_METHODS and name not in {
            "insert_one",
            "insert_many",
            "aggregate",
            "distinct",
        }:
            return method

        def call(*args, **kwargs):
            args = list(args)
            if name in self._QUERY_METHODS:
                if args:
                    args[0] = _scoped_query(args[0])
                else:
                    kwargs["filter"] = _scoped_query(kwargs.get("filter"))
                if name in {
                    "update_one",
                    "update_many",
                    "find_one_and_update",
                }:
                    if len(args) > 1:
                        args[1] = _scoped_update(args[1])
                    elif "update" in kwargs:
                        kwargs["update"] = _scoped_update(kwargs["update"])
                elif name in {"replace_one", "find_one_and_replace"}:
                    replacement = args[1] if len(args) > 1 else kwargs.get("replacement")
                    if replacement is None:
                        return method(*args, **kwargs)
                    replacement = deepcopy(replacement)
                    if current_tenant_id():
                        replacement["tenant_id"] = current_tenant_id()
                    if len(args) > 1:
                        args[1] = replacement
                    else:
                        kwargs["replacement"] = replacement
            elif name == "insert_one":
                document = deepcopy(args[0] if args else kwargs["document"])
                if current_tenant_id():
                    document["tenant_id"] = current_tenant_id()
                if args:
                    args[0] = document
                else:
                    kwargs["document"] = document
            elif name == "insert_many":
                source = args[0] if args else kwargs["documents"]
                documents = [deepcopy(document) for document in source]
                if current_tenant_id():
                    for document in documents:
                        document["tenant_id"] = current_tenant_id()
                if args:
                    args[0] = documents
                else:
                    kwargs["documents"] = documents
            elif name == "aggregate":
                pipeline = deepcopy(args[0] if args else kwargs["pipeline"])
                if current_tenant_id():
                    pipeline.insert(0, {"$match": {"tenant_id": current_tenant_id()}})
                if args:
                    args[0] = pipeline
                else:
                    kwargs["pipeline"] = pipeline
            elif name == "distinct":
                query_index = 1
                if len(args) > query_index:
                    args[query_index] = _scoped_query(args[query_index])
                elif "filter" in kwargs:
                    kwargs["filter"] = _scoped_query(kwargs.get("filter"))
                elif len(args) <= query_index:
                    kwargs["filter"] = _scoped_query(None)
            return method(*args, **kwargs)

        return call


class TenantScopedDatabase:
    def __init__(self, database: Any, *, unscoped: tuple[str, ...] = ("users", "status_checks")):
        self._database = database
        self._unscoped = set(unscoped)

    def __getitem__(self, name: str):
        collection = self._database[name]
        return collection if name in self._unscoped else TenantScopedCollection(collection)

    def __getattr__(self, name: str):
        return self[name]


class TenantScopeMiddleware:
    """Resolve the signed HttpOnly cookie before routes and bind its workspace."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        cookie_header = next(
            (value.decode("latin-1") for key, value in scope.get("headers", []) if key.lower() == b"cookie"),
            "",
        )
        token = None
        if cookie_header:
            cookies = SimpleCookie()
            try:
                cookies.load(cookie_header)
                token = cookies.get("hr_session").value if cookies.get("hr_session") else None
            except Exception:
                token = None

        principal = None
        if token:
            # Imported lazily: auth uses the shared database wrapper.
            from lib.auth import _principal_from_token

            principal = await _principal_from_token(token)

        context_token = _tenant_id.set(
            getattr(principal, "tenant_id", None) if principal else None
        )
        try:
            await self.app(scope, receive, send)
        finally:
            _tenant_id.reset(context_token)
