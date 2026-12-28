from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.models import Event, Task


async def emit(session: AsyncSession, task: Task, event_type: str, payload: dict) -> None:
    """Append on the task's transaction. Call only with a new or FOR UPDATE locked task."""
    if task.id is None:
        await session.flush()
    session.add(
        Event(task_id=task.id, sequence=task.next_sequence, type=event_type, payload=payload)
    )
    task.next_sequence += 1
    task.updated_at = utcnow()
