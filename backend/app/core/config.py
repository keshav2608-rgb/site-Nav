from pathlib import Path

from dotenv import load_dotenv
from pydantic import AnyHttpUrl, PostgresDsn, RedisDsn
from pydantic_settings import BaseSettings

load_dotenv(Path(__file__).resolve().parents[3] / ".env")


class Config(BaseSettings):
    database_url: PostgresDsn
    redis_url: RedisDsn
    web_origin: AnyHttpUrl = "http://localhost:3000"
    cookie_secure: bool = False


config = Config()
