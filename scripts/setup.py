"""Create local secrets once. Run from the repository root."""
import os
from pathlib import Path
from secrets import token_hex

db, redis = token_hex(24), token_hex(24)
values = {
    "POSTGRES_PASSWORD": token_hex(24),
    "APP_PASSWORD": db,
    "REDIS_PASSWORD": redis,
    "DATABASE_URL": f"postgresql+asyncpg://sitenav:{db}@127.0.0.1:5432/sitenav",
    "REDIS_URL": f"redis://:{redis}@127.0.0.1:6379/0",
}
os.umask(0o077)
if not Path(".env").exists():
    with Path(".env").open("x") as file:
        for line in Path(".env.example").read_text().splitlines():
            file.write(line + values.get(line.partition("=")[0], "") + "\n")
