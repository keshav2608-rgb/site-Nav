from pathlib import Path

from dotenv import load_dotenv
from pydantic import AnyHttpUrl, PostgresDsn, RedisDsn
from pydantic_settings import BaseSettings

load_dotenv(Path(__file__).resolve().parents[3] / ".env")


class Config(BaseSettings):
    database_url: PostgresDsn
    redis_url: RedisDsn
    web_origin: AnyHttpUrl = AnyHttpUrl("http://localhost:3000")
    cookie_secure: bool = False
    smtp_host: str = ""
    smtp_port: int = 465
    smtp_from: str = ""
    smtp_username: str = ""
    smtp_password: str = ""
    max_active_tasks: int = 3

    @property
    def origin(self) -> str:
        return str(self.web_origin).rstrip("/")


config = Config()  # type: ignore[call-arg]  # Settings are read from the environment.
