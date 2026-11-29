import os
import sys
from types import ModuleType
from types import SimpleNamespace

import pytest

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "tenant_scope_test")

from lib.tenancy import TenantScopedCollection, TenantScopeMiddleware, current_tenant_id, tenant_scope


class MemoryCollection:
    def __init__(self, documents=None):
        self.documents = [dict(document) for document in (documents or [])]
        self.last_pipeline = None

    @classmethod
    def matches(cls, document, query):
        for key, expected in (query or {}).items():
            if key == "$and":
                if not all(cls.matches(document, part) for part in expected):
                    return False
                continue
            if key == "$or":
                if not any(cls.matches(document, part) for part in expected):
                    return False
                continue
            actual = document.get(key)
            if isinstance(expected, dict):
                if "$exists" in expected and (key in document) != expected["$exists"]:
                    return False
                if "$ne" in expected and actual == expected["$ne"]:
                    return False
                if "$in" in expected and actual not in expected["$in"]:
                    return False
            elif actual != expected:
                return False
        return True

    async def find_one(self, query=None, *args, **kwargs):
        return next((d for d in self.documents if self.matches(d, query)), None)

    def find(self, query=None, *args, **kwargs):
        found = [d.copy() for d in self.documents if self.matches(d, query)]
        return SimpleNamespace(to_list=lambda limit: _resolved(found[:limit]))

    async def insert_one(self, document):
        self.documents.append(dict(document))
        return SimpleNamespace(inserted_id=document.get("id"))

    async def update_one(self, query, update, upsert=False):
        for document in self.documents:
            if self.matches(document, query):
                document.update(update.get("$set", {}))
                return SimpleNamespace(matched_count=1, modified_count=1, upserted_id=None)
        if upsert:
            document = dict(query)
            document.update(update.get("$setOnInsert", {}))
            document.update(update.get("$set", {}))
            self.documents.append(document)
            return SimpleNamespace(matched_count=0, modified_count=0, upserted_id=document.get("id"))
        return SimpleNamespace(matched_count=0, modified_count=0, upserted_id=None)

    async def delete_one(self, query):
        before = len(self.documents)
        self.documents = [d for d in self.documents if not self.matches(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.documents))

    async def update_many(self, query, update):
        modified = 0
        for document in self.documents:
            if not self.matches(document, query):
                continue
            document.update(update.get("$set", {}))
            modified += 1
        return SimpleNamespace(modified_count=modified, matched_count=modified)

    async def count_documents(self, query):
        return sum(1 for d in self.documents if self.matches(d, query))

    def aggregate(self, pipeline):
        self.last_pipeline = pipeline
        return []


class MemoryDatabase:
    def __init__(self, collections):
        self.collections = collections

    def __getitem__(self, name):
        return self.collections[name]


async def _resolved(value):
    return value


@pytest.mark.asyncio
async def test_guessed_ids_cannot_read_update_or_delete_another_tenant():
    collection = TenantScopedCollection(
        MemoryCollection(
            [
                {"id": "employee-a", "tenant_id": "tenant-a", "name": "A"},
                {"id": "employee-b", "tenant_id": "tenant-b", "name": "B"},
            ]
        )
    )

    with tenant_scope("tenant-a"):
        assert (await collection.find_one({"id": "employee-b"})) is None
        assert await collection.count_documents({}) == 1
        result = await collection.update_one(
            {"id": "employee-b"}, {"$set": {"name": "changed"}}
        )
        assert result.matched_count == 0
        result = await collection.delete_one({"id": "employee-b"})
        assert result.deleted_count == 0

    with tenant_scope("tenant-b"):
        record = await collection.find_one({"id": "employee-b"})
        assert record["name"] == "B"


@pytest.mark.asyncio
async def test_insert_and_update_cannot_forge_or_change_workspace():
    raw = MemoryCollection([{"id": "record-1", "tenant_id": "tenant-a", "name": "old"}])
    collection = TenantScopedCollection(raw)

    with tenant_scope("tenant-b"):
        await collection.insert_one(
            {"id": "record-2", "tenant_id": "tenant-a", "name": "new"}
        )
        await collection.update_one(
            {"id": "record-2"}, {"$set": {"name": "changed", "tenant_id": "tenant-a"}}
        )
        assert (await collection.find_one({"id": "record-1"})) is None

    assert raw.documents[1]["tenant_id"] == "tenant-b"
    assert raw.documents[1]["name"] == "changed"
    assert raw.documents[0]["tenant_id"] == "tenant-a"


@pytest.mark.asyncio
async def test_aggregate_pipeline_starts_with_the_verified_workspace_filter():
    collection = TenantScopedCollection(MemoryCollection())
    with tenant_scope("tenant-a"):
        collection.aggregate([{"$group": {"_id": "$employee_id"}}])
    assert collection._collection.last_pipeline[0] == {
        "$match": {"tenant_id": "tenant-a"}
    }


@pytest.mark.asyncio
async def test_middleware_binds_only_the_server_resolved_tenant(monkeypatch):
    fake_auth = ModuleType("lib.auth")

    async def resolve(_token):
        return SimpleNamespace(tenant_id="tenant-from-session")

    fake_auth._principal_from_token = resolve
    monkeypatch.setitem(sys.modules, "lib.auth", fake_auth)
    observed = []

    async def app(scope, receive, send):
        observed.append(current_tenant_id())

    middleware = TenantScopeMiddleware(app)
    scope = {
        "type": "http",
        "headers": [(b"cookie", b"hr_session=untrusted-client-value")],
    }
    await middleware(scope, None, None)

    assert observed == ["tenant-from-session"]
    assert current_tenant_id() is None


@pytest.mark.asyncio
async def test_legacy_migration_assigns_main_workspace_without_rewriting_existing_tenants(
    monkeypatch,
):
    import lib.db as database_module
    from lib.tenancy import TENANT_COLLECTIONS

    collections = {
        name: MemoryCollection(
            [
                {"id": f"{name}-legacy"},
                {"id": f"{name}-tenant-b", "tenant_id": "tenant-b"},
            ]
        )
        for name in TENANT_COLLECTIONS
    }
    monkeypatch.setattr(database_module, "raw_db", MemoryDatabase(collections))

    migrated = await database_module.migrate_legacy_tenant("main-workspace")

    assert migrated == len(TENANT_COLLECTIONS)
    for collection in collections.values():
        assert collection.documents[0]["tenant_id"] == "main-workspace"
        assert collection.documents[1]["tenant_id"] == "tenant-b"
