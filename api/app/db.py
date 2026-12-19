from contextlib import contextmanager

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import DATABASE_URL

pool = ConnectionPool(DATABASE_URL, min_size=1, max_size=8, open=False, kwargs={"row_factory": dict_row})


@contextmanager
def cursor():
    with pool.connection() as conn, conn.cursor() as cur:
        yield cur


def rows(sql, params=()):
    with cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def one(sql, params=()):
    with cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchone()


def feature_collection(table_sql, where="TRUE", params=(), order="", limit=None):
    """Build a GeoJSON FeatureCollection in SQL. `table_sql` must expose a `geom` column."""
    lim = f"LIMIT {int(limit)}" if limit else ""
    sql = f"""
      SELECT json_build_object(
        'type','FeatureCollection',
        'features', coalesce(json_agg(json_build_object(
            'type','Feature',
            'geometry', ST_AsGeoJSON(t.geom, 6)::json,
            'properties', to_jsonb(t) - 'geom')), '[]'::json)) AS fc
      FROM (SELECT * FROM ({table_sql}) s WHERE {where} {order} {lim}) t"""
    return one(sql, params)["fc"]
