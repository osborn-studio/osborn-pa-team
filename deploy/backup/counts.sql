-- Run with psql -XqAt -v ON_ERROR_STOP=1 as the database superuser.
-- Count physical tables once, including partition leaves and empty tables.
SET row_security = off;
SELECT format('SELECT %L || count(*)::text FROM ONLY %I.%I',
              E'rows\t' || format('%I.%I', nspname, relname) || E'\t',
              nspname, relname)
FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
WHERE relkind = 'r' AND nspname !~ '^pg_' AND nspname <> 'information_schema'
ORDER BY format('%I.%I', nspname, relname) COLLATE "C"
\gexec
