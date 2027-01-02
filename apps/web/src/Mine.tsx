import { useState } from 'react'
import { endSession, message, withLarkMeta } from './api'
import { Icon } from './icons'
import { session } from './storage'
import { Dialog, SaveButton, Status, useMe } from './ui'

export function Mine({ close }: { close: () => void }) {
  const me = useMe()
  const { status, failing } = me.calendar
  const calendar = { off: '未连接', read: '只读', write: '双向同步', expired: '授权已失效' }[status]
  const failed = failing && (status === 'read' || status === 'write')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function logout() {
    setBusy(true)
    setError('')
    try {
      await endSession()
      history.replaceState(null, '', withLarkMeta('/'))
      session.remove('ospa.returnTo')
      session.remove('ospa.pendingCli')
      window.dispatchEvent(new Event('signed-out'))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  return <Dialog side title="我的" onClose={close} busy={busy}>
    <div className="stack">
      <div className="row">
        <span className="shell-avatar" aria-hidden="true">{Array.from(me.name)[0]}</span>
        <div className="grow">
          <strong>{me.name}</strong>
          <p className="meta">{me.role === 'manager' ? '负责人' : '成员'}，{me.orgName}</p>
        </div>
      </div>
      <p><Status kind={failed || status === 'expired' ? 'bad' : 'note'}>
        飞书日历{calendar}{failed && '，上次同步没有成功'}
      </Status></p>
      <a className="li" href="#settings" onClick={e => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) close()
      }}><span className="bd">设置</span><Icon name="right" /></a>
    </div>
    <footer>
      {error && <p role="alert"><Status kind="bad">{error}</Status></p>}
      <SaveButton className="btn" busy={busy} busyText="正在退出" onClick={logout}>退出登录</SaveButton>
    </footer>
  </Dialog>
}

// 已上线的其他系统只填域名前缀，链接沿用 team.* 的协议和后缀。
const systems = [
  { name: 'OS CRM', seal: '客', host: 'crm' },
  { name: 'OS HRM', seal: '人', note: '还没有上线' },
  { name: 'Osborn PA', seal: '程', current: true },
]

export function Systems({ close }: { close: () => void }) {
  return <Dialog side title="切换系统" onClose={close}>
    <ul className="shell-systems">
      {systems.map(({ name, seal, host, note, current }) => {
        const label = <>
          <span className="shell-seal" aria-hidden="true">{seal}</span>
          <span className="bd"><span className="t">{name}</span></span>
        </>
        const href = host && location.host.startsWith('team.') &&
          location.protocol + '//' + location.host.replace(/^team/, host) + '/'
        return <li key={name}>
          {href ? <a className="li" href={href}>{label}<Icon name="right" /></a> : <div className="li">
            {label}
            {current && <Status kind="good">正在使用</Status>}
            {note && <span className="meta">{note}</span>}
          </div>}
        </li>
      })}
    </ul>
  </Dialog>
}
