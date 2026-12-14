import os
from contextlib import contextmanager
from typing import Any, Optional

from dotenv import load_dotenv

load_dotenv(override=True)

DATABASE_URL = os.environ.get('DATABASE_URL', '').strip()

_pg_pool: Optional[Any] = None

if DATABASE_URL:
    try:
        from psycopg2 import pool as pg_pool

        _pg_pool = pg_pool.ThreadedConnectionPool(
            minconn=1,
            maxconn=5,
            dsn=DATABASE_URL,
            connect_timeout=10,
        )
    except Exception as exc:
        print(f'[EDOCASTI Flask] PostgreSQL pool init skipped ({exc}); using local JSON store.')
        _pg_pool = None
else:
    print('[EDOCASTI Flask] DATABASE_URL not configured — using local JSON store.')


def is_postgres_configured() -> bool:
    return bool(DATABASE_URL and _pg_pool is not None)


@contextmanager
def get_pg_connection():
    if _pg_pool is None:
        yield None
        return
    conn = _pg_pool.getconn()
    try:
        yield conn
    finally:
        _pg_pool.putconn(conn)


def test_postgres_connection() -> bool:
    if _pg_pool is None:
        return False
    try:
        with get_pg_connection() as conn:
            if conn is None:
                return False
            with conn.cursor() as cur:
                cur.execute('SELECT 1 AS connected')
                row = cur.fetchone()
                return bool(row and row[0] == 1)
    except Exception:
        return False
