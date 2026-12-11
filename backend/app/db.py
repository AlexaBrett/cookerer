from __future__ import annotations

from collections.abc import Generator
from pathlib import Path

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import settings


class Base(DeclarativeBase):
    pass


def _build_sqlite_url(db_path: str, create_parent: bool = False) -> str:
    if db_path == ":memory:":
        return "sqlite:///:memory:"
    path = Path(db_path)
    if create_parent:
        path.parent.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{path.resolve()}"


def make_engine(db_path: str | None = None, *, create_parent: bool = False):
    target_path = db_path if db_path is not None else settings.database_path
    url = _build_sqlite_url(target_path, create_parent=create_parent)
    kwargs: dict = {"connect_args": {"check_same_thread": False}}
    if url == "sqlite:///:memory:":
        kwargs["poolclass"] = StaticPool

    eng = create_engine(url, **kwargs)

    @event.listens_for(eng, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON;")
        cursor.close()

    return eng


engine = make_engine(create_parent=False)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def init_db(target_engine=None) -> None:
    import app.models  # noqa: F401

    eng = target_engine or engine
    db_file = eng.url.database
    if db_file and db_file != ":memory:":
        Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    Base.metadata.create_all(bind=eng)

    with eng.begin() as conn:
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(recipes)")).fetchall()}
        if "image_path" not in cols:
            conn.execute(text("ALTER TABLE recipes ADD COLUMN image_path VARCHAR(255)"))
        if db_file and db_file != ":memory:":
            conn.execute(text("PRAGMA journal_mode=WAL;"))


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
