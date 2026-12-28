"""All task state changes must be made while holding the database task row lock."""

from app.models import Task

TERMINAL = frozenset({"CANCELLED", "COMPLETED", "FAILED", "TIMED_OUT"})
LEGAL = {
    "CREATED": {"QUEUED"},
    "QUEUED": {"PLANNING", "CANCELLED"},
    "PLANNING": {"RUNNING", "CANCEL_REQUESTED"},
    "RUNNING": {
        "PLANNING",
        "WAITING_FOR_APPROVAL",
        "WAITING_FOR_USER",
        "PAUSE_REQUESTED",
        "CANCEL_REQUESTED",
        "COMPLETED",
    },
    "WAITING_FOR_APPROVAL": {"RUNNING", "CANCEL_REQUESTED"},
    "WAITING_FOR_USER": {"RUNNING", "CANCEL_REQUESTED"},
    "PAUSE_REQUESTED": {"PAUSED", "CANCEL_REQUESTED"},
    "PAUSED": {"RUNNING", "CANCEL_REQUESTED"},
    "CANCEL_REQUESTED": {"CANCELLED"},
}


class InvalidTransition(ValueError):
    """A stale or unsupported control command."""


def transition(task: Task, status: str) -> None:
    if task.status not in LEGAL or status not in LEGAL[task.status] | {"FAILED", "TIMED_OUT"}:
        raise InvalidTransition(f"Cannot move from {task.status} to {status}")
    task.status = status
