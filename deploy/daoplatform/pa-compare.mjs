// Source and isolated restore must belong to one approved, frozen generation.
// Only SQL aggregates and digests reach this process. Print counts and fixed labels only.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const tables = ('schema_migrations users login_attempts sessions feishu_tokens probe_events ' +
  'ref_counters objectives key_results checkins projects project_members stakeholders reviews ' +
  'goals tasks blocks activity operations import_sources cli_logins cli_login_attempts cli_tokens ' +
  'calendar_connections block_events').split(' ')
const versions = ['001_init.sql','002_core.sql','003_tasks_recent.sql','004_calendar_sync.sql','005_apps.sql']
const hash = value => createHash('sha256').update(value).digest('hex')
const sqlHash = expr => `encode(sha256(convert_to((${expr})::text,'UTF8')),'hex')`
const check = ok => { if (!ok) throw Error('invalid configuration or incomplete result') }
function orgs(raw) {
  const names = raw?.split(',').map(x => x.trim())
  check(names?.length && names.length <= 100 && new Set(names).size === names.length &&
    names.every(s => /^[a-z][a-z0-9_-]{0,127}$/.test(s)))
  return names.map(hash).sort()
}
const enabled = (col, set) => `${sqlHash(col)} IN (${set.map(x => `'${x}'`).join(',')})`
const fingerprint = query => `(SELECT json_build_object('count',count(*),'digest',
  ${sqlHash("coalesce(string_agg(h, '' ORDER BY h COLLATE \"C\"),'')")})
  FROM (SELECT ${sqlHash('to_jsonb(r)')} AS h FROM (${query}) AS r) AS hashes)`
const count = (from, where = 'true') => `(SELECT count(*) FROM ${from} WHERE ${where})`
const appTables = tables.map(t => `'${t}'`).join(',')
const paRelations = "pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace"
const publicTables = "n.nspname='public' AND c.relkind IN ('r','p')"
// pg_dump of a database alone does not reproduce cluster roles or database settings.
// Resolve object IDs to stable names, and never select password verifier columns.
const database = "FROM pg_database WHERE datname=current_database()"
const relatedRoles = `SELECT datdba ${database} UNION SELECT 'ospa_app'::regrole::oid
  UNION SELECT member FROM pg_auth_members WHERE roleid='ospa_app'::regrole
  UNION SELECT relowner FROM pg_class WHERE relnamespace='public'::regnamespace`
