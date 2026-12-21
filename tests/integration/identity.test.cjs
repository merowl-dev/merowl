const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes, randomUUID } = require('node:crypto')
const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createApp } = require('../../apps/api/dist/app.js')
const { createStore } = require('../../packages/storage/dist/index.js')
const { Client } = require('node:module').createRequire(
  require.resolve('../../packages/storage/package.json'),
)('pg')
const random = () => randomBytes(32).toString('hex')

test('使用隔离空库验证首次设置、会话、授权和撤销', async (t) => {
  if (
    process.env.DATABASE_URL ||
    !process.env.PGHOST ||
    !/^merowl_[a-z0-9_]*test$/.test(process.env.PGDATABASE || '')
  )
    throw Error('只允许指定 PGHOST 和独立 merowl_*test 测试库')
  const client = new Client()
  await client.connect()
  t.after(() => client.end())
  assert.equal(
    (await client.query("select to_regclass('users') as existing")).rows[0].existing,
    null,
    '需要空测试库',
  )
  const store = createStore()
  try {
    await store.migrate()
    await store.migrate()
  } finally {
    await store.close()
  }
  const dir = mkdtempSync(join(tmpdir(), 'merowl-check-')),
    file = join(dir, 'setup')
  const origin = 'https://merowl.example'
  const setup = random()
  writeFileSync(file, setup, { mode: 0o600 })
  t.after(() => {
    unlinkSync(file)
    unlinkSync(ghFile);unlinkSync(hookFile);rmdirSync(dir)
  })
  Object.assign(process.env, { MEROWL_ORIGIN: origin, MEROWL_SETUP_FILE: file })
  const ghFile=join(dir,'test-oauth'),hookFile=join(dir,'test-webhook')
  writeFileSync(ghFile,random(),{mode:0o600});writeFileSync(hookFile,random(),{mode:0o600})
  const settings={MEROWL_GITHUB_APP_ID:'123',MEROWL_GITHUB_APP_SLUG:'fixture',MEROWL_GITHUB_CLIENT_ID:'fixture-id',MEROWL_GITHUB_CLIENT_SECRET_FILE:ghFile,MEROWL_GITHUB_WEBHOOK_SECRET_FILE:hookFile}
  const savedEnv={...process.env}
  Object.assign(process.env,settings)
  t.after(()=>{for(const key of Object.keys(settings)){if(savedEnv[key]===undefined)delete process.env[key];else process.env[key]=savedEnv[key]}})
  const app = await createApp()
  t.after(() => app.close())
  await app.init()
  const call = (method, path, payload, cookie, extra = {}) =>
    app.inject({
      method,
      url: '/api/v1/' + path,
      headers: { origin, 'x-merowl-request': 'web', ...(cookie ? { cookie } : {}), ...extra },
      payload,
    })
  const get = (path, cookie) => call('GET', path, undefined, cookie)
  const credentials = {
    login: 'owner',
    workspaceName: '测试空间',
    email: 'owner@example.org',
    password: random(),
  }
  const initialize = () => call('POST', 'setup', credentials, null, { 'x-merowl-setup': setup })
  const login = (pass = credentials.password) =>
    call('POST', 'auth/login', { kind: 'email', identifier: credentials.email.toUpperCase(), password: pass })
  const cookie = (res) => {
    assert.equal(res.statusCode, 200, res.body)
    const s = res.headers['set-cookie']
    assert.ok(s.includes('HttpOnly') && s.includes('Secure') && s.includes('SameSite=Lax'))
    return s.split(';')[0]
  }
  assert.deepEqual((await get('setup/status')).json(), { initialized: false })
  process.env.MEROWL_SETUP_FILE = file + '.missing'
  assert.equal((await initialize()).statusCode, 503)
  process.env.MEROWL_SETUP_FILE = file
  await client.query('alter table initialization rename to unavailable_init')
  assert.equal((await get('setup/status')).statusCode, 503)
  await client.query('alter table unavailable_init rename to initialization')
  for (const route of ['setup', 'auth/login', 'auth/logout']) {
    for (const headers of [
      { origin },
      { 'x-merowl-request': 'web' },
      { origin: origin + ':4001', 'x-merowl-request': 'web' },
    ]) {
      const denied = await app.inject({ method: 'POST', url: '/api/v1/' + route, headers })
      assert.equal(denied.statusCode, 403)
    }
  }
  assert.equal((await call('POST', 'setup', credentials)).statusCode, 403)
  assert.equal(
    (await call('POST', 'setup', credentials, null, { origin: 'https://other.example' })).statusCode,
    403,
  )
  assert.equal(
    (await call('POST', 'setup', { ...credentials, role: 'admin' }, null, { 'x-merowl-setup': setup }))
      .statusCode,
    422,
  )
  await client.query("alter table audit_events add constraint simulate_failure check(operation <> 'setup')")
  assert.equal((await initialize()).statusCode, 503)
  assert.equal((await client.query('select count(*) from users')).rows[0].count, '0')
  await client.query('alter table audit_events drop constraint simulate_failure')
  const other = { ...credentials, login: 'another', email: 'second@example.org' }
  const pair = await Promise.all([
    initialize(),
    call('POST', 'setup', other, null, { 'x-merowl-setup': setup }),
  ])
  if (pair[1].statusCode === 201) Object.assign(credentials, other)
  for (const table of ['users', 'initialization', 'workspaces', 'members', 'audit_events'])
    assert.equal((await client.query('select count(*) from ' + table)).rows[0].count, '1')
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [201, 409])
  const workspaceId = pair.find((r) => r.statusCode === 201).json().workspaceId
  assert.equal((await initialize()).statusCode, 409)
  assert.equal((await login(random())).statusCode, 401)
  const loginName = { kind: 'login', identifier: credentials.login, password: credentials.password }
  const extraLogin = await call('POST', 'auth/login', loginName)
  const oldCookie = cookie(extraLogin)
  assert.ok(!extraLogin.body.includes(oldCookie.split('=')[1]))
  const rotated = cookie(await call('POST', 'auth/login', loginName, oldCookie))
  assert.notEqual(rotated, oldCookie)
  assert.equal((await get('auth/session', oldCookie)).statusCode, 401)
  await client.query('update users set disabled_at=now()')
  assert.equal((await login()).statusCode, 401)
  assert.equal((await get('auth/session', rotated)).statusCode, 401)
  await client.query('update users set disabled_at=null')
  const malformed = await call('POST', 'auth/login', '{', undefined, { 'content-type': 'application/json' })
  assert.equal(malformed.statusCode, 400)
  const long = await login('z'.repeat(129))
  assert.equal(long.statusCode, 422)
  assert.equal(long.json().requestId, long.headers['x-request-id'])
  assert.ok(!long.body.includes('z'.repeat(30)))
  const a = cookie(await login()),
    b = cookie(await login())
  assert.equal((await get('auth/session', a)).json().systemAdmin, true)
  assert.equal((await get('workspaces', a)).json().items[0].id, workspaceId)
  assert.equal((await get('workspaces?cursor=broken', a)).statusCode, 400)
  assert.equal((await get('workspaces?limit=101', a)).statusCode, 422)
  assert.equal((await get('workspaces/' + workspaceId + '/me', a)).json().workspace.role, 'owner')
  assert.equal((await get('workspaces/' + randomUUID() + '/me', a)).statusCode, 404)
  const diag = await get('system/diagnostics', a)
  assert.equal(diag.statusCode, 200)
  if (process.env.REDIS_HOST)
    assert.ok(
      diag
        .json()
        .checks.filter((s) => s.name === 'worker' || s.name === 'redis')
        .every((s) => s.status === 'ok'),
    )
  assert.equal((await call('POST', 'auth/logout', undefined, a, { origin: 'null' })).statusCode, 403)
  await client.query("update sessions set last_seen_at=now()-interval '5 minutes'")
  const stamp = async () =>
    (await client.query('select max(last_seen_at) as t from sessions')).rows[0].t.getTime()
  const idle = await stamp()
  await get('auth/session', a)
  assert.equal(await stamp(), idle)
  assert.equal((await call('POST', 'auth/logout-all', { currentPassword: random() }, a)).statusCode, 403)
  assert.equal((await get('auth/session', b)).statusCode, 200)
  const stale = await (async () => {
    const db = createStore()
    try {
      return await db.findUser('login', credentials.login)
    } finally {
      await db.close()
    }
  })()
  const next = random()
  const [changed, racingLogin] = await Promise.all([
    call('PUT', 'auth/password', { currentPassword: credentials.password, newPassword: next }, a),
    login(),
  ])
  assert.equal(changed.statusCode, 204)
  if (racingLogin.statusCode === 200)
    assert.equal((await get('auth/session', cookie(racingLogin))).statusCode, 401)
  else assert.equal(racingLogin.statusCode, 401)
  const oldLogin = createStore()
  try {
    assert.equal(await oldLogin.open(stale.id, stale.passwordVersion, random()), false)
  } finally {
    await oldLogin.close()
  }
  for (const key of [a, b]) assert.equal((await get('auth/session', key)).statusCode, 401)
  assert.equal((await login()).statusCode, 401)
  const c = cookie(await login(next))
  await client.query("UPDATE sessions SET last_seen_at=now()-interval '31 min' where revoked_at IS NULL")
  assert.equal((await get('auth/session', c)).statusCode, 401)
  const d = cookie(await login(next))
  assert.equal((await call('POST', 'auth/logout-all', { currentPassword: next }, d)).statusCode, 204)
  assert.equal((await get('auth/session', d)).statusCode, 401)
  const e = cookie(await login(next))
  for (let i = 0; i < 2; i++) assert.equal((await call('POST', 'auth/logout', undefined, e)).statusCode, 204)
  assert.equal((await get('auth/session', e)).statusCode, 401)
  const f = cookie(await login(next))
  assert.equal((await get('auth/session', f + '; ' + f)).statusCode, 400)
  const owner = (await get('auth/session', f)).json()
  // 无需读取文件即可验证接入登记、幂等与撤销后迟到的结果。
  const base = 'workspaces/' + workspaceId
  const { id: projectId } = (await call('POST', base + '/projects', { name: 'fixture' }, f)).json()
  const source = { projectId, mountKey: 'fixture', ref: 'HEAD' }
  const headers = { 'idempotency-key': randomUUID() }
  process.env.MEROWL_MOUNTS = JSON.stringify({ fixture: workspaceId })
  const submit = () => call('POST', base + '/repositories', source, f, headers)
  const [one, two] = await Promise.all([submit(), submit()])
  assert.equal(one.statusCode, 202)
  assert.deepEqual(one.json(), two.json())
  const { repoId, taskId } = one.json()
  const target = base + '/repositories/' + repoId
  assert.equal(
    (await call('POST', base + '/repositories', { ...source, ref: 'other' }, f, headers)).statusCode,
    409,
  )
  assert.equal(
    (await call('POST', base + '/repositories', { ...source, mountKey: '../other' }, f, headers)).statusCode,
    422,
  )
  const testStore = createStore()
  try {
    const claim = await testStore.repositories.claim(taskId)
    assert.ok(claim)
    assert.equal(await testStore.repositories.claim(taskId), undefined)
    assert.equal((await call('DELETE', target, undefined, f, { 'if-match': '"2"' })).statusCode, 412)
    await require('./snapshots.cjs')({store:testStore.repositories,call,get,target,session:f,claim,client})
    assert.equal((await get(target, f)).statusCode, 404)
    await require('./github.cjs')({client,call,get,base,session:f,projectId,workspaceId,store:testStore})
  } finally {
    await testStore.close()
  }
  const secondId = randomUUID(),
    viewerId = randomUUID()
  await client.query("insert into workspaces(id,name) values($1,'Secondary')", [secondId])
  await client.query(
    "insert into users(id,login,password_hash) select $1,'viewer',password_hash from users where id=$2",
    [viewerId, owner.userId],
  )
  await client.query(
    "insert into members(workspace_id,user_id,role) values($1,$2,'viewer'),($1,$3,'owner')",
    [secondId, owner.userId, viewerId],
  )
  const guest = cookie(
    await call('POST', 'auth/login', { kind: 'login', identifier: 'viewer', password: next }),
  )
  assert.equal((await get('system/diagnostics', guest)).statusCode, 403)
  assert.equal((await get('workspaces/' + secondId + '/bots', f)).statusCode,403)
  assert.equal((await call('POST','workspaces/' + secondId + '/bots',{}, f)).statusCode,403)
  assert.equal((await get('workspaces/' + workspaceId + '/bots',guest)).statusCode,404)
  assert.equal((await get('workspaces/' + workspaceId + '/me', guest)).statusCode, 404)
  const first = (await get('workspaces?limit=1', f)).json()
  assert.equal(first.items.length, 1)
  const more = 'workspaces?limit=1&cursor=' + first.nextCursor
  assert.equal((await get(more, guest)).statusCode, 400)
  const last = (await get(more, f)).json()
  assert.equal(last.nextCursor, null)
  assert.equal(last.items.length, 1)
  assert.notEqual(last.items[0].id, first.items[0].id)
  const saved = process.env.REDIS_HOST
  delete process.env.REDIS_HOST
  const redisStatus = async () =>
    (await get('system/diagnostics', f)).json().checks.find((x) => x.name === 'redis').status
  assert.equal(await redisStatus(), 'unconfigured')
  const oldPort = process.env.REDIS_PORT
  process.env.REDIS_HOST = '127.0.0.1'
  process.env.REDIS_PORT = '1'
  try {
    assert.equal(await redisStatus(), 'unavailable')
  } finally {
    if (saved) process.env.REDIS_HOST = saved
    else delete process.env.REDIS_HOST
    if (oldPort) process.env.REDIS_PORT = oldPort
    else delete process.env.REDIS_PORT
  }
  await client.query('alter table sessions rename to unavailable_sessions')
  const down = await get('system/diagnostics', f)
  assert.equal(down.statusCode, 503)
  assert.ok(!down.body.includes('sessions'))
  await client.query('alter table unavailable_sessions rename to sessions')
  await client.query('UPDATE members SET revoked_at=now() WHERE user_id=$1', [owner.userId])
  assert.deepEqual((await get('workspaces', f)).json().items, [])
  assert.equal((await get('workspaces/' + workspaceId + '/me', f)).statusCode, 404)
  await client.query(
    "UPDATE sessions SET created_at=now()-interval '13 hours',expires_at=now()-interval '1 minute' WHERE revoked_at IS NULL",
  )
  assert.equal((await get('auth/session', f)).statusCode, 401)
  for (let attempt = 0; attempt < 10; attempt++) {
    const rejected = await call(
      'POST',
      'auth/login',
      {
        kind: 'login',
        identifier: 'unknown',
        password: random(),
      },
      undefined,
      { 'x-forwarded-for': '192.0.2.' + (attempt + 1) },
    )
    assert.equal(rejected.statusCode, 401)
    assert.equal(rejected.json().requestId, rejected.headers['x-request-id'])
  }
  const limited = await call('POST', 'auth/login', {
    kind: 'login',
    identifier: 'unknown',
    password: random(),
  })
  assert.equal(limited.statusCode, 429)
  assert.ok(Number(limited.headers['retry-after']) > 0)
})
