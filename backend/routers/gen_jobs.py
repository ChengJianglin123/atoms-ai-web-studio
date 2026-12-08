import json
from datetime import date, datetime
from typing import Optional

from core.database import get_db
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict
from services.gen_jobs import GenJobsService
from sqlalchemy.ext.asyncio import AsyncSession


router = APIRouter(prefix="/api/v1/entities/gen_jobs", tags=["gen_jobs"])


class GenJobsData(BaseModel):
    project_id: Optional[int] = None
    kind: str
    status: str
    payload: Optional[str] = None
    result: Optional[str] = None
    error: Optional[str] = None


class GenJobsUpdateData(BaseModel):
    project_id: Optional[int] = None
    kind: Optional[str] = None
    status: Optional[str] = None
    payload: Optional[str] = None
    result: Optional[str] = None
    error: Optional[str] = None


class GenJobsResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    project_id: Optional[int] = None
    kind: str
    status: str
    payload: Optional[str] = None
    result: Optional[str] = None
    error: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class GenJobsListResponse(BaseModel):
    items: list[GenJobsResponse]
    total: int
    skip: int
    limit: int


def parse_query(value: str | None) -> dict | None:
    if not value:
        return None
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Invalid query JSON") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="Query must be a JSON object")
    return parsed


@router.get("", response_model=GenJobsListResponse)
async def query_items(
    query: str | None = Query(None),
    sort: str | None = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=2000),
    fields: str | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    try:
        return await GenJobsService(db).get_list(
            skip=skip, limit=limit, query=parse_query(query), sort=sort, user_id=None
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/all", response_model=GenJobsListResponse)
async def query_all_items(
    query: str | None = Query(None),
    sort: str | None = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=2000),
    fields: str | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    try:
        return await GenJobsService(db).get_list(
            skip=skip, limit=limit, query=parse_query(query), sort=sort
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/{item_id}", response_model=GenJobsResponse)
async def get_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
):
    item = await GenJobsService(db).get_by_id(item_id, None)
    if item is None:
        raise HTTPException(status_code=404, detail="GenJobs not found")
    return item


@router.post("", response_model=GenJobsResponse, status_code=201)
async def create_item(
    data: GenJobsData,
    db: AsyncSession = Depends(get_db),
):
    return await GenJobsService(db).create(data.model_dump(exclude_unset=True), None)


@router.put("/{item_id}", response_model=GenJobsResponse)
async def update_item(
    item_id: int,
    data: GenJobsUpdateData,
    db: AsyncSession = Depends(get_db),
):
    item = await GenJobsService(db).update(
        item_id, data.model_dump(exclude_unset=True), None
    )
    if item is None:
        raise HTTPException(status_code=404, detail="GenJobs not found")
    return item


@router.delete("/{item_id}")
async def delete_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
):
    deleted = await GenJobsService(db).delete(item_id, None)
    if not deleted:
        raise HTTPException(status_code=404, detail="GenJobs not found")
    return {"id": item_id, "deleted": True}
