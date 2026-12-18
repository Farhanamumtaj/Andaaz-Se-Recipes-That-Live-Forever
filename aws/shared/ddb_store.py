"""Schema-adaptive DynamoDB repository for AndaazSessions and AndaazRecipes."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any

from .aws_clients import (
    StructuredLogger,
    from_dynamodb_safe,
    get_boto3_client,
    get_boto3_resource,
    to_dynamodb_safe,
)

logger = StructuredLogger("andaaz.ddb_store")

SESSIONS_TABLE_NAME = os.environ.get("SESSIONS_TABLE", "AndaazSessions")
RECIPES_TABLE_NAME = os.environ.get("RECIPES_TABLE", "AndaazRecipes")

# Discovered or explicitly configured table key schemas
_SCHEMA_CACHE: dict[str, tuple[str, str | None, str | None]] = {}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _discover_table_schema(
    table_name: str,
    env_pk: str,
    env_sk: str,
    env_user_gsi: str,
    default_pk: str,
) -> tuple[str, str | None, str | None]:
    """
    Resolve (partition_key, sort_key, user_gsi_name) using environment variables first,
    then live DynamoDB DescribeTable inspection once per container cold start.
    """
    if table_name in _SCHEMA_CACHE:
        return _SCHEMA_CACHE[table_name]

    pk = os.environ.get(env_pk, "").strip()
    sk = os.environ.get(env_sk, "").strip() or None
    user_gsi = os.environ.get(env_user_gsi, "").strip() or None

    if pk:
        _SCHEMA_CACHE[table_name] = (pk, sk, user_gsi)
        return _SCHEMA_CACHE[table_name]

    try:
        ddb_client = get_boto3_client("dynamodb")
        desc = ddb_client.describe_table(TableName=table_name)["Table"]
        key_schema = desc.get("KeySchema") or []
        discovered_pk = default_pk
        discovered_sk: str | None = None
        for entry in key_schema:
            if entry.get("KeyType") == "HASH":
                discovered_pk = entry["AttributeName"]
            elif entry.get("KeyType") == "RANGE":
                discovered_sk = entry["AttributeName"]

        discovered_gsi: str | None = None
        for gsi in desc.get("GlobalSecondaryIndexes") or []:
            gsi_keys = gsi.get("KeySchema") or []
            hash_keys = [k["AttributeName"] for k in gsi_keys if k.get("KeyType") == "HASH"]
            if "userId" in hash_keys or "ownerId" in hash_keys:
                discovered_gsi = gsi["IndexName"]
                break

        _SCHEMA_CACHE[table_name] = (discovered_pk, discovered_sk, discovered_gsi)
        logger.info(
            "Discovered DynamoDB table schema",
            table=table_name,
            pk=discovered_pk,
            sk=discovered_sk,
            user_gsi=discovered_gsi,
        )
        return _SCHEMA_CACHE[table_name]
    except Exception as exc:
        logger.warning(
            "Could not describe DynamoDB table; falling back to default PK",
            table=table_name,
            default_pk=default_pk,
            error=str(exc),
        )
        _SCHEMA_CACHE[table_name] = (default_pk, None, None)
        return _SCHEMA_CACHE[table_name]


def _build_key(
    pk_name: str,
    sk_name: str | None,
    session_id: str,
    user_id: str | None = None,
    is_recipe: bool = False,
) -> dict[str, str]:
    def value_for(attr: str) -> str:
        if attr in ("userId", "ownerId") and user_id:
            return user_id
        if attr in ("recipeId", "id") and is_recipe:
            return session_id
        return session_id

    key = {pk_name: value_for(pk_name)}
    if sk_name:
        key[sk_name] = value_for(sk_name)
    return key


class AndaazDynamoStore:
    """Repository wrapping AndaazSessions and AndaazRecipes tables."""

    def __init__(self, ddb_resource: Any = None) -> None:
        self._resource = ddb_resource

    @property
    def resource(self) -> Any:
        if self._resource is None:
            self._resource = get_boto3_resource("dynamodb")
        return self._resource

    def _sessions_table(self) -> tuple[Any, str, str | None, str | None]:
        pk, sk, gsi = _discover_table_schema(
            SESSIONS_TABLE_NAME,
            "SESSIONS_PK",
            "SESSIONS_SK",
            "SESSIONS_USER_GSI",
            "sessionId",
        )
        return self.resource.Table(SESSIONS_TABLE_NAME), pk, sk, gsi

    def _recipes_table(self) -> tuple[Any, str, str | None, str | None]:
        pk, sk, gsi = _discover_table_schema(
            RECIPES_TABLE_NAME,
            "RECIPES_PK",
            "RECIPES_SK",
            "RECIPES_USER_GSI",
            "recipeId",
        )
        return self.resource.Table(RECIPES_TABLE_NAME), pk, sk, gsi

    def put_session(self, session_item: dict[str, Any]) -> dict[str, Any]:
        table, pk, sk, _ = self._sessions_table()
        item = dict(session_item)
        item.setdefault("sessionId", item.get("id") or "")
        item[pk] = item.get(pk) or item["sessionId"]
        if sk and sk not in item:
            item[sk] = item.get("userId") if sk in ("userId", "ownerId") else item["sessionId"]
        table.put_item(Item=to_dynamodb_safe(item))
        return item

    def get_session(self, session_id: str, user_id: str | None = None) -> dict[str, Any] | None:
        table, pk, sk, _ = self._sessions_table()
        key = _build_key(pk, sk, session_id, user_id=user_id, is_recipe=False)
        resp = table.get_item(Key=key)
        item = resp.get("Item")
        if item:
            return from_dynamodb_safe(item)
        # If table uses composite key without user_id provided (internal Step Function worker), query/scan by sessionId
        if sk and not user_id:
            from boto3.dynamodb.conditions import Attr  # local import for testability

            scan = table.scan(FilterExpression=Attr("sessionId").eq(session_id), Limit=1)
            items = scan.get("Items") or []
            return from_dynamodb_safe(items[0]) if items else None
        return None

    def update_session_status(
        self,
        session_id: str,
        user_id: str | None = None,
        *,
        status: str | None = None,
        stage: str | None = None,
        error_message: str | None = None,
        extra_fields: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        existing = self.get_session(session_id, user_id=user_id)
        if not existing:
            return None
        resolved_user = str(existing.get("userId") or user_id or "")
        updated = dict(existing)
        updated["updatedAt"] = utc_now_iso()
        if status is not None:
            updated["status"] = status
        if stage is not None:
            updated["stage"] = stage
        if error_message is not None:
            updated["errorMessage"] = error_message
        if extra_fields:
            updated.update(extra_fields)
        if status and status != "failed" and "errorMessage" in updated and error_message is None:
            updated.pop("errorMessage", None)
        return self.put_session(updated | ({"userId": resolved_user} if resolved_user else {}))

    def list_user_sessions(self, user_id: str) -> list[dict[str, Any]]:
        table, pk, _, gsi = self._sessions_table()
        from boto3.dynamodb.conditions import Attr, Key

        items: list[dict[str, Any]] = []
        if pk in ("userId", "ownerId"):
            resp = table.query(KeyConditionExpression=Key(pk).eq(user_id))
            items = resp.get("Items") or []
        elif gsi:
            resp = table.query(
                IndexName=gsi,
                KeyConditionExpression=Key("userId").eq(user_id),
            )
            items = resp.get("Items") or []
        else:
            # Safe filtered scan fallback only when no userId GSI is configured on the table
            scan_kwargs: dict[str, Any] = {"FilterExpression": Attr("userId").eq(user_id)}
            while True:
                resp = table.scan(**scan_kwargs)
                items.extend(resp.get("Items") or [])
                last_key = resp.get("LastEvaluatedKey")
                if not last_key:
                    break
                scan_kwargs["ExclusiveStartKey"] = last_key

        decoded = [from_dynamodb_safe(it) for it in items]
        decoded.sort(key=lambda x: str(x.get("createdAt") or ""), reverse=True)
        return decoded

    def delete_session(self, session_id: str, user_id: str) -> None:
        table, pk, sk, _ = self._sessions_table()
        key = _build_key(pk, sk, session_id, user_id=user_id, is_recipe=False)
        table.delete_item(Key=key)

    def put_recipe(self, recipe_item: dict[str, Any]) -> dict[str, Any]:
        table, pk, sk, _ = self._recipes_table()
        item = dict(recipe_item)
        rid = str(item.get("id") or item.get("recipeId") or item.get("sessionId") or "")
        item["id"] = rid
        item["recipeId"] = rid
        item.setdefault("sessionId", rid)
        item[pk] = item.get(pk) or (item.get("userId") if pk in ("userId", "ownerId") else rid)
        if sk and sk not in item:
            item[sk] = item.get("userId") if sk in ("userId", "ownerId") else rid
        table.put_item(Item=to_dynamodb_safe(item))
        return item

    def get_recipe(self, session_id: str, user_id: str | None = None) -> dict[str, Any] | None:
        table, pk, sk, _ = self._recipes_table()
        key = _build_key(pk, sk, session_id, user_id=user_id, is_recipe=True)
        resp = table.get_item(Key=key)
        item = resp.get("Item")
        if item:
            return from_dynamodb_safe(item)
        if sk and not user_id:
            from boto3.dynamodb.conditions import Attr

            scan = table.scan(FilterExpression=Attr("sessionId").eq(session_id), Limit=1)
            items = scan.get("Items") or []
            return from_dynamodb_safe(items[0]) if items else None
        return None

    def list_user_recipes(self, user_id: str) -> list[dict[str, Any]]:
        table, pk, _, gsi = self._recipes_table()
        from boto3.dynamodb.conditions import Attr, Key

        items: list[dict[str, Any]] = []
        if pk in ("userId", "ownerId"):
            resp = table.query(KeyConditionExpression=Key(pk).eq(user_id))
            items = resp.get("Items") or []
        elif gsi:
            resp = table.query(
                IndexName=gsi,
                KeyConditionExpression=Key("userId").eq(user_id),
            )
            items = resp.get("Items") or []
        else:
            scan_kwargs: dict[str, Any] = {
                "FilterExpression": Attr("userId").eq(user_id) | Attr("ownerId").eq(user_id)
            }
            while True:
                resp = table.scan(**scan_kwargs)
                items.extend(resp.get("Items") or [])
                last_key = resp.get("LastEvaluatedKey")
                if not last_key:
                    break
                scan_kwargs["ExclusiveStartKey"] = last_key

        decoded = [from_dynamodb_safe(it) for it in items]
        decoded.sort(key=lambda x: str(x.get("createdAt") or ""), reverse=True)
        return decoded

    def delete_recipe(self, session_id: str, user_id: str) -> None:
        table, pk, sk, _ = self._recipes_table()
        key = _build_key(pk, sk, session_id, user_id=user_id, is_recipe=True)
        table.delete_item(Key=key)