const catalog = {
  database: `SELECT pg_get_userbyid(datdba) AS owner,pg_encoding_to_char(encoding) AS encoding,datlocprovider,
    datcollate,datctype,datlocale,daticurules,datcollversion,datconnlimit,datacl ${database}`,
  schemas: `SELECT nspname,pg_get_userbyid(nspowner) AS owner,nspacl FROM pg_namespace
    WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`,
  extensions: "SELECT extname,extversion,extnamespace::regnamespace::text AS schema,pg_get_userbyid(extowner) AS owner FROM pg_extension",
  roles: `SELECT rolname,rolcanlogin,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication,rolinherit,
    rolconnlimit,rolvaliduntil FROM pg_roles WHERE oid IN (${relatedRoles})`,
  role_settings: `SELECT setdatabase=0 AS global,pg_get_userbyid(setrole) AS role,setconfig FROM pg_db_role_setting
    WHERE setdatabase IN (SELECT oid ${database}) OR (setdatabase=0 AND setrole IN (${relatedRoles}))`,
  default_grants: `SELECT pg_get_userbyid(defaclrole) AS role,defaclnamespace::regnamespace::text AS schema,
    defaclobjtype,defaclacl FROM pg_default_acl`,
  columns: `SELECT table_name,column_name,ordinal_position,data_type,udt_schema,udt_name,is_nullable,column_default,
    is_generated,generation_expression,is_identity,identity_generation,collation_name,character_maximum_length,
    numeric_precision,numeric_scale,datetime_precision FROM information_schema.columns WHERE table_schema='public'`,
  indexes: "SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public'",
  constraints: "SELECT conrelid::regclass::text AS tbl,conname,pg_get_constraintdef(oid) AS def,convalidated FROM pg_constraint WHERE connamespace='public'::regnamespace",
  triggers: `SELECT pg_get_triggerdef(t.oid) AS definition,t.tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal`,
  routines: `SELECT pg_get_functiondef(oid) AS definition,pg_get_userbyid(proowner) AS owner,proacl
    FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind <> 'a'`,
  rls: "SELECT tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public'",
  grants: "SELECT relname,relkind,relpersistence,relreplident,reloptions,relrowsecurity,relforcerowsecurity,pg_get_userbyid(relowner) AS owner,relacl FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','S')",
  column_grants: "SELECT c.relname,a.attname,a.attacl FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='public'::regnamespace AND a.attacl IS NOT NULL",
  memberships: `SELECT pg_get_userbyid(roleid) AS role,pg_get_userbyid(member) AS member,pg_get_userbyid(grantor) AS grantor,
    admin_option,inherit_option,set_option FROM pg_auth_members WHERE roleid='ospa_app'::regrole OR member IN (${relatedRoles})`,
  sequence_definition: `SELECT seqtypid::regtype::text AS type,seqstart,seqincrement,seqmin,seqmax,seqcache,seqcycle,
    pg_get_serial_sequence('public.probe_events','id') AS owned_sequence
    FROM pg_sequence WHERE seqrelid='public.probe_events_id_seq'::regclass`,
  sequence: 'SELECT last_value,is_called FROM public.probe_events_id_seq',
}
const readOnly = `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '8s';
SET LOCAL lock_timeout = '500ms';
SET LOCAL idle_in_transaction_session_timeout = '15s';
SET LOCAL search_path = pg_catalog,public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
SET LOCAL bytea_output = 'hex';
SET LOCAL extra_float_digits = 3;`
const asObject = fields => `json_build_object(${Object.entries(fields).map(([name,expr]) => `'${name}', ${expr}`).join(',\n')})`
const envelope = fields => `${readOnly}\nSELECT ${asObject(fields)} AS result;\nROLLBACK;`
const orgKey = hashList => hash(hashList.join(','))
function pairData(db, orgHash) {
  const isPa = db === 'pa'
  const query = isPa
    ? `SELECT ${sqlHash('t.id')} AS k, ${sqlHash("coalesce(u.union_id,'')")} AS a,
          t.status AS state,t.version::text AS v,
          (t.deleted_at IS NULL AND u.active AND u.app_access IS NULL AND coalesce(u.union_id,'') <> '') AS active
        FROM public.tasks t JOIN public.users u ON (u.org,u.id)=(t.org,t.assignee_id)
        WHERE ${sqlHash('t.org')}='${orgHash}'`
    : `SELECT ${sqlHash("t.external_refs->>'osbornPa'")} AS k,${sqlHash("coalesce(i.external_union_id,'')")} AS a,
          t.status AS state,t.external_refs->>'osbornPaSeen' AS v,
          (t.deleted_at IS NULL AND u.status='active' AND u.kind='member' AND coalesce(i.external_union_id,'') <> '') AS active
        FROM public.tasks t JOIN public.orgs o ON o.id=t.org_id
        LEFT JOIN public.users u ON (u.org_id,u.id)=(t.org_id,t.assignee_id)
        LEFT JOIN public.channel_identities i ON (i.org_id,i.user_id)=(t.org_id,t.assignee_id) AND i.channel='feishu'
        WHERE o.status='active' AND ${sqlHash('o.slug')}='${orgHash}' AND t.external_refs->>'osbornPa' IS NOT NULL`
  return `(SELECT coalesce(json_agg(x),'[]'::json) FROM (${query}) x)`
}
export function paQuery(rawOrgs, epoch, bridge) {
  const groups = orgs(rawOrgs)
  check(Number.isSafeInteger(epoch) && epoch > 0)
  const stamp = `to_timestamp(${epoch})`
  const cfg = enabled('u.org', groups)
  const c = 'public.calendar_connections c JOIN public.users u ON (u.org,u.id)=(c.org,c.user_id)'
  const b = 'public.blocks b LEFT JOIN public.block_events e ON (e.org,e.block_id)=(b.org,b.id)'
  const key = bridge ? orgs(bridge) : null
  if (key) check(key.length === 1 && groups.includes(key[0]))
  const checks = {
    transaction_not_read_only: "(current_setting('transaction_read_only') <> 'on')::int",
    unexpected_or_missing_tables: `(${count(paRelations,publicTables+" AND c.relname NOT IN ("+appTables+")")} + ${tables.length} -
      ${count(paRelations,publicTables+" AND c.relname IN ("+appTables+")")})`,
    uncovered_relations: count(paRelations,`n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND ((n.nspname <> 'public' AND c.relkind IN ('r','p')) OR c.relkind IN ('f','m','v')
        OR (c.relkind='S' AND c.oid <> 'public.probe_events_id_seq'::regclass))`),
    uncovered_large_objects: count('pg_largeobject_metadata'),
    prepared_transactions: count('pg_prepared_xacts', 'database=current_database()'),
    filtered_tables: count(paRelations,publicTables+" AND row_security_active(c.oid)"),
    incorrect_rls_flags: count(paRelations,publicTables+" AND c.relname <> 'schema_migrations' AND NOT (c.relrowsecurity AND c.relforcerowsecurity)"),
    incorrect_policy_count: `abs(24-${count('pg_policies',"schemaname='public' AND policyname='company'")})`,
    incorrect_bootstrap_count: `abs(9-${count('pg_policies',"schemaname='public' AND policyname='bootstrap'")})`,
    unsafe_or_missing_app_role: `1-${count('pg_roles',"rolname='ospa_app' AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)")}`,
    invalid_indexes: count('pg_index i JOIN pg_class c ON c.oid=i.indrelid',"c.relnamespace='public'::regnamespace AND NOT (indisvalid AND indisready)"),
    unvalidated_constraints: count('pg_constraint',"connamespace='public'::regnamespace AND NOT convalidated"),
    migrations_differ: `(SELECT (array_agg(filename ORDER BY filename) IS DISTINCT FROM ARRAY[${versions.map(v=>`'${v}'`).join(',')}])::int FROM public.schema_migrations)`,
    missing_enabled_managers: `${groups.length}-(SELECT count(DISTINCT u.org) FROM public.users u WHERE ${cfg} AND u.active AND u.role='manager' AND u.app_access IS NULL)`,
    task_owner_missing: count('public.tasks t LEFT JOIN public.users u ON (t.org,t.assignee_id)=(u.org,u.id)','u.id IS NULL'),
    task_goal_missing: count('public.tasks t LEFT JOIN public.goals g ON (t.org,t.goal_id)=(g.org,g.id)','t.goal_id IS NOT NULL AND g.id IS NULL'),
    mismatched_event_owner: count('public.block_events e LEFT JOIN public.blocks b ON (e.org,e.user_id,e.block_id)=(b.org,b.owner_id,b.id)','b.id IS NULL'),
    duplicate_member_bindings: count('(SELECT org,union_id FROM public.users WHERE active AND app_access IS NULL AND union_id IS NOT NULL GROUP BY org,union_id HAVING count(*) > 1) a'),
  }
  const summary = {
    pg_version: "current_setting('server_version_num')::int",
    stored_orgs: '(SELECT count(DISTINCT org) FROM public.users)',
    configured_orgs: groups.length,
    enabled_members: count('public.users u',`${cfg} AND u.active AND u.app_access IS NULL`),
    other_members: count('public.users u',`NOT (${cfg}) AND u.app_access IS NULL`),
    enabled_writing_apps: count('public.users u',`${cfg} AND u.active AND u.app_access='write'`),
    tasks_live: count('public.tasks','deleted_at IS NULL'),
    tasks_unlinked_to_goals: count('public.tasks','goal_id IS NULL AND deleted_at IS NULL'),
    goals_live: count('public.goals','deleted_at IS NULL'),
    blocks_live: count('public.blocks','deleted_at IS NULL'),
    enabled_calendars: count(c,cfg),
    disabled_org_calendars: count(c,`NOT (${cfg})`),
    enabled_calendar_errors: count(c,`${cfg} AND c.failures>0`),
    enabled_primary_errors: count(c,`${cfg} AND c.failures>0 AND c.last_error='primary'`),
    enabled_primary_grant_missing: count('public.feishu_tokens u',
      `${cfg} AND NOT (u.scopes && ARRAY['calendar:calendar:read','calendar:calendar:readonly']::text[])`),
    enabled_calendar_expired: count(c,`${cfg} AND c.status='expired'`),
    calendar_grant_mismatch: count('public.calendar_connections c FULL JOIN public.feishu_tokens t USING (org,user_id)',
      "c.user_id IS NULL OR t.user_id IS NULL OR c.can_write IS DISTINCT FROM ('calendar:calendar'=ANY(t.scopes))"),
    enabled_requests: count(c,`${cfg} AND c.requested_at IS NOT NULL`),
    enabled_calendar_never_synced: count(c,`${cfg} AND c.last_sync_at IS NULL`),
    enabled_subscriptions_attempted: count(c,`${cfg} AND c.subscribed_at IS NOT NULL`),
    live_pending_without_link: count(b,"b.sync='pending' AND b.deleted_at IS NULL AND e.key IS NULL"),
    pending_including_tombstones: count('public.blocks',"sync='pending'"),
    failed_including_tombstones: count('public.blocks',"sync='failed'"),
    reserved_without_remote_id: count('public.block_events','remote_id IS NULL'),
    live_imported: count('public.blocks',"source='feishu' AND deleted_at IS NULL"),
    enabled_no_refresh: count('public.feishu_tokens u',`${cfg} AND u.refresh_token_enc IS NULL`),
    expired_refresh_all: count('public.feishu_tokens',`refresh_expires_at <= ${stamp}`),
    expired_refresh_enabled: count('public.feishu_tokens u',`${cfg} AND u.refresh_expires_at <= ${stamp}`),
    enabled_access_expired: count('public.feishu_tokens u',`${cfg} AND u.access_expires_at <= ${stamp}`),
    active_web_sessions: count('public.sessions',`expires_at > ${stamp}`),
    active_cli_tokens: count('public.cli_tokens',`expires_at > ${stamp} AND revoked_at IS NULL`),
    operations_unfinished: count('public.operations','status IS NULL'),
    operations_in_replay_window: count('public.operations',`created_at > ${stamp} - interval '7 days'`),
  }
  const fingerprints = Object.fromEntries([...tables.map(t=>[t,fingerprint(`SELECT * FROM public.${t}`)]),
    ...Object.entries(catalog).map(([name,query])=>[name,fingerprint(query)])])
  // A logical restore must be on an independently initialized cluster. Different
  // service aliases alone do not ensure this. Do not print either identifier.
  const cluster = `(SELECT ${sqlHash('system_identifier')} FROM pg_control_system())`
  return envelope({cluster,checks:asObject(checks),summary:asObject(summary),sets:asObject(fingerprints),
    ...(key ? {links:pairData('pa',key[0])} : {})})
}
// The CRM worker persists intent *before* POST. An unknown create can therefore
// exist without an osbornPa link, even after the task was edited or deleted.
const deliveryChecks = {
  pending_creates: "t.external_refs->>'osbornPaCreate' IS NOT NULL",
  pending_refreshes: "t.external_refs->>'osbornPaRefresh' IS NOT NULL",
  stale_or_suspended: "t.external_refs->>'osbornPa' IS NOT NULL AND t.external_refs->>'osbornPaPushed' IS DISTINCT FROM t.version::text",
  orphaned_receipts: `t.external_refs->>'osbornPa' IS NULL AND (t.external_refs->>'osbornPaSeen' IS NOT NULL
    OR t.external_refs->>'osbornPaPushed' IS NOT NULL OR t.external_refs->>'osbornPaRefresh' IS NOT NULL)`,
}
export function crmQuery(raw) {
  const groups = orgs(raw)
  check(groups.length === 1)
  const counts=Object.fromEntries(Object.entries(deliveryChecks).map(([key,where])=>[key,`count(*) FILTER (WHERE ${where})`]))
  const delivery=`(SELECT ${asObject(counts)} FROM public.tasks t JOIN public.orgs o ON o.id=t.org_id
    WHERE ${sqlHash('o.slug')}='${groups[0]}')`
  return envelope({links:pairData('crm',groups[0]),delivery,
    filtered:count(paRelations,publicTables+" AND c.relname IN ('orgs','users','tasks','channel_identities') AND row_security_active(c.oid)")})
}

