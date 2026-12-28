"""Require owner opt-in for additional external processing."""

import sqlalchemy as sa

from alembic import op

revision = "0003"
down_revision = "0002"
permissions = ("share_context", "share_frames", "external_embeddings")


def upgrade() -> None:
    for name in permissions:
        op.add_column(
            "settings", sa.Column(name, sa.Boolean(), nullable=False, server_default=sa.false())
        )


def downgrade() -> None:
    for name in reversed(permissions):
        op.drop_column("settings", name)
