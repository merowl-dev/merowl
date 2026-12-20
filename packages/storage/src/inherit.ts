import type { PoolClient } from 'pg'

// 仓库行已由发布事务锁定。只读取同一授权世代当前的源码快照。
export async function inheritKnowledge(
  c: PoolClient,
  job: { workspaceId: string; repoId: string },
  snapshot: string,
  parents: string[],
) {
  await c.query(
    `WITH prior AS (
 SELECT k.*,s.commit_oid,t.file_id AS target,
 CASE WHEN k.review_reason IS NOT NULL THEN k.review_reason
 WHEN s.commit_oid<>n.commit_oid AND NOT (s.commit_oid=ANY($4::text[])) THEN 'lineage'
 WHEN k.path IS NULL AND s.commit_oid<>n.commit_oid THEN 'unbound'
 WHEN k.path IS NOT NULL AND (t.file_id IS NULL OR a.content IS NULL) THEN 'missing'
 WHEN f.blob_oid IS DISTINCT FROM t.blob_oid THEN 'changed'
 ELSE NULL END AS reason
 FROM repositories r
 JOIN snapshots s ON (s.workspace_id,s.repo_id,s.id)=(r.workspace_id,r.id,r.current_snapshot_id) AND s.generation=r.generation
 JOIN snapshots n ON (n.workspace_id,n.repo_id,n.id)=(r.workspace_id,r.id,$3)
 JOIN project_knowledge k ON (k.workspace_id,k.repo_id,k.snapshot_id)=(s.workspace_id,s.repo_id,s.id)
 LEFT JOIN snapshot_files f ON (f.workspace_id,f.repo_id,f.snapshot_id,f.file_id)=(s.workspace_id,s.repo_id,s.id,k.file_id)
 LEFT JOIN snapshot_files t ON (t.workspace_id,t.repo_id,t.snapshot_id,t.path)=(n.workspace_id,n.repo_id,n.id,k.path)
 LEFT JOIN code_artifacts a ON (a.workspace_id,a.repo_id,a.id)=(t.workspace_id,t.repo_id,t.artifact_id)
 WHERE r.workspace_id=$1 AND r.id=$2 AND s.index_version<>'manifest' AND (k.active OR k.review_reason IS NOT NULL)
)
INSERT INTO project_knowledge(workspace_id,repo_id,snapshot_id,kind,body,file_id,path,line,version,active,editor,origin,review_reason)
 SELECT workspace_id,repo_id,$3,kind,body,target,path,CASE WHEN reason IS NULL THEN line WHEN target IS NOT NULL THEN 1 END,version,reason IS NULL,editor,
 CASE WHEN review_reason IS NOT NULL THEN origin ELSE jsonb_build_object('id',id,'snapshot',snapshot_id,'commit',commit_oid,'version',version,'path',path,'line',line) END,reason FROM prior`,
    [job.workspaceId, job.repoId, snapshot, parents],
  )
}
