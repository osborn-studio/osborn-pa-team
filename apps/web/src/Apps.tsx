import { useState } from 'react'
import type { App, AppKey } from '@ospa/contract'
import { useLoad } from './api'
import { shanghai } from './dates'
import { Icon } from './icons'
import { Chips, Dialog, Editor, Empty, Load, SaveButton, Status, useNow, useQuestion, useWrite } from './ui'

const access = { read: '只读', write: '可读写' }
const scope = { member: '全公司可见的内容', manager: '负责人能看到的内容' }

function choices<T extends string>(labels: Record<T, string>) {
  return (Object.keys(labels) as T[]).map(value => ({ value, label: labels[value] }))
}

function NewApp({ close, created }: { close: () => void, created: (key: AppKey) => void }) {
  const [ability, setAbility] = useState<App['access']>('read')
  const [role, setRole] = useState<App['role']>('member')
  return <Editor side title="新建对接" submit="创建对接" onClose={close}
    onSave={(form, save) => save('POST /api/apps', {
      body: { name: String(form.get('name')), access: ability, role },
    }, '对接已创建', created)}>
    <label>名称<input name="name" required maxLength={200} /></label>
    <Chips label="能做什么" options={choices(access)} value={ability} onChange={setAbility} />
    <div>
      <Chips label="能看到什么" options={choices(scope)} value={role} onChange={setRole} />
      <div className="meta" aria-live="polite">
        {role === 'manager' && '产品能读到除私密外的所有标题，所有人都能在「谁能看到我的内容」里看到应用名。'}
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
        <button className="btn primary" aria-live="polite" onClick={copy}>
          <Icon name={status === 'copied' ? 'good' : 'copy'} />{status === 'copied' ? '已复制' : '复制密钥'}
        </button>
      </div>
    </footer>
    {question}
  </Dialog>
}

export function LastUse({ at }: { at: string | null }) {
  return at ? <time dateTime={at}>上次使用 {shanghai(at).replace('T', ' ')}</time> : <span>尚未使用</span>
}

export function Expiry({ at, days }: { at: string, days: number }) {
  const remaining = Date.parse(at) - Date.now()
  const date = shanghai(at).slice(0, 10)
  if (remaining > days * 86_400_000) return <time dateTime={at}>{date} 到期</time>
  return <Status kind={remaining <= 0 ? 'bad' : 'warn'}>
    <time className="late" dateTime={at}>{date} {remaining <= 0 ? '已到期' : '到期'}</time>
  </Status>
}

function AppInfo({ app }: { app: App }) {
  return <div className="bd">
    <div className="t">{app.name}{!app.active && <span className="tag">已停用</span>}</div>
    <div className="m">{access[app.access]} · {scope[app.role]}</div>
    <div className="m"><LastUse at={app.lastUsedAt} /><Expiry at={app.expiresAt} days={30} /></div>
  </div>
}

export function Apps({ onChange }: { onChange: () => void }) {
  const apps = useLoad('GET /api/apps')
  const now = useNow()
  const products = apps.error ? undefined : apps.data
  const count = products?.filter(app => app.active && Date.parse(app.expiresAt) > now).length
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
  return <>
    <header className="set-head">
      <div>
        <h1>{count === undefined ? '对接其他产品' : count ? count + ' 个产品正在对接' : '还没有对接其他产品'}</h1>
        <p>每个产品用自己的密钥访问，可以随时停用。</p>
      </div>
      <div className="end">
        <button className="btn primary" disabled={busy} onClick={() => setCreating(true)}><Icon name="plus" />新建对接</button>
      </div>
    </header>
    <div className="two set-two set-apps">
      <section className="panel">
        <header className="sh"><h2>对接列表</h2></header>
        <Load state={apps} what="对接列表" />
        {products?.length === 0 && <Empty>点「新建对接」，为产品设置访问权限。</Empty>}
        {!!products?.length && <ul>{products.map(app => <li className="li set-row" key={app.id}>
          <AppInfo app={app} />
          <div className="acts" role="group" aria-label={app.name}>
            <SaveButton className="btn" disabled={busy} busy={busy && pending?.id === app.id && pending.action === 'renew'}
              busyText="正在生成" onClick={() => renew(app)}>重新生成密钥</SaveButton>
            <SaveButton className="btn" disabled={busy} busy={busy && pending?.id === app.id && pending.action === 'toggle'}
              onClick={() => toggle(app)}>{app.active ? '停用' : '启用'}</SaveButton>
          </div>
        </li>)}</ul>}
        {feedback}
      </section>
      <aside className="panel">
        <header className="sh"><h2><a href="/api/guide">对接说明</a></h2></header>
        <pre className="set-command">{location.origin}/api/guide</pre>
        <p className="meta">把这个地址发给开发的同事或 AI 工具</p>
      </aside>
    </div>
    {question}
    {creating && <NewApp close={() => setCreating(false)} created={showKey} />}
    {issued && <KeyDialog issued={issued} close={() => setIssued(undefined)} />}
  </>
}
