import { useState } from 'react'
import type { App, AppKey } from '@ospa/contract'
import { useLoad } from './api'
import { shanghai } from './dates'
import { Dialog, Editor, Empty, Load, SaveButton, Segments, Status, useQuestion, useWrite } from './ui'

const access = { read: '只读', write: '可读写' }
const scope = { member: '全公司可见的内容', manager: '负责人能看到的内容' }

function NewApp({ close, created }: { close: () => void, created: (key: AppKey) => void }) {
  const [ability, setAbility] = useState(access.read)
  const [visibility, setVisibility] = useState(scope.member)
  const manager = visibility === scope.manager
  return <Editor title="新建对接" submit="创建" onClose={close}
    onSave={(form, save) => save('POST /api/apps', {
      body: {
        name: String(form.get('name')), access: ability === access.read ? 'read' : 'write',
        role: manager ? 'manager' : 'member',
      },
    }, '对接已创建', created)}>
    <label>名称<input name="name" required maxLength={200} /></label>
    <div role="group" aria-label="能做什么" data-dirty>
      <div className="meta">能做什么</div>
      <Segments options={Object.values(access)} value={ability} onChange={setAbility} />
    </div>
    <div role="group" aria-label="能看到什么" data-dirty>
      <div className="meta">能看到什么</div>
      <Segments options={Object.values(scope)} value={visibility} onChange={setVisibility} />
      <div className="meta" aria-live="polite">
        {manager && '产品能读到除私密外的所有标题，所有人都能在「谁能看到我的内容」里看到应用名。'}
      </div>
    </div>
  </Editor>
}

function KeyDialog({ issued, close }: { issued: AppKey, close: () => void }) {
  const { ask, question } = useQuestion()
  const [status, setStatus] = useState<'ready' | 'copied' | 'failed'>('ready')
  async function copy() {
    try {
      await navigator.clipboard.writeText(issued.token)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }
  return <Dialog title="对接密钥" closeOnBackdrop onClose={() => {
    if (status === 'copied') close()
    else ask('仍然关闭', '继续查看', '还没有复制密钥，关闭后无法再次查看。', close)
  }}>
    <p>{issued.app.name}</p>
    <label>密钥<textarea readOnly rows={2} autoComplete="off" spellCheck={false}
      value={issued.token} onFocus={event => event.currentTarget.select()} /></label>
    <p>关闭后无法再次查看。</p>
    <footer>
      {status === 'failed' && <div role="alert"><Status kind="bad">复制失败，请选中密钥手动复制。</Status></div>}
      <div className="actions">
        <button className="btn primary" aria-live="polite" onClick={copy}>{status === 'copied' ? '已复制' : '复制密钥'}</button>
      </div>
    </footer>
    {question}
  </Dialog>
}

function AppInfo({ app }: { app: App }) {
  const remaining = Date.parse(app.expiresAt) - Date.now()
  const expiry = shanghai(app.expiresAt).slice(0, 10) + (remaining <= 0 ? ' 已到期' : ' 到期')
  return <div className="grow">
    {app.name}{!app.active && <span className="tag">已停用</span>}
    <div className="meta">{access[app.access]} · {scope[app.role]}</div>
    <div className="meta">
      {app.lastUsedAt ? '上次使用 ' + shanghai(app.lastUsedAt).replace('T', ' ') : '尚未使用'} · {' '}
      {remaining <= 30 * 86_400_000
        ? <Status kind={remaining <= 0 ? 'bad' : 'warn'}><span className="late">{expiry}</span></Status>
        : <span>{expiry}</span>}
    </div>
  </div>
}

export function Apps({ onChange }: { onChange: () => void }) {
  const apps = useLoad('GET /api/apps')
  const [creating, setCreating] = useState(false)
  const [issued, setIssued] = useState<AppKey>()
  const [pending, setPending] = useState<{ id: string, action: 'renew' | 'toggle' }>()
  const { ask, question } = useQuestion()
  const { busy, save, feedback } = useWrite()
  function showKey(key: AppKey) {
    setIssued(key)
    onChange()
  }
  function renew(app: App) {
    ask('重新生成密钥', '先不生成', '「' + app.name + '」的旧密钥会立刻失效，正在使用它的产品需要换上新密钥。', () => {
      setPending({ id: app.id, action: 'renew' })
      return save('POST /api/apps/:id/key', { params: { id: app.id } }, '密钥已重新生成', showKey)
    })
  }
  function toggle(app: App) {
    function update() {
      setPending({ id: app.id, action: 'toggle' })
      return save('PATCH /api/apps/:id', {
        params: { id: app.id }, body: { active: !app.active },
      }, app.active ? '对接已停用' : '对接已启用', onChange)
    }
    if (app.active) ask('停用对接', '先不停用', '停用后，「' + app.name + '」将立即失去访问权限。', update)
    else void update()
  }
  return <section className="panel integrations">
    <header>
      <h3>对接其他产品</h3>
      <button className="btn primary" disabled={busy} onClick={() => setCreating(true)}>新建对接</button>
    </header>
    <Load state={apps} what="对接列表" />
    {apps.data?.length === 0 && <Empty>还没有对接其他产品。</Empty>}
    {apps.data?.map(app => <div className="row wrap" key={app.id} role="group" aria-label={app.name}>
      <AppInfo app={app} />
      <div className="actions">
        <SaveButton className="btn" disabled={busy} busy={busy && pending?.id === app.id && pending.action === 'renew'}
          busyText="正在生成" onClick={() => renew(app)}>重新生成密钥</SaveButton>
        <SaveButton className="btn" disabled={busy} busy={busy && pending?.id === app.id && pending.action === 'toggle'}
          onClick={() => toggle(app)}>{app.active ? '停用' : '启用'}</SaveButton>
      </div>
    </div>)}
    {busy && <p className="meta" role="status">更新中…</p>}
    {feedback}
    {question}
    <a href="/api/guide">对接说明</a>
    <pre>{location.origin}/api/guide</pre>
    <p className="meta">把这个地址发给开发的同事或 AI 工具</p>
    {creating && <NewApp close={() => setCreating(false)} created={showKey} />}
    {issued && <KeyDialog issued={issued} close={() => setIssued(undefined)} />}
  </section>
}
