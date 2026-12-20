-- 在 schema.sql 创建的临时数据库中运行，所有样本最终回滚。
BEGIN;
SET LOCAL search_path = merowl_review, pg_catalog;
DO $$
DECLARE
  w uuid := gen_random_uuid(); other_w uuid := gen_random_uuid();
  u uuid := gen_random_uuid(); p uuid := gen_random_uuid();
  r uuid := gen_random_uuid(); other_r uuid := gen_random_uuid();
  snap uuid := gen_random_uuid(); item uuid := gen_random_uuid();
  bot uuid := gen_random_uuid(); policy uuid := gen_random_uuid();
  task uuid := gen_random_uuid(); report uuid := gen_random_uuid();
  budget uuid := gen_random_uuid(); provider uuid := gen_random_uuid();
  binding uuid := gen_random_uuid(); model_call uuid := gen_random_uuid();
BEGIN
  INSERT INTO users(id,login,password_hash) VALUES (u,'demo','fixture-only');
  INSERT INTO initialization(admin_id) VALUES (u);
  BEGIN
    INSERT INTO initialization(admin_id) VALUES (u);
    RAISE EXCEPTION '允许重复初始化';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  INSERT INTO workspaces VALUES (w,'demo'),(other_w,'other');
  INSERT INTO members VALUES (w,u,'owner');
  INSERT INTO projects VALUES (w,p,'demo');
  BEGIN
    INSERT INTO repositories(workspace_id,project_id,mount_key,status) VALUES (other_w,p,'demo','active');
    RAISE EXCEPTION '允许跨空间引用项目';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  INSERT INTO repositories(workspace_id,id,project_id,mount_key,status)
    VALUES (w,r,p,'fixture','active'),(w,other_r,p,'other','active');
  BEGIN
    INSERT INTO repositories(workspace_id,project_id,status) VALUES (w,p,'active');
    RAISE EXCEPTION '缺少来源仍通过';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO snapshots(workspace_id,repo_id,id,generation,commit_oid) VALUES (w,r,snap,1,'fixture-a');
  INSERT INTO bots VALUES (w,bot,'demo');
  INSERT INTO policies(workspace_id,repo_id,id,bot_id,version,config)
    VALUES (w,r,policy,bot,1,'{}');
  BEGIN
    INSERT INTO policies(workspace_id,repo_id,bot_id,version,config) VALUES (w,r,bot,2,'{}');
    RAISE EXCEPTION '同仓库出现两个生效配置';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  INSERT INTO work_items(workspace_id,repo_id,id,kind,workflow_state)
    VALUES (w,r,item,'manual','new');
  INSERT INTO revisions VALUES (w,r,item,1,'fixture','input-a');
  INSERT INTO tasks(workspace_id,repo_id,id,kind,origin,actor_id,request_key,request_digest,
                    generation,snapshot_id,policy_id,item_id,revision,status)
    VALUES (w,r,task,'analyze','local',u,'request-1','input-a',1,snap,policy,item,1,'queued');
  BEGIN
    INSERT INTO tasks(workspace_id,repo_id,kind,origin,request_key,request_digest,generation,status)
      VALUES (w,r,'index','local','request-1','different',1,'queued');
    RAISE EXCEPTION '相同请求键重复入队';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    UPDATE tasks SET generation=2 WHERE id=task;
    RAISE EXCEPTION '允许错用上一授权世代的快照';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    UPDATE tasks SET origin='simulation' WHERE id=task;
    RAISE EXCEPTION '历史模拟缺少截点';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE tasks SET status='running' WHERE id=task;
    RAISE EXCEPTION '无租约运行';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO outbox(workspace_id,repo_id,task_id,event_key) VALUES (w,r,task,'start');
  BEGIN
    INSERT INTO outbox(workspace_id,repo_id,task_id,event_key) VALUES (w,r,task,'start');
    RAISE EXCEPTION '任务重复登记投递意图';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO reports(workspace_id,repo_id,task_id,version,body_ref,evidence_level)
      VALUES (w,other_r,task,1,'fixture',2);
    RAISE EXCEPTION '跨仓库绑定报告';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    INSERT INTO reports(workspace_id,repo_id,task_id,version,body_ref,evidence_level)
      VALUES (w,r,task,1,'fixture',4);
    RAISE EXCEPTION 'L4 缺少确认人';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO reports(workspace_id,repo_id,id,task_id,version,body_ref,evidence_level)
    VALUES (w,r,report,task,1,'fixture',2);
  INSERT INTO feedback(workspace_id,repo_id,report_id,user_id,rating) VALUES (w,r,report,u,'partial');
  BEGIN
    INSERT INTO citations VALUES (w,r,report,1,snap,'a.ts',8,2,'test');
    RAISE EXCEPTION '引用行号倒置';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO providers VALUES (w,provider,'local','fixture','local');
  INSERT INTO model_bindings(workspace_id,repo_id,id,provider_id,model_key,capabilities)
    VALUES (w,r,binding,provider,'demo','{}');
  INSERT INTO model_calls(workspace_id,repo_id,id,task_id,binding_id,step_key,attempt,status,currency)
    VALUES (w,r,model_call,task,binding,'locate',1,'reserved','CNY');
  BEGIN
    UPDATE model_calls SET status='settled' WHERE id=model_call;
    RAISE EXCEPTION '未知费用直接结算';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO budgets(workspace_id,id,scope_key,period_start,period_end,currency,ceiling)
    VALUES (w,budget,'workspace',now(),now()+interval '1 day','CNY',10);
  UPDATE budgets SET held=held+7 WHERE workspace_id=w AND id=budget AND held+spent+7<=ceiling;
  IF NOT FOUND THEN RAISE EXCEPTION '正常预留失败'; END IF;
  INSERT INTO reservations VALUES (w,r,model_call,budget,7);
  UPDATE budgets SET held=held+5 WHERE workspace_id=w AND id=budget AND held+spent+5<=ceiling;
  IF FOUND THEN RAISE EXCEPTION '允许超额预留'; END IF;
  BEGIN
    INSERT INTO reservations VALUES (w,r,model_call,budget,7);
    RAISE EXCEPTION '同一调用重复预留';
  EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;
ROLLBACK;
