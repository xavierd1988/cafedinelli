-- Portable schema template. Apply through an explicitly reviewed migration.
-- No remote data, credentials, arbitrary SQL or Lua is included.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='cafe_runtime') THEN
    CREATE ROLE cafe_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='cafe_runtime' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Existing cafe_runtime has unsafe privileges; review before applying';
  END IF;
END $$;
-- Supabase postgres is not a superuser: do not ALTER SUPERUSER/BYPASSRLS flags.
ALTER ROLE cafe_runtime NOINHERIT;
CREATE SCHEMA IF NOT EXISTS cafe;
REVOKE ALL ON SCHEMA cafe FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA cafe TO cafe_runtime;
CREATE TABLE IF NOT EXISTS cafe.entries (
  key text PRIMARY KEY,
  type text NOT NULL CHECK (type IN ('string','hash','list','zset')),
  value jsonb NOT NULL,
  expires_at timestamptz,
  CHECK (key LIKE 'cafe:%' OR key IN ('newsletter:latest','nicknames')),
  CHECK (type='string' OR (type IN ('hash','zset') AND jsonb_typeof(value)='object') OR (type='list' AND jsonb_typeof(value)='array'))
);
CREATE TABLE IF NOT EXISTS cafe.migration_stages (
 stage_id text PRIMARY KEY, snapshot_hash text NOT NULL, status text NOT NULL DEFAULT 'staging', updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE cafe.migration_stages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cafe.migration_stages FROM PUBLIC, anon, authenticated, cafe_runtime;
CREATE INDEX IF NOT EXISTS cafe_entries_expiry_idx ON cafe.entries (expires_at) WHERE expires_at IS NOT NULL;
ALTER TABLE cafe.entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cafe.entries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON cafe.entries TO cafe_runtime;
DROP POLICY IF EXISTS cafe_runtime_entries ON cafe.entries;
CREATE POLICY cafe_runtime_entries ON cafe.entries FOR ALL TO cafe_runtime USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION cafe.check_key(k text) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF k IS NULL OR length(k)>4096 OR NOT (k LIKE 'cafe:%' OR k IN ('newsletter:latest','nicknames')) THEN RAISE EXCEPTION 'Cafe key namespace required'; END IF;
END $$;
CREATE OR REPLACE FUNCTION cafe.lock_keys(ks jsonb) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE k text;
BEGIN
 IF jsonb_typeof(ks) IS DISTINCT FROM 'array' OR jsonb_array_length(ks)>2048 THEN RAISE EXCEPTION 'Invalid Cafe key array'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(ks) AS v WHERE jsonb_typeof(v) IS DISTINCT FROM 'string') THEN RAISE EXCEPTION 'Cafe keys must be strings'; END IF;
 FOR k IN SELECT key_name FROM (SELECT DISTINCT (v #>> '{}') COLLATE "C" AS key_name FROM jsonb_array_elements(ks) AS v) AS ordered_keys ORDER BY key_name COLLATE "C" LOOP
  PERFORM cafe.check_key(k);PERFORM pg_advisory_xact_lock(hashtextextended(k,731742));
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION cafe.read_entry(k text, required_type text DEFAULT NULL) RETURNS cafe.entries LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE row cafe.entries;
BEGIN
 PERFORM cafe.check_key(k);
 DELETE FROM cafe.entries WHERE key=k AND expires_at IS NOT NULL AND expires_at<=clock_timestamp();
 SELECT * INTO row FROM cafe.entries WHERE key=k;
 IF row.key IS NOT NULL AND required_type IS NOT NULL AND row.type<>required_type THEN RAISE EXCEPTION 'WRONGTYPE Operation against a key holding the wrong kind of value'; END IF;
 RETURN row;
END $$;
CREATE OR REPLACE FUNCTION cafe.safe_number(v jsonb, integral boolean DEFAULT false) RETURNS numeric LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE text_value text;n numeric;
BEGIN
 IF v IS NULL OR jsonb_typeof(v) NOT IN ('number','string') THEN RAISE EXCEPTION 'Invalid numeric argument'; END IF;
 text_value=v #>> '{}';
 IF text_value !~ '^-?[0-9]+([.][0-9]+)?$' THEN RAISE EXCEPTION 'Invalid numeric argument'; END IF;
 n=text_value::numeric;
 IF abs(n)>9007199254740991 OR (integral AND trunc(n)<>n) THEN RAISE EXCEPTION 'Number exceeds safe integer precision or is not integral'; END IF;
 RETURN n;
END $$;
CREATE OR REPLACE FUNCTION cafe.put(k text,t text,v jsonb,deadline timestamptz DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 INSERT INTO cafe.entries(key,type,value,expires_at) VALUES(k,t,v,deadline) ON CONFLICT(key) DO UPDATE SET type=excluded.type,value=excluded.value,expires_at=excluded.expires_at;
END $$;
CREATE OR REPLACE FUNCTION cafe.persist_key(k text) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE row cafe.entries;
BEGIN row=cafe.read_entry(k);IF row.key IS NOT NULL THEN UPDATE cafe.entries SET expires_at=NULL WHERE key=k;END IF;END $$;
CREATE OR REPLACE FUNCTION cafe.expire_at(k text,seconds numeric) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE row cafe.entries;deadline timestamptz;
BEGIN
 row=cafe.read_entry(k);IF row.key IS NULL THEN RETURN;END IF;deadline=to_timestamp(seconds::double precision);
 IF deadline<=clock_timestamp() THEN DELETE FROM cafe.entries WHERE key=k;ELSE UPDATE cafe.entries SET expires_at=deadline WHERE key=k;END IF;
END $$;
CREATE OR REPLACE FUNCTION cafe.list_slice(v jsonb,first_rank bigint,last_rank bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE n bigint=jsonb_array_length(v);first_index bigint;last_index bigint;result jsonb;
BEGIN
 first_index=greatest(0,CASE WHEN first_rank<0 THEN n+first_rank ELSE first_rank END);last_index=least(n-1,CASE WHEN last_rank<0 THEN n+last_rank ELSE last_rank END);
 SELECT coalesce(jsonb_agg(item ORDER BY pos),'[]'::jsonb) INTO result FROM jsonb_array_elements(v) WITH ORDINALITY AS a(item,pos) WHERE pos-1 BETWEEN first_index AND last_index;
 RETURN result;
END $$;

-- Opportunistic bounded cleanup. Nonblocking advisory locks avoid lock-order inversions.
CREATE OR REPLACE FUNCTION cafe.prune_expired(batch_size integer DEFAULT 100) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE k text;deleted integer=0;affected integer;cutoff timestamptz=clock_timestamp();
BEGIN
 IF batch_size IS NULL OR batch_size<1 OR batch_size>200 THEN RAISE EXCEPTION 'Prune batch must be between 1 and 200';END IF;
 FOR k IN SELECT e.key FROM cafe.entries AS e WHERE e.expires_at<=cutoff ORDER BY e.expires_at,e.key COLLATE "C" LIMIT batch_size LOOP
  IF pg_try_advisory_xact_lock(hashtextextended(k,731742)) THEN
   DELETE FROM cafe.entries AS e WHERE e.key=k AND e.expires_at<=clock_timestamp();GET DIAGNOSTICS affected=ROW_COUNT;deleted=deleted+affected;
  END IF;
 END LOOP;RETURN deleted;
END $$;

CREATE OR REPLACE FUNCTION cafe.prune_once() RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF current_setting('cafe.prune_done',true) IS DISTINCT FROM 'on' THEN
  PERFORM set_config('cafe.prune_done','on',true);PERFORM cafe.prune_expired(100);
 END IF;
END $$;

CREATE OR REPLACE FUNCTION cafe.redis_command(command text,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE c text=lower(command);a jsonb=args;n integer;k text;row cafe.entries;v jsonb;opts jsonb;deadline timestamptz;counted bigint=0;i integer;field text;number_value numeric;score numeric;member text;first_rank bigint;last_rank bigint;result jsonb='[]';
BEGIN
 IF jsonb_typeof(a) IS DISTINCT FROM 'array' OR jsonb_array_length(a)>2048 THEN RAISE EXCEPTION 'Command arguments must be an array';END IF;n=jsonb_array_length(a);
 IF c IS NULL OR c NOT IN ('get','set','del','mget','incr','hget','hgetall','hset','hdel','lpush','lrange','ltrim','zadd','zremrangebyscore','zrange') THEN RAISE EXCEPTION 'Unsupported Cafe command';END IF;
 IF c IN ('del','mget') THEN PERFORM cafe.lock_keys(a);ELSE IF n<1 OR jsonb_typeof(a->0) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Key required';END IF;PERFORM cafe.lock_keys(jsonb_build_array(a->0));END IF;
 IF c NOT IN ('get','mget','hget','hgetall','lrange','zrange') THEN PERFORM cafe.prune_once();END IF;
 IF c='mget' THEN
  FOR i IN 0..n-1 LOOP row=cafe.read_entry(a->>i);result=result||jsonb_build_array(CASE WHEN row.type='string' THEN row.value ELSE 'null'::jsonb END);END LOOP;RETURN result;
 ELSIF c='del' THEN
  FOR i IN 0..n-1 LOOP row=cafe.read_entry(a->>i);IF row.key IS NOT NULL THEN DELETE FROM cafe.entries WHERE key=row.key;counted=counted+1;END IF;END LOOP;RETURN to_jsonb(counted);
 END IF;
 k=a->>0;
 IF c='set' THEN
  IF n NOT BETWEEN 2 AND 3 THEN RAISE EXCEPTION 'SET requires key, value and optional options';END IF;opts=coalesce(a->2,'{}'::jsonb);
  IF jsonb_typeof(opts) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(opts) f WHERE f NOT IN ('ex','px','nx')) THEN RAISE EXCEPTION 'Invalid SET options';END IF;
  IF opts ? 'nx' AND jsonb_typeof(opts->'nx') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid NX flag';END IF;
  row=cafe.read_entry(k);IF opts->'nx'='true'::jsonb AND row.key IS NOT NULL THEN RETURN 'null'::jsonb;END IF;
  IF opts ? 'ex' THEN number_value=cafe.safe_number(opts->'ex',true);IF number_value<=0 THEN RAISE EXCEPTION 'SET EX must be positive';END IF;deadline=clock_timestamp()+number_value::double precision*interval '1 second';
  ELSIF opts ? 'px' THEN number_value=cafe.safe_number(opts->'px',true);IF number_value<=0 THEN RAISE EXCEPTION 'SET PX must be positive';END IF;deadline=clock_timestamp()+number_value::double precision*interval '1 millisecond';END IF;
  PERFORM cafe.put(k,'string',a->1,deadline);RETURN '"OK"'::jsonb;
 ELSIF c='get' THEN row=cafe.read_entry(k,'string');RETURN coalesce(row.value,'null'::jsonb);
 ELSIF c='incr' THEN
  row=cafe.read_entry(k,'string');number_value=CASE WHEN row.key IS NULL THEN 0 ELSE cafe.safe_number(row.value,true) END;number_value=number_value+1;
  IF abs(number_value)>9007199254740991 THEN RAISE EXCEPTION 'INCR exceeds safe integer precision';END IF;PERFORM cafe.put(k,'string',to_jsonb(number_value),row.expires_at);RETURN to_jsonb(number_value);
 ELSIF c IN ('hget','hgetall','hset','hdel') THEN
  row=cafe.read_entry(k,'hash');v=coalesce(row.value,'{}'::jsonb);
  IF c='hgetall' THEN RETURN CASE WHEN row.key IS NULL THEN 'null'::jsonb ELSE v END;
  ELSIF c='hget' THEN IF n<>2 THEN RAISE EXCEPTION 'HGET requires a field';END IF;RETURN coalesce(v->(a->>1),'null'::jsonb);
  ELSIF c='hset' THEN
   IF n<>2 OR jsonb_typeof(a->1) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'HSET requires a field object';END IF;
   SELECT count(*) INTO counted FROM jsonb_object_keys(a->1) f WHERE NOT (v ? f);PERFORM cafe.put(k,'hash',v||(a->1),row.expires_at);RETURN to_jsonb(counted);
  ELSE
   IF n<2 THEN RAISE EXCEPTION 'HDEL requires fields';END IF;
   FOR i IN 1..n-1 LOOP field=a->>i;IF v ? field THEN v=v-field;counted=counted+1;END IF;END LOOP;
   IF v='{}'::jsonb THEN DELETE FROM cafe.entries WHERE key=k;ELSE PERFORM cafe.put(k,'hash',v,row.expires_at);END IF;RETURN to_jsonb(counted);
  END IF;
 ELSIF c IN ('lpush','lrange','ltrim') THEN
  row=cafe.read_entry(k,'list');v=coalesce(row.value,'[]'::jsonb);
  IF c='lpush' THEN IF n<2 THEN RAISE EXCEPTION 'LPUSH requires values';END IF;FOR i IN 1..n-1 LOOP v=jsonb_build_array(a->i)||v;END LOOP;PERFORM cafe.put(k,'list',v,row.expires_at);RETURN to_jsonb(jsonb_array_length(v));END IF;
  IF n<>3 THEN RAISE EXCEPTION 'List range requires start and end';END IF;first_rank=cafe.safe_number(a->1,true)::bigint;last_rank=cafe.safe_number(a->2,true)::bigint;v=cafe.list_slice(v,first_rank,last_rank);
  IF c='lrange' THEN RETURN v;END IF;IF v='[]'::jsonb THEN DELETE FROM cafe.entries WHERE key=k;ELSE PERFORM cafe.put(k,'list',v,row.expires_at);END IF;RETURN '"OK"'::jsonb;
 ELSE
  row=cafe.read_entry(k,'zset');v=coalesce(row.value,'{}'::jsonb);
  IF c='zadd' THEN
   opts=a->1;IF n<>2 OR jsonb_typeof(opts) IS DISTINCT FROM 'object' OR jsonb_typeof(opts->'member') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'ZADD requires score and string member';END IF;
   score=cafe.safe_number(opts->'score');member=opts->>'member';counted=CASE WHEN v ? member THEN 0 ELSE 1 END;v=jsonb_set(v,ARRAY[member],to_jsonb(score),true);PERFORM cafe.put(k,'zset',v,row.expires_at);RETURN to_jsonb(counted);
  ELSIF c='zremrangebyscore' THEN
   IF n<>3 THEN RAISE EXCEPTION 'Score range requires min and max';END IF;number_value=cafe.safe_number(a->1);score=cafe.safe_number(a->2);
   FOR field IN SELECT key FROM jsonb_each(v) WHERE (value #>> '{}')::numeric BETWEEN number_value AND score LOOP v=v-field;counted=counted+1;END LOOP;
   IF v='{}'::jsonb THEN DELETE FROM cafe.entries WHERE key=k;ELSE PERFORM cafe.put(k,'zset',v,row.expires_at);END IF;RETURN to_jsonb(counted);
  END IF;
  IF n NOT BETWEEN 3 AND 4 THEN RAISE EXCEPTION 'ZRANGE requires ranks and optional withScores';END IF;first_rank=cafe.safe_number(a->1,true)::bigint;last_rank=cafe.safe_number(a->2,true)::bigint;opts=coalesce(a->3,'{}'::jsonb);
  IF jsonb_typeof(opts) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(opts) f WHERE f<>'withScores') OR (opts ? 'withScores' AND jsonb_typeof(opts->'withScores') IS DISTINCT FROM 'boolean') THEN RAISE EXCEPTION 'Invalid ZRANGE options';END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('member',key,'score',value) ORDER BY (value #>> '{}')::numeric,key COLLATE "C"),'[]'::jsonb) INTO v FROM jsonb_each(v);v=cafe.list_slice(v,first_rank,last_rank);
  FOR opts IN SELECT value FROM jsonb_array_elements(v) LOOP result=result||jsonb_build_array(opts->'member');IF (a->3)->'withScores'='true'::jsonb THEN result=result||jsonb_build_array(opts->'score');END IF;END LOOP;RETURN result;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION cafe.payload(v jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN IF jsonb_typeof(v)='string' THEN RETURN (v #>> '{}')::jsonb;END IF;IF v IS NULL THEN RAISE EXCEPTION 'Script payload missing';END IF;RETURN v;END $$;
CREATE OR REPLACE FUNCTION cafe.redis_script(operation text,keys jsonb,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ks jsonb=keys;a jsonb=args;op text=operation;kn integer;an integer;row cafe.entries;record_value jsonb;trial jsonb;summary jsonb;mode text;ttl jsonb;areas integer;deadlines jsonb;i integer;slot_count integer;thread jsonb;operation_at numeric;ttl_ms numeric;expected_id text;mutation text;turn jsonb;
BEGIN
 IF op IS NULL OR op NOT IN ('trends_start','trends_activate','unlock','trends_claim','trends_finish','thread_mutate') OR jsonb_typeof(a) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Unsupported Cafe script or invalid arguments';END IF;PERFORM cafe.lock_keys(ks);kn=jsonb_array_length(ks);an=jsonb_array_length(a);PERFORM cafe.prune_once();
 IF op='thread_mutate' THEN
  IF kn<>1 OR an<>7 OR (ks->>0) NOT IN ('cafe:mike:thread','cafe:eye:thread') THEN RAISE EXCEPTION 'Invalid thread arity or key';END IF;
  mutation=a->>0;operation_at=cafe.safe_number(a->1,true);ttl_ms=cafe.safe_number(a->2,true);expected_id=a->>6;
  IF mutation NOT IN ('append','clear') OR ttl_ms<1 OR ttl_ms>30000 OR expected_id IS NULL THEN RAISE EXCEPTION 'Invalid thread command';END IF;
  row=cafe.read_entry(ks->>0,'string');thread=row.value;
  IF row.key IS NOT NULL THEN
   IF jsonb_typeof(thread) IS DISTINCT FROM 'object' OR jsonb_typeof(thread->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(thread->'turns') IS DISTINCT FROM 'array' OR jsonb_typeof(thread->'expiresAt') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Invalid thread';END IF;
   IF cafe.safe_number(thread->'expiresAt',true)<operation_at THEN thread=NULL;END IF;
  END IF;
  IF (expected_id='__missing_thread__' AND thread IS NOT NULL) OR (expected_id NOT IN ('','__missing_thread__') AND (thread IS NULL OR thread->>'id'<>expected_id)) THEN RETURN jsonb_build_object('applied',false,'thread',thread);END IF;
  IF mutation='clear' THEN DELETE FROM cafe.entries WHERE key=ks->>0;RETURN jsonb_build_object('applied',true,'thread',NULL);END IF;
  IF thread IS NULL THEN thread=jsonb_build_object('id',a->>3,'ownerIp',cafe.payload(a->4),'startedAt',operation_at,'turns','[]'::jsonb);END IF;
  IF jsonb_array_length(thread->'turns')>=512 THEN RAISE EXCEPTION 'Thread capacity exceeded';END IF;
  turn=cafe.payload(a->5);IF jsonb_typeof(turn) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid thread turn';END IF;turn=turn||jsonb_build_object('timestamp',operation_at);
  thread=thread||jsonb_build_object('expiresAt',operation_at+ttl_ms,'turns',(thread->'turns')||jsonb_build_array(turn));
  PERFORM cafe.put(ks->>0,'string',thread,clock_timestamp()+(ttl_ms+5000)::double precision*interval '1 millisecond');RETURN jsonb_build_object('applied',true,'thread',thread);
 ELSIF op='unlock' THEN
  IF kn<>1 OR an<>1 THEN RAISE EXCEPTION 'Unlock arity';END IF;row=cafe.read_entry(ks->>0,'string');IF row.key IS NOT NULL AND row.value=a->0 THEN DELETE FROM cafe.entries WHERE key=ks->>0;RETURN '1'::jsonb;END IF;RETURN '0'::jsonb;
 ELSIF op='trends_start' THEN
  IF kn<>2 OR an<>3 THEN RAISE EXCEPTION 'Start arity';END IF;row=cafe.read_entry(ks->>0);IF row.key IS NOT NULL THEN RETURN '0'::jsonb;END IF;
  PERFORM cafe.redis_command('set',jsonb_build_array(ks->0,cafe.payload(a->0),jsonb_build_object('ex',cafe.safe_number(a->2,true))));PERFORM cafe.redis_command('set',jsonb_build_array(ks->1,cafe.payload(a->1),jsonb_build_object('ex',cafe.safe_number(a->2,true))));RETURN '1'::jsonb;
 END IF;
 IF kn<3 OR an<1 THEN RAISE EXCEPTION 'Script arity';END IF;row=cafe.read_entry(ks->>0,'string');IF row.key IS NULL OR row.value IS DISTINCT FROM a->0 THEN RETURN '0'::jsonb;END IF;
 IF op='trends_activate' THEN
  IF an<>5 THEN RAISE EXCEPTION 'Activate arity';END IF;trial=cafe.payload(a->1);summary=cafe.payload(a->2);areas=cafe.safe_number(a->3,true)::integer;deadlines=cafe.payload(a->4);
  IF areas<0 OR jsonb_typeof(deadlines) IS DISTINCT FROM 'array' OR kn<>3+areas+2*jsonb_array_length(deadlines) THEN RAISE EXCEPTION 'Activate keys and deadlines mismatch';END IF;
  row=cafe.read_entry(ks->>1,'string');IF row.key IS NOT NULL AND row.value->'id' IS DISTINCT FROM trial->'id' THEN RETURN '0'::jsonb;END IF;
  PERFORM cafe.redis_command('set',jsonb_build_array(ks->1,trial));row=cafe.read_entry(ks->>2);IF row.key IS NULL THEN PERFORM cafe.redis_command('set',jsonb_build_array(ks->2,summary));ELSE PERFORM cafe.persist_key(ks->>2);END IF;
  FOR i IN 0..areas-1 LOOP PERFORM cafe.persist_key(ks->>(3+i));END LOOP;
  FOR i IN 0..jsonb_array_length(deadlines)-1 LOOP PERFORM cafe.expire_at(ks->>(3+areas+i*2),cafe.safe_number(deadlines->i,true));PERFORM cafe.expire_at(ks->>(4+areas+i*2),cafe.safe_number(deadlines->i,true));END LOOP;RETURN '1'::jsonb;
 END IF;
 IF kn<4 OR an<6 THEN RAISE EXCEPTION 'Slot script arity';END IF;mode=a->>(an-1);ttl=jsonb_build_object('ex',cafe.safe_number(a->3,true));summary=cafe.payload(a->2);record_value=cafe.payload(a->1);
 row=cafe.read_entry(ks->>1,'string');
 IF op='trends_claim' THEN IF kn<>4 OR an<>6 THEN RAISE EXCEPTION 'Claim arity';END IF;IF row.key IS NOT NULL THEN RETURN '0'::jsonb;END IF;
 ELSE IF an<>kn+2 THEN RAISE EXCEPTION 'Finish arity';END IF;IF row.key IS NULL OR row.value->>'status' IS DISTINCT FROM 'running' THEN RETURN '0'::jsonb;END IF;END IF;
 PERFORM cafe.redis_command('set',jsonb_build_array(ks->1,record_value,ttl));PERFORM cafe.redis_command('set',jsonb_build_array(ks->2,summary,CASE WHEN mode='continuous' THEN '{}'::jsonb ELSE ttl END));PERFORM cafe.redis_command('set',jsonb_build_array(ks->3,cafe.payload(a->4),ttl));
 IF op='trends_finish' THEN FOR i IN 4..kn-1 LOOP PERFORM cafe.redis_command('set',jsonb_build_array(ks->i,cafe.payload(a->(i+1)),CASE WHEN mode='continuous' THEN '{}'::jsonb ELSE ttl END));END LOOP;END IF;RETURN '1'::jsonb;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cafe FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cafe TO cafe_runtime;
REVOKE ALL ON FUNCTION cafe.redis_command(text,jsonb), cafe.redis_script(text,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cafe.redis_command(text,jsonb), cafe.redis_script(text,jsonb,jsonb) TO cafe_runtime;

-- Optional temporary operator role, provisioned privately with a short expiry.
-- It receives data/staging rights only; no CREATE, runtime function or other-app grants.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='cafe_migrator') THEN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='cafe_migrator' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
   RAISE EXCEPTION 'Existing cafe_migrator has unsafe privileges; review before applying';
  END IF;
  GRANT USAGE ON SCHEMA cafe TO cafe_migrator;
  GRANT SELECT,INSERT,UPDATE,DELETE ON cafe.entries,cafe.migration_stages TO cafe_migrator;
  DROP POLICY IF EXISTS cafe_migrator_entries ON cafe.entries;
  CREATE POLICY cafe_migrator_entries ON cafe.entries FOR ALL TO cafe_migrator USING (true) WITH CHECK (true);
  DROP POLICY IF EXISTS cafe_migrator_stages ON cafe.migration_stages;
  CREATE POLICY cafe_migrator_stages ON cafe.migration_stages FOR ALL TO cafe_migrator USING (true) WITH CHECK (true);
 END IF;
END $$;

-- Operator-only, exact cleanup after the HTTP migration endpoint is disabled.
CREATE OR REPLACE FUNCTION cafe.cleanup_migration_test(entry jsonb, regular jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE literal text='Test technique — migration Supabase';k text;seat cafe.entries;recent cafe.entries;seat_removed integer=0;recent_removed integer=0;position bigint;remaining jsonb;receipt_key text;receipt cafe.entries;result jsonb;
BEGIN
 IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR entry->>'message' IS DISTINCT FROM literal OR coalesce(entry->>'id','') !~ '^[1-6]$' OR coalesce(entry->>'sessionId','')='' OR length(entry->>'sessionId')>80 OR coalesce(entry->>'timestamp','') !~ '^[0-9]{1,16}$' THEN RAISE EXCEPTION 'Invalid exact migration test entry';END IF;
 IF regular IS NOT NULL AND regular<>'null'::jsonb AND (jsonb_typeof(regular) IS DISTINCT FROM 'object' OR regular->>'message' IS DISTINCT FROM literal OR regular->'id' IS DISTINCT FROM entry->'id' OR jsonb_typeof(regular->'nickname') IS DISTINCT FROM 'string' OR coalesce(regular->>'timestamp','') !~ '^[0-9]{1,16}$') THEN RAISE EXCEPTION 'Invalid exact migration test recent record';END IF;
 receipt_key='cafe:migration:cleanup:'||encode(sha256(convert_to(entry::text||coalesce(regular::text,'null'),'UTF8')),'hex');
 FOR k IN SELECT v FROM unnest(ARRAY['cafe:seats','cafe:regulars:recent',receipt_key]) AS v ORDER BY v COLLATE "C" LOOP PERFORM pg_advisory_xact_lock(hashtextextended(k,731742));END LOOP;
 SELECT * INTO receipt FROM cafe.entries WHERE key=receipt_key FOR UPDATE;
 IF receipt.key IS NOT NULL THEN IF receipt.type<>'string' OR jsonb_typeof(receipt.value) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid cleanup receipt';END IF;RETURN receipt.value;END IF;
 SELECT * INTO seat FROM cafe.entries WHERE key='cafe:seats' FOR UPDATE;
 SELECT * INTO recent FROM cafe.entries WHERE key='cafe:regulars:recent' FOR UPDATE;
 IF seat.key IS NOT NULL THEN
  IF seat.type<>'hash' THEN RAISE EXCEPTION 'Invalid seat storage type';END IF;
  IF (seat.value->(entry->>'id'))->'id'=entry->'id' AND (seat.value->(entry->>'id'))->'sessionId'=entry->'sessionId' AND (seat.value->(entry->>'id'))->'timestamp'=entry->'timestamp' AND (seat.value->(entry->>'id'))->>'message'=literal THEN
   UPDATE cafe.entries SET value=value-(entry->>'id') WHERE key='cafe:seats';seat_removed=1;
  END IF;
 END IF;
 IF recent.key IS NOT NULL AND regular IS NOT NULL AND regular<>'null'::jsonb THEN
  IF recent.type<>'list' THEN RAISE EXCEPTION 'Invalid recent storage type';END IF;
  SELECT pos INTO position FROM jsonb_array_elements(recent.value) WITH ORDINALITY AS items(item,pos) WHERE item=regular ORDER BY pos LIMIT 1;
  IF position IS NOT NULL THEN
   SELECT coalesce(jsonb_agg(item ORDER BY pos),'[]'::jsonb) INTO remaining FROM jsonb_array_elements(recent.value) WITH ORDINALITY AS items(item,pos) WHERE pos<>position;
   UPDATE cafe.entries SET value=remaining WHERE key='cafe:regulars:recent';recent_removed=1;
  END IF;
 END IF;
 result=jsonb_build_object('seatRemoved',seat_removed,'recentRemoved',recent_removed);
 INSERT INTO cafe.entries(key,type,value,expires_at) VALUES(receipt_key,'string',result,NULL);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION cafe.cleanup_migration_test(jsonb,jsonb) FROM PUBLIC,anon,authenticated,cafe_runtime;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='cafe_migrator') THEN GRANT EXECUTE ON FUNCTION cafe.cleanup_migration_test(jsonb,jsonb) TO cafe_migrator;END IF;END $$;
