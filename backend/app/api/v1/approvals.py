from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.tasks import owned
from app.core.auth import DB, Owner
from app.core.db import utcnow
from app.models import Approval, Audit
from app.schemas.task import ApprovalView
from app.services.events import emit

router = APIRouter(prefix="/approvals", tags=["approvals"])


async def decide(db: AsyncSession, user_id: str, approval_id: str, decision: str) -> ApprovalView:
    predicate = (Approval.id == approval_id, Approval.user_id == user_id)
    task_id = await db.scalar(select(Approval.task_id).where(*predicate))
    if not task_id:
        raise HTTPException(404, "Approval not found")
    task = await owned(db, user_id, task_id, True)
    row = await db.scalar(
        select(Approval).where(*predicate, Approval.task_id == task_id).with_for_update()
    )
    if task.status != "WAITING_FOR_APPROVAL" or not row or row.status != "PENDING":
        raise HTTPException(409, "Approval no longer pending")
    row.status = "EXPIRED" if row.expires_at <= utcnow() else decision
    await emit(db, task, "approval.resolved", {"approval_id": row.id, "decision": row.status})
    db.add(Audit(user_id=user_id, operation=f"approval.{row.status.lower()}", resource_id=row.id))
    await db.commit()
    if row.status == "EXPIRED":
        raise HTTPException(409, "Approval expired")
    return ApprovalView.model_validate(row)


@router.post("/{approval_id}/approve")
async def approve(approval_id: str, user: Owner, db: DB) -> ApprovalView:
    return await decide(db, user.id, approval_id, "APPROVED")


@router.post("/{approval_id}/deny")
async def deny(approval_id: str, user: Owner, db: DB) -> ApprovalView:
    return await decide(db, user.id, approval_id, "DENIED")