function read(service, sql) {
  check(typeof service === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(service))
  const env = {PATH:process.env.PATH,HOME:process.env.HOME,PGSERVICE:service,PGCONNECT_TIMEOUT:'5',
    PGOPTIONS:'-c default_transaction_read_only=on',PGAPPNAME:'pa-equivalence'}
  if (process.env.PGSERVICEFILE) env.PGSERVICEFILE = process.env.PGSERVICEFILE
  const reply = spawnSync('psql',['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-f','-'],
    {input:sql,encoding:'utf8',timeout:25000,maxBuffer:2_000_000,env})
  check(reply.status === 0 && !reply.error)
  return JSON.parse(reply.stdout)
}
export function compare(source, target, sourceOrgs, restoredOrgs, crm) {
  const differences = [], attention = []
  for (const snapshot of [source,target]) {
    check(/^[0-9a-f]{64}$/.test(snapshot.cluster))
    for (const key of [...tables,...Object.keys(catalog)]) check(snapshot.sets?.[key])
  }
  if (source.cluster === target.cluster) differences.push('same_cluster')
  if (orgKey(orgs(sourceOrgs)) !== orgKey(orgs(restoredOrgs))) differences.push('enabled_orgs')
  for (const group of ['checks','summary','sets']) {
    check(source[group] && target[group] && Object.keys(source[group]).length > 0)
    check(Object.keys(source[group]).length === Object.keys(target[group]).length)
    for (const [key,a] of Object.entries(source[group])) {
      const b = target[group][key]
      check(/^[a-z_]+$/.test(key))
      if (group === 'sets') {
        for (const entry of [a,b]) check(Number.isSafeInteger(entry?.count) && /^[0-9a-f]{64}$/.test(entry?.digest))
        if (a.count !== b.count || a.digest !== b.digest) differences.push('content.'+key)
      } else {
        check(Number.isSafeInteger(a) && Number.isSafeInteger(b))
        if (a !== b || (group === 'checks' && a !== 0)) differences.push(group+'.'+key)
      }
    }
  }
  if (source.summary.pg_version !== 170012) attention.push('version_differs_from_recorded_production')
  if (source.summary.stored_orgs !== 2 || source.summary.configured_orgs !== 1) attention.push('review_organization_scope')
  for (const k of ['enabled_calendar_errors','enabled_calendar_expired','enabled_calendar_never_synced','calendar_grant_mismatch',
    'enabled_primary_grant_missing',
    'enabled_requests','pending_including_tombstones','failed_including_tombstones','reserved_without_remote_id',
    'enabled_no_refresh','expired_refresh_enabled','operations_unfinished']) {
    if (source.summary[k] || target.summary[k]) attention.push(k)
  }
  const report={differences,attention,source:source.summary,restored:target.summary,
    tableCounts:Object.fromEntries(tables.map(k=>[k,[source.sets[k].count,target.sets[k].count]]))}
  if (crm) {
    check(crm.filtered === 0 && Array.isArray(crm.links) && Array.isArray(target.links))
    const keys = new Set(crm.links.map(t=>t.k))
    const matches = crm.links.filter(c => target.links.some(p => p.active && c.active && p.k===c.k &&
      c.a===p.a && c.v===p.v && c.state===(['doing','todo'].includes(p.state)?'open':p.state)))
    report.crm={references:crm.links.length,distinct:keys.size,liveEquivalent:matches.length}
    for (const name of Object.keys(deliveryChecks)) {
      const value=crm.delivery?.[name]
      check(Number.isSafeInteger(value) && value >= 0)
      report.crm[name]=value
      if (value) attention.push('crm_'+name)
    }
    if (!keys.size || keys.size!==crm.links.length || matches.length!==crm.links.length) attention.push('crm_reconciliation')
  } else attention.push('crm_not_checked')
  report.verdict = differences.length ? 'MISMATCH_OR_INVALID' : attention.length ? 'EQUAL_REVIEW_REQUIRED' : 'DATA_EQUAL_ONLY'
  return report
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    check(process.argv.length === 3 && process.argv[2] === '--compare')
    const {PA_SOURCE_SERVICE:s,PA_RESTORE_SERVICE:t,PA_SOURCE_ORGS:a,PA_RESTORE_ORGS:b,
      PA_CRM_SERVICE:c, PA_BRIDGE_ORG:p, CRM_BRIDGE_ORG:q}=process.env
    check(s && t && s!==t && (!c && !p && !q || c && c!==s && c!==t && p && q))
    const now=Math.floor(Date.now()/1000)
    const left=paQuery(a,now,p),right=paQuery(b,now,p),bridge=c ? crmQuery(q):null
    const result=compare(read(s,left),read(t,right),a,b,bridge ? read(c,bridge):null)
    console.log(JSON.stringify(result,null,2))
    process.exitCode=result.differences.length ? 2 : result.attention.length ? 3 : 0
  } catch {
    console.error('Check unavailable. Verify --compare, approved service names, organization settings, schema, visibility and timeouts. No raw diagnostics emitted.')
    process.exitCode=1
  }
}
