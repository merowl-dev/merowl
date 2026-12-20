-- 设计验证：仅使用 schema.sql 的既有字段。临时库单连接测试，不能替代并发联调。
BEGIN;
SET LOCAL search_path = merowl_review, pg_catalog;
DO $$
DECLARE
  w uuid := gen_random_uuid(); u uuid := gen_random_uuid(); p uuid := gen_random_uuid();
  r uuid := gen_random_uuid(); t uuid := gen_random_uuid(); old_lease uuid := gen_random_uuid();
  new_lease uuid := gen_random_uuid(); entry uuid := gen_random_uuid();
  provider uuid := gen_random_uuid(); binding uuid := gen_random_uuid();
  call_key uuid := gen_random_uuid(); affected integer; i integer;
BEGIN
  INSERT INTO users(id, login, password_hash) VALUES (u,'runtime-check','fixture');
  INSERT INTO workspaces(id,name) VALUES (w,'fixture');
  INSERT INTO members VALUES(w,u,'owner');
  INSERT INTO projects VALUES(w,p,'fixture');
  INSERT INTO repositories(workspace_id,id,project_id,mount_key,status) VALUES(w,r,p,'fixture','active');
  INSERT INTO tasks(workspace_id,repo_id,id,kind,origin,actor_id,request_key,request_digest,generation,status)
    VALUES(w,r,t,'index','local',u,'fixture','a',1,'queued');

  -- J03：模拟前一租约过期、巡检回收和新执行者领取。
  UPDATE tasks SET status='running',lease_id=old_lease,lease_until=now()-interval '1 second'
    WHERE id=t AND status='queued';
  UPDATE tasks SET status='queued',lease_id=NULL,lease_until=NULL
    WHERE id=t AND status='running' AND lease_until<=now();
  IF NOT FOUND THEN RAISE EXCEPTION '未能回收过期任务'; END IF;
  UPDATE tasks SET status='running',lease_id=new_lease,lease_until=now()+interval '1 minute'
    WHERE id=t AND status='queued';
  IF NOT FOUND THEN RAISE EXCEPTION '新执行者未取得租约'; END IF;
  UPDATE tasks SET status='succeeded',lease_id=NULL,lease_until=NULL
    WHERE id=t AND status='running' AND lease_id=old_lease AND lease_until>now();
  IF FOUND THEN RAISE EXCEPTION '旧租约覆盖了新任务'; END IF;

  -- K04：先取截点时最新版本，再判断有效性。
  INSERT INTO knowledge_versions(workspace_id,repo_id,entry_id,version,kind,body_ref,source_ref,status,decided_by,recorded_at)
    VALUES(w,r,entry,1,'rule','body1','doc','confirmed',u,'2026-01-01T00:00:00Z'),
          (w,r,entry,2,'rule','body2','doc','disabled',u,'2026-02-01T00:00:00Z'),
          (w,r,entry,3,'rule','body3','doc','confirmed',u,'2026-03-01T00:00:00Z');
  SELECT v.version INTO STRICT affected FROM (
    SELECT DISTINCT ON (entry_id) entry_id,version,status FROM knowledge_versions
    WHERE workspace_id=w AND repo_id=r AND recorded_at<='2026-02-15T00:00:00Z'
    ORDER BY entry_id,recorded_at DESC,version DESC
  ) v WHERE v.entry_id=entry AND v.status='disabled';
  IF affected<>2 THEN RAISE EXCEPTION '读取过期或未来知识'; END IF;

  -- I03：两层各预留 0.20，回执到达前任务被撤销。
  INSERT INTO providers VALUES(w,provider,'local','fixture','local');
  INSERT INTO model_bindings(workspace_id,repo_id,id,provider_id,model_key,capabilities)
    VALUES(w,r,binding,provider,'fixture','{}');
  INSERT INTO model_calls(workspace_id,repo_id,id,task_id,binding_id,step_key,attempt,status,currency)
    VALUES(w,r,call_key,t,binding,'summary',1,'sent','CNY');
  INSERT INTO budgets(workspace_id,scope_key,period_start,period_end,currency,ceiling,held)
    VALUES(w,'workspace',now()-interval '1 day',now(),'CNY',10,0.20),
          (w,'repository',now()-interval '1 day',now(),'CNY',10,0.20),
          (w,'workspace',now(),now()+interval '1 day','CNY',10,0);
  INSERT INTO reservations(workspace_id,repo_id,call_id,budget_id,amount)
    SELECT w,r,call_key,id,0.20 FROM budgets WHERE workspace_id=w AND period_end=now();

  -- J05：世代不符时，持有未过期租约也无法提交。
  UPDATE repositories SET generation=2,status='revoked' WHERE workspace_id=w AND id=r;
  UPDATE tasks j SET status='succeeded',lease_id=NULL,lease_until=NULL
    FROM repositories repo WHERE j.id=t AND j.status='running' AND j.lease_id=new_lease
      AND j.lease_until>now() AND repo.id=j.repo_id AND repo.workspace_id=j.workspace_id
      AND repo.status='active' AND j.generation=repo.generation;
  IF FOUND THEN RAISE EXCEPTION '撤权后仍可提交'; END IF;
  UPDATE tasks SET status='cancelled',lease_id=NULL,lease_until=NULL WHERE id=t;

  FOR i IN 1..2 LOOP
    WITH settled AS (
      UPDATE model_calls SET status='settled',cost=0.114
      WHERE workspace_id=w AND repo_id=r AND id=call_key AND status IN ('sent','unknown')
      RETURNING workspace_id,repo_id,id,cost
    ), closed AS (
      UPDATE reservations h SET closed_at=now() FROM settled s
      WHERE h.workspace_id=s.workspace_id AND h.repo_id=s.repo_id AND h.call_id=s.id
        AND h.closed_at IS NULL
      RETURNING h.workspace_id,h.budget_id,h.amount,s.cost
    )
    UPDATE budgets b SET held=b.held-c.amount,spent=b.spent+c.cost
      FROM closed c WHERE b.workspace_id=c.workspace_id AND b.id=c.budget_id;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF (i=1 AND affected<>2) OR (i=2 AND affected<>0) THEN RAISE EXCEPTION '重复或遗漏结算'; END IF;
  END LOOP;
  IF (SELECT count(*) FROM budgets WHERE workspace_id=w AND period_end=now() AND held=0 AND spent=0.114)<>2
    OR EXISTS (SELECT 1 FROM budgets WHERE workspace_id=w AND period_start=now() AND (held<>0 OR spent<>0))
    OR (SELECT sum(cost) FROM model_calls WHERE workspace_id=w) IS DISTINCT FROM 0.114
    OR (SELECT status FROM tasks WHERE id=t) IS DISTINCT FROM 'cancelled'
    THEN RAISE EXCEPTION '账目或终态异常'; END IF;
END $$;
ROLLBACK;
