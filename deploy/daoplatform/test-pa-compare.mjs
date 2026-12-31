// In-memory synthetic fixtures only. No database connection strings, service names or filesystem databases.
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {paQuery,crmQuery,compare} from './pa-compare.mjs'
const root=resolve(process.argv[2] || process.cwd())
const {PGlite}=createRequire(resolve(root,'package.json'))('@electric-sql/pglite')
const db=new PGlite()
const ts=1800000000
const query=paQuery('enabled',ts,'enabled')
const result=async (engine,sql) => (await engine.exec(sql)).find(s=>s.rows.length)?.rows[0].result
let stage='schema'
try {
  await db.exec('CREATE TABLE schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
  for(const filename of ['001_init.sql','002_core.sql','003_tasks_recent.sql','004_calendar_sync.sql','005_apps.sql']) {
    await db.exec(readFileSync(resolve(root,'apps/server/migrations',filename),'utf8'))
    await db.query('INSERT INTO schema_migrations(filename) VALUES ($1)',[filename])
  }
  stage='fixtures'
  await db.exec(`
    INSERT INTO users(org,open_id,union_id,name,role,last_login_at)
    VALUES ('enabled','fixture-person','fixture-link','fixture-name','manager',now()),
           ('disabled','fixture-hidden','fixture-alt','fixture-name','manager',now());
    INSERT INTO goals(org,ref,owner_id,title) SELECT org,'G-1',id,'fixture-title' FROM users;
    INSERT INTO tasks(org,ref,creator_id,assignee_id,title,goal_id)
      SELECT org,'T-1',owner_id,owner_id,'fixture-title',id FROM goals WHERE org='enabled';
    INSERT INTO calendar_connections(org,user_id,can_write,failures,last_error)
      SELECT org,id,true,1,'primary' FROM users WHERE org='enabled';
    INSERT INTO blocks(org,owner_id,start_at,end_at,sync) SELECT org,id,now(),now()+interval '1 hour','pending' FROM users WHERE org='enabled';
    INSERT INTO feishu_tokens(org,user_id,access_token_enc,scopes,access_expires_at,refresh_expires_at,updated_at)
      SELECT org,id,''::bytea,ARRAY[]::text[],to_timestamp(10),to_timestamp(20),to_timestamp(1) FROM users;
    INSERT INTO operations(org,user_id,key,request_hash,status,body,created_at)
      SELECT org,id,'fixture-replay','x'::bytea,201,'{}'::jsonb,to_timestamp(1800000000) FROM users WHERE org='enabled';`)
  stage='comparison'
  const a=await result(db,query)
  // PGlite runs the two reads in one process. Exercise the alias guard before
  // simulating a separate cluster solely for the remaining fixture checks.
  assert.deepEqual(compare(a,await result(db,query),'enabled','enabled').differences,['same_cluster'])
  const restored=async () => ({...await result(db,query),cluster:'0'.repeat(64)})
  const b=await restored()
  const report=compare(a,b,'enabled','enabled')
  assert.equal(report.differences.length,0)
  assert.equal(report.source.calendar_grant_mismatch,2)
  assert.ok(report.attention.includes('calendar_grant_mismatch'))
  assert.equal(report.source.stored_orgs,2)
  assert.equal(report.source.configured_orgs,1)
  assert.equal(report.source.live_pending_without_link,1)
  assert.equal(report.source.enabled_primary_errors,1)
  assert.equal(report.source.enabled_primary_grant_missing,1)
  assert.ok(report.attention.includes("enabled_primary_grant_missing"))
  assert.equal(report.source.operations_in_replay_window,1)
  assert.equal(report.source.expired_refresh_enabled,1)
  assert.equal(report.source.expired_refresh_all,2)
  assert.equal(report.source.enabled_access_expired,1)
  assert.equal(Object.keys(report.tableCounts).length,25)
  assert.ok(!JSON.stringify(report).includes('fixture-'))
  assert.ok(!JSON.stringify(report).match(/[0-9a-f]{64}/))
  stage='CRM'
  const crm=new PGlite()
  try {
    const task=(await db.query('SELECT id FROM tasks')).rows[0].id
    await crm.exec(`CREATE TABLE orgs(id int,slug text,status text);
      CREATE TABLE users(org_id int,id int,status text,kind text);
      CREATE TABLE tasks(org_id int,assignee_id int,status text,deleted_at timestamptz,external_refs jsonb,version int DEFAULT 1);
      CREATE TABLE channel_identities(org_id int,user_id int,channel text,external_union_id text);
      INSERT INTO orgs VALUES (1,'bridge','active');
      INSERT INTO users VALUES (1,2,'active','member');
      INSERT INTO channel_identities VALUES(1,2,'feishu','fixture-link');`)
    await crm.query("INSERT INTO tasks VALUES (1,2,'open',NULL,$1::jsonb,1)",[JSON.stringify({osbornPa:task,osbornPaSeen:'1',osbornPaPushed:'1'})])
    const c=await result(crm,crmQuery('bridge'))
    const clean=compare(a,b,'enabled','enabled',c)
    assert.equal(clean.crm.liveEquivalent,1)
    assert.ok(!clean.attention.some(label=>label.startsWith('crm_')))
    assert.throws(()=>compare(a,b,'enabled','enabled',{...c,delivery:null}))
    c.links[0].v='2'
    assert.ok(compare(a,b,'enabled','enabled',c).attention.includes('crm_reconciliation'))
    await crm.exec(`
      UPDATE tasks SET version=2,external_refs=external_refs||'{"osbornPaRefresh":"required"}'::jsonb;
      INSERT INTO orgs VALUES (2,'other','active');
      INSERT INTO tasks VALUES
        (1,2,'cancelled',now(),'{"osbornPaCreate":"fixture-unknown-result"}',2),
        (1,2,'open',NULL,'{"osbornPaPushed":"1"}',1),
        (2,2,'open',NULL,'{"osbornPaCreate":"fixture-other-org"}',1);
    `)
    const pending=compare(a,b,'enabled','enabled',await result(crm,crmQuery('bridge')))
    assert.equal(pending.crm.liveEquivalent,1)
    for (const key of ['pending_creates','pending_refreshes','stale_or_suspended','orphaned_receipts']) {
      assert.equal(pending.crm[key],1)
      assert.ok(pending.attention.includes('crm_'+key))
    }
    assert.ok(!JSON.stringify(pending).match(/fixture-|[0-9a-f]{64}/))
  } finally {await crm.close()}
  stage='drift'
  await db.exec('UPDATE tasks SET goal_id=NULL')
  const different=compare(a,await restored(),'enabled','enabled')
  assert.ok(different.differences.includes('content.tasks'))
  assert.deepEqual(different.tableCounts.tasks,[1,1])
  assert.ok(compare(a,b,'enabled','disabled').differences.includes('enabled_orgs'))
  await db.exec('INSERT INTO block_events(org,block_id,user_id) SELECT org,id,owner_id FROM blocks')
  const reserved=compare(a,await restored(),'enabled','enabled')
  assert.equal(reserved.restored.live_pending_without_link,0)
  assert.equal(reserved.restored.reserved_without_remote_id,1)
  assert.ok(reserved.attention.includes('reserved_without_remote_id'))
  assert.ok(reserved.differences.includes('content.block_events'))
  assert.throws(()=>paQuery("bad'input",ts))
  const changed=structuredClone(b)
  changed.checks.filtered_tables=1
  assert.ok(compare(a,changed,'enabled','enabled').differences.includes('checks.filtered_tables'))
  delete changed.sets.database
  assert.throws(()=>compare(changed,changed,'enabled','enabled'))
  assert.throws(()=>compare(a,{...b,cluster:null},'enabled','enabled'))
  stage='metadata'
  await db.exec(`
    ALTER ROLE ospa_app NOINHERIT;
    ALTER ROLE ospa_app SET statement_timeout TO '5s';
    ALTER SEQUENCE probe_events_id_seq CACHE 2;
    REVOKE USAGE ON SCHEMA public FROM ospa_app;
    CREATE SCHEMA fixture;
    CREATE TABLE fixture.unexpected(id int);
    CREATE FUNCTION fixture_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER fixture_trigger BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION fixture_trigger();
  `)
  const drift=compare(a,await restored(),'enabled','enabled')
  for (const label of ['checks.uncovered_relations','content.roles','content.role_settings','content.schemas',
    'content.sequence_definition','content.routines','content.triggers']) assert.ok(drift.differences.includes(label),label)
  assert.ok(!JSON.stringify(drift).match(/fixture|[0-9a-f]{64}/))
  console.log('PASS: 25 tables, same-cluster rejection, role/schema/trigger/sequence drift, calendar grants, CRM bindings/version drift and pending deliveries, equal-count content drift, filtered result rejection, redacted output')
} catch (e) {
  console.error('Synthetic test failure',stage,e.code||e.name, String(e.message).slice(0,190))
  process.exitCode=1
} finally { await db.close() }
