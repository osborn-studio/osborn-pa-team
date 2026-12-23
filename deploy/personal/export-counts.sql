BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
-- Also set these here in case the pooler filters startup options.
SET LOCAL statement_timeout = 0;
SET LOCAL lock_timeout = 0;
SET LOCAL idle_in_transaction_session_timeout = 0;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;

-- Unknown schemas are application schemas. A denied platform schema covers its children.
WITH ns AS (
    SELECT oid, nspname, has_schema_privilege(oid, 'USAGE') AS usable,
           nspname IN ('extensions','graphql','graphql_public','pgbouncer','pgsodium',
                       'pgsodium_masks','realtime','_realtime','supabase_functions',
                       'supabase_migrations','vault','net','cron','pgmq','pgmq_public') AS platform
    FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
), denied AS (
    SELECT nspname, NULL::name AS relname, platform AS optional FROM ns WHERE NOT usable
    UNION ALL
    SELECT nspname, relname, platform OR (relkind IN ('r','p') AND
           (nspname,relname) IN (('auth','schema_migrations'),('storage','migrations')))
    FROM ns JOIN pg_class c ON c.relnamespace = ns.oid
    WHERE relkind IN ('r','p','m','v','f','S') AND (usable OR NOT platform)
      AND (NOT usable OR NOT CASE WHEN relkind = 'S' THEN has_sequence_privilege(c.oid,'SELECT')
                                  ELSE has_table_privilege(c.oid,'SELECT') END)
)
SELECT coalesce(json_agg(json_build_array(nspname, relname, optional)
                         ORDER BY nspname, relname), '[]') AS denied,
       coalesce(bool_and(optional), true) AS readable FROM denied
\gset
SELECT :'denied';
\if :readable
SELECT pg_export_snapshot();
SELECT coalesce(json_object_agg(extname, extversion ORDER BY extname), '{}'::json) FROM pg_extension;

-- Count each physical table once. Also report logical partition parents for the guard.
SELECT format('SELECT json_build_array(%L, %L, count(*)) FROM %s %I.%I',
              format('%I.%I', nspname, relname), relkind,
              CASE WHEN relkind = 'r' THEN 'ONLY' ELSE '' END, nspname, relname)
FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
WHERE relkind IN ('r','p') AND nspname !~ '^pg_' AND nspname <> 'information_schema'
  AND has_schema_privilege(relnamespace,'USAGE') AND has_table_privilege(pg_class.oid,'SELECT')
ORDER BY nspname, relname
\gexec
SELECT 'BUCKETS';
SELECT $q$SELECT json_build_object('bucket_id',bucket_id,'rows',count(*))
          FROM storage.objects GROUP BY bucket_id ORDER BY bucket_id$q$
WHERE to_regclass('storage.objects') IS NOT NULL
\gexec
SELECT 'DONE';
\endif
-- Leave this transaction open until pg_dump has finished.
