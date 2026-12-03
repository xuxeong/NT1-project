"""SQLAlchemy engine and session management (supports PostgreSQL and SQLite fallback)."""
import os
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker

from app.config import DATABASE_URL

Base = declarative_base()


def _normalize_db_url(db_url: str) -> str:
    """SQLAlchemy 2.1+에서 기본 postgresql:// 드라이버가 psycopg(v3)로 바뀐 환경에서도 psycopg2-binary로 안전 연결합니다."""
    if db_url.startswith("postgresql://"):
        return "postgresql+psycopg2://" + db_url[len("postgresql://"):]
    return db_url


def _build_engine(db_url: str):
    normalized = _normalize_db_url(db_url)
    connect_args = {"check_same_thread": False} if normalized.startswith("sqlite") else {}
    return create_engine(normalized, connect_args=connect_args, pool_pre_ping=True)


engine = _build_engine(os.getenv("DATABASE_URL", DATABASE_URL))
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def init_db(target_engine=None) -> None:
    """Create all ORM tables if they do not exist."""
    from app.db import models  # noqa: F401
    bind_engine = target_engine or engine
    try:
        Base.metadata.create_all(bind=bind_engine)
        # create_all은 기존 테이블에 컬럼을 추가하지 않으므로 비파괴적 확장을 적용합니다.
        with bind_engine.begin() as connection:
            vehicle_columns = {column['name'] for column in inspect(connection).get_columns('vehicles')}
            if 'fault_reported_at_ms' not in vehicle_columns:
                if connection.dialect.name == 'postgresql':
                    connection.execute(text('ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS fault_reported_at_ms BIGINT'))
                else:
                    connection.execute(text('ALTER TABLE vehicles ADD COLUMN fault_reported_at_ms BIGINT'))
            columns = {column['name'] for column in inspect(connection).get_columns('vehicle_event_logs')}
            if 'task_id' not in columns:
                if connection.dialect.name == 'postgresql':
                    connection.execute(text('ALTER TABLE vehicle_event_logs ADD COLUMN IF NOT EXISTS task_id VARCHAR(64)'))
                else:
                    connection.execute(text('ALTER TABLE vehicle_event_logs ADD COLUMN task_id VARCHAR(64)'))
            for index in models.VehicleEventRecord.__table__.indexes:
                if any(column.name == 'task_id' for column in index.columns):
                    index.create(bind=connection, checkfirst=True)
            inspector = inspect(connection)
            table_names = set(inspector.get_table_names())
            if 'mission_logs' in table_names:
                mission_cols = {c['name'] for c in inspector.get_columns('mission_logs')}
                for col_name, col_type in (('notify_user_id', 'VARCHAR(64)'), ('dispatcher_user_id', 'VARCHAR(64)')):
                    if col_name not in mission_cols:
                        if connection.dialect.name == 'postgresql':
                            connection.execute(text(f'ALTER TABLE mission_logs ADD COLUMN IF NOT EXISTS {col_name} {col_type}'))
                        else:
                            connection.execute(text(f'ALTER TABLE mission_logs ADD COLUMN {col_name} {col_type}'))
            if 'manager_notifications' in table_names:
                notif_cols = {c['name'] for c in inspector.get_columns('manager_notifications')}
                for col_name, col_type in (
                    ('sender_user_id', 'VARCHAR(64)'),
                    ('sender_name', 'VARCHAR(100)'),
                    ('sender_phone', 'VARCHAR(40)'),
                ):
                    if col_name not in notif_cols:
                        if connection.dialect.name == 'postgresql':
                            connection.execute(text(f'ALTER TABLE manager_notifications ADD COLUMN IF NOT EXISTS {col_name} {col_type}'))
                        else:
                            connection.execute(text(f'ALTER TABLE manager_notifications ADD COLUMN {col_name} {col_type}'))
    except Exception as exc:
        print(f"[DB Warning] 데이터베이스 초기화 실패 (인메모리 모드로 계속 동작): {exc}")


def get_db():
    """FastAPI Dependency for DB Session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
